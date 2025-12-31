import express from "express";
import { ok, badRequest, notFound } from "./http.js";
import {
  readState,
  withState,
  appendLog,
  getLogSettings,
  ingestLogs,
  listLogs,
  updateLogSettings,
  listCustomerAccessTokenAudit,
  recordCustomerAccessTokenAudit,
  adminDbCatalog,
  adminDbEnabled,
  adminDbQuery
} from "./store.js";
import { clearSessionCookie, createSessionToken, getAdminCredentials, requireAdminAuth, setSessionCookie } from "./adminAuth.js";
import { callTokenAuthorityJson, forwardToTokenAuthority, tokenAuthorityConfig } from "./tokenAuthorityProxy.js";
import { forwardToUpstream, listUpstreams, getUpstreamBaseUrl } from "./upstreamProxy.js";

export const apiRouter = express.Router();

// Simple in-memory rate limiter for log ingest (per process).
const _ingestRate = new Map();
function allowLogIngestRate(req) {
  const now = Date.now();
  const key = String(req.headers["x-forwarded-for"] || req.ip || "unknown").split(",")[0].trim();
  const windowMs = 60_000;
  const maxPerWindow = Number(process.env.OGP_LOG_INGEST_MAX_REQ_PER_MIN || 60);
  const cur = _ingestRate.get(key) || { start: now, count: 0 };
  if (now - cur.start >= windowMs) {
    cur.start = now;
    cur.count = 0;
  }
  cur.count += 1;
  _ingestRate.set(key, cur);
  return cur.count <= maxPerWindow;
}

function isAdminAuthEnabled() {
  const v = String(process.env.OGP_ADMIN_AUTH_ENABLED || "true").toLowerCase().trim();
  if (v === "false" || v === "0" || v === "no") return false;
  return true;
}

function shouldSkipAdminAuth(req) {
  const p = String(req.path || "");
  if (p === "/health") return true;
  if (p.startsWith("/auth/")) return true;

  // Customer-facing gateway endpoints are protected by Token Authority customer tokens,
  // not by the admin username/password.
  if (p.startsWith("/customer/")) return true;
  return false;
}

function isLogIngestAuthorized(req) {
  const secret = String(process.env.OGP_LOG_INGEST_SECRET || "").trim();
  if (!secret) return false;
  const got = String(req.headers["x-ogp-log-ingest-secret"] || "").trim();
  return got && got === secret;
}

// Admin auth gate for all admin APIs.
apiRouter.use((req, res, next) => {
  if (!isAdminAuthEnabled()) return next();

  // Allow services to push logs without admin cookie, using a shared secret.
  if (String(req.path || "") === "/logs/ingest" && isLogIngestAuthorized(req)) {
    if (!allowLogIngestRate(req)) {
      return res.status(429).json({ ok: false, error: "rate_limited" });
    }
    return next();
  }

  if (shouldSkipAdminAuth(req)) return next();

  const auth = requireAdminAuth(req);
  if (!auth.ok) {
    return res.status(401).json({ ok: false, error: "unauthorized" });
  }
  req.adminUser = auth.username;
  return next();
});

// Auth endpoints
apiRouter.get(
  "/auth/me",
  asyncRoute(async (req, res) => {
    if (!isAdminAuthEnabled()) return ok(res, { enabled: false, authenticated: true, username: "admin" });
    const auth = requireAdminAuth(req);
    if (!auth.ok) return res.status(401).json({ ok: false, error: "unauthorized" });
    return ok(res, { enabled: true, authenticated: true, username: auth.username });
  })
);

apiRouter.post(
  "/auth/login",
  asyncRoute(async (req, res) => {
    const { username, password } = req.body || {};
    const creds = getAdminCredentials();
    if (String(username || "") !== creds.username || String(password || "") !== creds.password) {
      return res.status(401).json({ ok: false, error: "invalid_credentials" });
    }

    const token = createSessionToken({ username: creds.username });
    setSessionCookie(res, token);
    await appendLog({ level: "info", msg: `admin login: ${creds.username}` });
    return ok(res, { username: creds.username });
  })
);

apiRouter.post(
  "/auth/logout",
  asyncRoute(async (req, res) => {
    clearSessionCookie(res);
    return ok(res, { ok: true });
  })
);

function isIsoDateOrNull(v) {
  if (v == null || v === "") return true;
  const d = new Date(v);
  return !Number.isNaN(d.getTime());
}

function getBearerToken(req) {
  const h = String(req.headers.authorization || "");
  const m = h.match(/^Bearer\s+(.+)$/i);
  return m ? m[1].trim() : "";
}

function isWithinValidityWindow({ validFrom, validTo }, nowMs) {
  const n = nowMs ?? Date.now();
  if (validFrom) {
    const t = new Date(validFrom).getTime();
    if (!Number.isNaN(t) && n < t) return false;
  }
  if (validTo) {
    const t = new Date(validTo).getTime();
    if (!Number.isNaN(t) && n > t) return false;
  }
  return true;
}

function parseAllowlistEnv(envValue) {
  const raw = String(envValue || "").trim();
  if (!raw) return null;
  const parts = raw
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean)
    .map((s) => (s.startsWith("/") ? s : `/${s}`));
  return parts.length ? parts : null;
}

function isPathAllowed(path, allowPrefixes) {
  const p = String(path || "/");
  const list = Array.isArray(allowPrefixes) ? allowPrefixes : [];
  return list.some((prefix) => {
    const pre = String(prefix || "");
    if (!pre) return false;
    if (p === pre) return true;
    // Prefix match on segment boundary
    return p.startsWith(pre.endsWith("/") ? pre : `${pre}/`);
  });
}

function normalizeFormat(v) {
  const s = String(v || "").toLowerCase().trim();
  if (s === "docker" || s === "docker-compose" || s === "compose") return "docker-compose";
  if (s === "k8" || s === "k8s" || s === "kubernetes") return "k8s";
  return "";
}

function normalizeDomainMode(v) {
  const s = String(v || "").toLowerCase().trim();
  if (!s) return null;
  if (s === "shared" || s === "custom" || s === "private") return s;
  return null;
}

function normalizeSmartContracts(raw) {
  if (raw == null) return [];
  if (!Array.isArray(raw)) throw new Error("smartContracts must be an array");
  const out = [];
  for (const c of raw) {
    if (!c || typeof c !== "object") throw new Error("smartContracts entries must be objects");
    const contractId = String(c.contractId || "").trim();
    const version = String(c.version || "").trim();
    if (!contractId) throw new Error("smartContracts.contractId is required");
    if (!version) throw new Error(`smartContracts.version is required for ${contractId}`);
    const displayName = c?.metadata?.displayName != null ? String(c.metadata.displayName) : "";
    out.push({
      contractId,
      version,
      metadata: displayName ? { displayName } : undefined
    });
  }
  // Stable order
  out.sort((a, b) => (a.contractId < b.contractId ? -1 : 1));
  return out;
}

function buildDomainManifest({ domain, version, displayName, domainMode, smartContracts }) {
  const contracts = Array.isArray(smartContracts) ? smartContracts : [];
  const contractVersions = {};
  for (const c of contracts) contractVersions[c.contractId] = c.version;

  return {
    name: `${domain}-sector`,
    domain,
    version,
    metadata: {
      displayName: displayName || domain,
      mode: domainMode || "shared"
    },
    routes: {},
    contractVersions,
    contracts: contracts.map((c) => ({
      contractId: c.contractId,
      version: c.version,
      metadata: c.metadata || undefined
    }))
  };
}

async function callDomainRegistryJson({ method, path, body }) {
  const baseUrl = getUpstreamBaseUrl("domainRegistry");
  if (!baseUrl) return { ok: false, status: 0, body: { error: "domain_registry_not_configured" } };

  const url = new URL(baseUrl + path);
  const m = String(method || "GET").toUpperCase();
  const init = {
    method: m,
    headers: { "Content-Type": "application/json" }
  };

  if (m !== "GET" && m !== "HEAD") {
    init.body = JSON.stringify(body ?? {});
  }

  const upstream = await fetch(url.toString(), init);
  const text = await upstream.text();
  let json;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = { raw: text };
  }
  return { ok: upstream.ok, status: upstream.status, body: json };
}

async function broadcastDomainChange({ action, domain, manifest }) {
  const act = String(action || "").toUpperCase();
  if (!manifest || !manifest.domain) {
    throw new Error("manifest.domain is required for broadcast");
  }

  // Prefer Domain Registry: it will publish registry events and (in prod) fail-close on Token Authority broadcast.
  // This keeps behavior aligned with production control-plane.
  const drBase = getUpstreamBaseUrl("domainRegistry");
  if (drBase) {
    if (act === "ADDED") {
      const r = await callDomainRegistryJson({ method: "POST", path: "/domains", body: { domain, manifest } });
      if (!r.ok) {
        throw new Error(`Domain Registry add failed (${r.status}): ${r.body?.error || r.body?.message || "unknown"}`);
      }
      return { via: "domain-registry", upstream: r.body };
    }
    if (act === "UPDATED") {
      const r = await callDomainRegistryJson({ method: "PUT", path: `/domains/${encodeURIComponent(domain)}`, body: manifest });
      if (!r.ok) {
        throw new Error(`Domain Registry update failed (${r.status}): ${r.body?.error || r.body?.message || "unknown"}`);
      }
      return { via: "domain-registry", upstream: r.body };
    }
  }

  // Fallback: directly ask Token Authority to sign + publish ogp.domain.update.
  const ta = await callTokenAuthorityJson({ method: "POST", path: "/domains/broadcast", body: { action: act, manifest } });
  if (!ta.ok) {
    throw new Error(`Token Authority broadcast failed (${ta.status}): ${ta.body?.error || ta.body?.message || "unknown"}`);
  }
  return { via: "token-authority", upstream: ta.body };
}

function buildDeploymentBundle({ customer, license, assignment, format }) {
  const profile =
    license?.ledgerMode === "dedicated" || license?.domainMode === "private" ? "private" : "shared";

  const consensusModeRaw = String(license?.features?.consensusMode ?? license?.features?.consensus_mode ?? "pbft")
    .toLowerCase()
    .trim();
  const consensusMode = consensusModeRaw === "raft" ? "raft" : "pbft";

  const orgId = String(customer?.id || "customer");
  const files = [];

  const readme = `# OGP Deployment Bundle\n\nCustomer: ${customer?.name || ""} (${orgId})\nLicense: ${license?.name || ""} (${license?.id || ""})\nAssignment: ${assignment?.id || ""}\nProfile: ${profile}\nConsensus: ${consensusMode}\n\n## What this is\nThis bundle is generated by ogp-platform-admin based on the customer's active license.\n\n## Private (dedicated) ledger sizing\n- PBFT production minimum: 4 validator nodes (tolerates 1 faulty node), i.e. \"3f+1\".\n- PBFT f=2: 7 nodes.\n- Raft HA minimum: 3 nodes.\n- Dev/test: 1 node.\n\n## Customer usage\n- If profile=shared: customer usually does not deploy infra; they use customer access tokens to read metrics/logs/tx through the admin gateway.\n- If profile=private: deploy the stack, then point your client tools to the deployed endpoints.\n\n## Notes\n- This bundle does not include secrets; inject them via env/secret manager.\n- Images are placeholders; set them to your published image tags.\n`;
  files.push({ name: "README.md", content: readme });

  if (profile === "shared") {
    const cfg = {
      customerId: orgId,
      access: {
        mintTokenViaAdmin: "/api/customer-access/token",
        useTokenAs: "Authorization: Bearer <token>",
        proxies: {
          metrics: "/api/customer/metrics/*",
          logs: "/api/customer/logs/*",
          ledgerRead: "/api/customer/ledger/*"
        }
      }
    };
    files.push({ name: "customer-access.json", content: JSON.stringify(cfg, null, 2) });
    return { profile, format, files };
  }

  // Private profile: generate minimal deployment manifests.
  // Default PBFT (f=1) recommends 4 nodes; Raft HA recommends 3.
  const ledgerReplicas = consensusMode === "raft" ? 3 : 4;
  const fabricReplicas = 2;

  if (format === "docker-compose") {
    const compose = `version: "3.9"\n\nnetworks:\n  ogp_customer_net:\n    driver: bridge\n\nvolumes:\n  ledger_pgdata:\n\nservices:\n  ledgerdb:\n    image: postgres:15\n    restart: always\n    environment:\n      POSTGRES_USER: ogp\n      POSTGRES_PASSWORD: ogp\n      POSTGRES_DB: ogp_ledger\n    volumes:\n      - ledger_pgdata:/var/lib/postgresql/data\n    networks:\n      - ogp_customer_net\n\n  fabric1:\n    image: ${'${OGP_FABRIC_IMAGE:-razor1985/ogp-fabric-node:latest}'}\n    restart: always\n    environment:\n      ORG_ID: "${orgId}"\n      REGION: "private"\n      MODE: "prod"\n      SINGLE_NODE: "true"\n    networks:\n      - ogp_customer_net\n\n  fabric2:\n    image: ${'${OGP_FABRIC_IMAGE:-razor1985/ogp-fabric-node:latest}'}\n    restart: always\n    environment:\n      ORG_ID: "${orgId}"\n      REGION: "private"\n      MODE: "prod"\n      SINGLE_NODE: "true"\n    networks:\n      - ogp_customer_net\n\n  fabric_lb:\n    image: haproxy:2.9\n    restart: always\n    ports:\n      - "8090:8090"\n    networks:\n      - ogp_customer_net\n\n  token_authority:\n    image: ${'${OGP_TOKEN_AUTHORITY_IMAGE:-razor1985/ogp-token-authority:latest}'}\n    restart: always\n    environment:\n      PORT: "7080"\n      NODE_ENV: "production"\n    ports:\n      - "7080:7080"\n    networks:\n      - ogp_customer_net\n\n  domain_registry:\n    image: ${'${OGP_DOMAIN_REGISTRY_IMAGE:-razor1985/ogp-domain-registry:latest}'}\n    restart: always\n    environment:\n      PORT: "7090"\n      OGP_TOKEN_AUTHORITY_URL: "http://token_authority:7080"\n    ports:\n      - "7090:7090"\n    networks:\n      - ogp_customer_net\n\n${Array.from({ length: ledgerReplicas }).map((_, i) => {
      const idx = i + 1;
      return `  ledger${idx}:\n    image: ${'${OGP_LEDGER_IMAGE:-razor1985/ogp-ledger-node:latest}'}\n    restart: always\n    environment:\n      MODE: "prod"\n      ORG_ID: "${orgId}-l${idx}"\n      REGION: "private"\n      CONSENSUS_MODE: "pbft"\n      BROKER_URL: "ws://fabric_lb:8090"\n      DATABASE_URL: "postgres://ogp:ogp@ledgerdb:5432/ogp_ledger"\n      OGP_TOKEN_AUTHORITY_URL: "http://token_authority:7080"\n      DOMAIN_REGISTRY_URL: "http://domain_registry:7090"\n    networks:\n      - ogp_customer_net\n`;
    }).join("\n")}
`;
    const composeWithConsensus = compose
      .split('CONSENSUS_MODE: "pbft"')
      .join(`CONSENSUS_MODE: "${consensusMode}"`);
    files.push({ name: "docker-compose.yml", content: composeWithConsensus });
    return { profile, format, files };
  }

  // K8s: single multi-doc YAML. Keep minimal (Deployment + Service per component).
  const ns = `ogp-${orgId}`.toLowerCase().replace(/[^a-z0-9-]/g, "-");
  const k8 = `apiVersion: v1\nkind: Namespace\nmetadata:\n  name: ${ns}\n---\napiVersion: apps/v1\nkind: Deployment\nmetadata:\n  name: ledgerdb\n  namespace: ${ns}\nspec:\n  replicas: 1\n  selector:\n    matchLabels: { app: ledgerdb }\n  template:\n    metadata:\n      labels: { app: ledgerdb }\n    spec:\n      containers:\n        - name: ledgerdb\n          image: postgres:15\n          env:\n            - { name: POSTGRES_USER, value: \"ogp\" }\n            - { name: POSTGRES_PASSWORD, value: \"ogp\" }\n            - { name: POSTGRES_DB, value: \"ogp_ledger\" }\n          ports:\n            - containerPort: 5432\n---\napiVersion: v1\nkind: Service\nmetadata:\n  name: ledgerdb\n  namespace: ${ns}\nspec:\n  selector: { app: ledgerdb }\n  ports:\n    - { port: 5432, targetPort: 5432 }\n---\napiVersion: apps/v1\nkind: Deployment\nmetadata:\n  name: token-authority\n  namespace: ${ns}\nspec:\n  replicas: 1\n  selector:\n    matchLabels: { app: token-authority }\n  template:\n    metadata:\n      labels: { app: token-authority }\n    spec:\n      containers:\n        - name: token-authority\n          image: ${'${OGP_TOKEN_AUTHORITY_IMAGE:-razor1985/ogp-token-authority:latest}'}\n          env:\n            - { name: PORT, value: \"7080\" }\n            - { name: NODE_ENV, value: \"production\" }\n          ports:\n            - containerPort: 7080\n---\napiVersion: v1\nkind: Service\nmetadata:\n  name: token-authority\n  namespace: ${ns}\nspec:\n  selector: { app: token-authority }\n  ports:\n    - { port: 7080, targetPort: 7080 }\n---\napiVersion: apps/v1\nkind: Deployment\nmetadata:\n  name: domain-registry\n  namespace: ${ns}\nspec:\n  replicas: 1\n  selector:\n    matchLabels: { app: domain-registry }\n  template:\n    metadata:\n      labels: { app: domain-registry }\n    spec:\n      containers:\n        - name: domain-registry\n          image: ${'${OGP_DOMAIN_REGISTRY_IMAGE:-razor1985/ogp-domain-registry:latest}'}\n          env:\n            - { name: PORT, value: \"7090\" }\n            - { name: OGP_TOKEN_AUTHORITY_URL, value: \"http://token-authority:7080\" }\n          ports:\n            - containerPort: 7090\n---\napiVersion: v1\nkind: Service\nmetadata:\n  name: domain-registry\n  namespace: ${ns}\nspec:\n  selector: { app: domain-registry }\n  ports:\n    - { port: 7090, targetPort: 7090 }\n`;
  files.push({ name: "k8s.yaml", content: k8 });
  // Ledger node set note (we keep it as README guidance; full StatefulSet generation can come next).
  files.push({
    name: "NOTE-ledger-nodes.txt",
    content:
      `Consensus: ${consensusMode}\n` +
      (consensusMode === "raft"
        ? `For Raft private ledger, deploy ${ledgerReplicas} ledger pods (recommended minimum for HA).\n`
        : `For PBFT private ledger, deploy ${ledgerReplicas} ledger pods (3f+1 with f=1).\n`) +
      `Suggested: StatefulSet with ${ledgerReplicas} replicas and stable network IDs.\n` +
      `Images: OGP_LEDGER_IMAGE, env: CONSENSUS_MODE=${consensusMode}, DATABASE_URL=postgres://...\n`
  });
  return { profile, format, files };
}

function getActiveLicenseForCustomer(state, customerId) {
  const nowMs = Date.now();
  const assignments = state.customerLicenses || [];
  const licenses = state.licenses || [];

  const assignment = assignments.find(
    (a) => a.customerId === customerId && a.status === "active" && isWithinValidityWindow(a, nowMs)
  );
  if (!assignment) return null;
  const license = licenses.find((l) => l.id === assignment.licenseId && l.status === "active");
  if (!license) return null;
  return { license, assignment };
}

function allowedCustomerScopesForLicense(license) {
  // Keep scopes in "domain:scope" form (Token Authority introspect uses a single ':' split).
  // These are customer-facing capabilities enforced by admin server.
  const scopes = new Set();
  scopes.add("platform:metrics_read");
  scopes.add("platform:logs_read");
  scopes.add("platform:tx_read");
  scopes.add("platform:tx_audit_read");
  scopes.add("platform:tx_submit");

  // Future: derive more granular scopes from license.features/license.usage
  // (e.g., platform:tx_submit, platform:exports_read)

  // If license explicitly restricts scopes, honor it.
  const explicit = license?.features?.customerScopes;
  if (Array.isArray(explicit) && explicit.length) {
    return explicit.filter((s) => typeof s === "string");
  }

  return [...scopes];
}

// Simple in-memory rate limiter for customer tx submit (per process).
const _customerTxRate = new Map();
function allowCustomerTxRate({ req, customerId }) {
  const now = Date.now();
  const windowMs = 60_000;
  const maxPerWindow = Number(process.env.OGP_CUSTOMER_TX_MAX_REQ_PER_MIN || 120);

  const ip = String(req.headers["x-forwarded-for"] || req.ip || "unknown").split(",")[0].trim();
  const key = `${customerId || "unknown"}:${ip}`;
  const cur = _customerTxRate.get(key) || { start: now, count: 0 };
  if (now - cur.start >= windowMs) {
    cur.start = now;
    cur.count = 0;
  }
  cur.count += 1;
  _customerTxRate.set(key, cur);
  return cur.count <= maxPerWindow;
}

// Optional in-memory idempotency cache for customer tx submit (per process).
const _customerTxIdempotency = new Map();
function getIdempotencyKey(req) {
  const h = String(req.headers["idempotency-key"] || req.headers["x-ogp-idempotency-key"] || "").trim();
  if (h) return h;
  const b = req.body?.idempotencyKey;
  return b != null ? String(b).trim() : "";
}
function idempotencyGet({ customerId, key }) {
  const k = `${customerId}:${key}`;
  const hit = _customerTxIdempotency.get(k);
  if (!hit) return null;
  if (Date.now() > hit.expiresAt) {
    _customerTxIdempotency.delete(k);
    return null;
  }
  return hit.value;
}
function idempotencySet({ customerId, key, value }) {
  const ttlMs = Number(process.env.OGP_CUSTOMER_TX_IDEMPOTENCY_TTL_MS || 5 * 60_000);
  const k = `${customerId}:${key}`;
  _customerTxIdempotency.set(k, {
    expiresAt: Date.now() + (Number.isFinite(ttlMs) && ttlMs > 0 ? ttlMs : 300_000),
    value
  });
}

async function verifyCustomerAccessToken(token) {
  const r = await callTokenAuthorityJson({ method: "POST", path: "/token/verify", body: { token } });
  if (!r.ok) {
    const msg = r.body?.reason || r.body?.error || `Token Authority verify failed (${r.status})`;
    return { valid: false, reason: msg };
  }
  return r.body;
}

function asyncRoute(fn) {
  return (req, res, next) => {
    Promise.resolve(fn(req, res, next)).catch(next);
  };
}

apiRouter.get(
  "/health",
  asyncRoute(async (req, res) => {
  ok(res, { status: "ok" });
  })
);

// ----------------------------
// Customer access tokens (license-gated)
// ----------------------------

apiRouter.post(
  "/customer-access/token",
  asyncRoute(async (req, res) => {
    const { customerId, ttl, scopes } = req.body || {};
    if (!customerId) return badRequest(res, "customerId is required");

    const state = await readState();
    const customer = (state.customers || []).find((c) => c.id === customerId);
    if (!customer) return notFound(res, "customer not found");

    const active = getActiveLicenseForCustomer(state, customerId);
    if (!active) return res.status(403).json({ ok: false, error: "no active license for customer" });

    const allowed = allowedCustomerScopesForLicense(active.license);
    const requested = Array.isArray(scopes) && scopes.length ? scopes.filter((s) => typeof s === "string") : allowed;
    const granted = requested.filter((s) => allowed.includes(s));
    if (!granted.length) return res.status(403).json({ ok: false, error: "requested scopes not allowed by license" });

    const ttlSeconds = Number(ttl || 3600);
    if (!Number.isFinite(ttlSeconds) || ttlSeconds <= 0) return badRequest(res, "ttl must be a positive number");

    const r = await callTokenAuthorityJson({
      method: "POST",
      path: "/token/issue",
      body: {
        domain: "platform",
        accountId: customerId,
        scopes: granted,
        ttl: ttlSeconds,
        metadata: {
          customerId,
          licenseId: active.license.id,
          assignmentId: active.assignment.id
        }
      }
    });

    if (!r.ok) {
      return res.status(r.status).json({ ok: false, error: r.body?.error || "token issue failed", upstream: r.body });
    }

    const issuedAt = new Date().toISOString();
    const expiresAt = r.body?.expiresIn ? new Date(Date.now() + Number(r.body.expiresIn) * 1000).toISOString() : null;

    const audit = await recordCustomerAccessTokenAudit({
      customerId,
      licenseId: active.license.id,
      assignmentId: active.assignment.id,
      jti: r.body?.jti,
      kid: r.body?.kid,
      scopes: granted,
      ttlSeconds: r.body?.expiresIn ?? ttlSeconds,
      issuedAt,
      expiresAt,
      ip: req.ip,
      userAgent: req.headers["user-agent"],
      meta: { source: "admin", action: "mint" }
    });

    if (!audit.ok) {
      await appendLog({ level: "warn", msg: `token audit insert failed: ${audit.error}` });
    }

    await appendLog({ level: "info", msg: `customer access token issued for ${customerId} (scopes=${granted.join(",")})` });
    return ok(res, { ...r.body, customerId, scopes: granted, auditId: audit.id || null });
  })
);

apiRouter.get(
  "/customer-access/audit",
  asyncRoute(async (req, res) => {
    const { customerId, limit } = req.query || {};
    const list = await listCustomerAccessTokenAudit({ customerId, limit });
    ok(res, list);
  })
);

apiRouter.post(
  "/customer-access/verify",
  asyncRoute(async (req, res) => {
    const { token } = req.body || {};
    if (!token) return badRequest(res, "token is required");
    const v = await verifyCustomerAccessToken(token);
    try {
      const decoded = v?.valid ? (v.decoded || {}) : {};
      const customerId = decoded.accountId || null;
      const expiresAt = decoded.exp ? new Date(decoded.exp * 1000).toISOString() : null;
      const scopes = Array.isArray(decoded.scopes) ? decoded.scopes : null;
      const audit = await recordCustomerAccessTokenAudit({
        customerId: customerId || "unknown",
        licenseId: decoded?.metadata?.licenseId ?? null,
        assignmentId: decoded?.metadata?.assignmentId ?? null,
        jti: decoded.jti ?? null,
        kid: decoded.kid ?? null,
        scopes,
        ttlSeconds: null,
        issuedAt: new Date().toISOString(),
        expiresAt,
        ip: req.ip,
        userAgent: req.headers["user-agent"],
        meta: {
          source: "admin",
          action: "verify",
          valid: !!v?.valid,
          reason: v?.valid ? "authorized" : (v?.reason || "invalid")
        }
      });
      if (!audit.ok) {
        await appendLog({ level: "warn", msg: `token verify audit insert failed: ${audit.error}` });
      }
    } catch {
      // ignore audit errors
    }
    return ok(res, v);
  })
);

async function requireCustomerScope(req, res, requiredScope) {
  const token = getBearerToken(req);
  if (!token) {
    res.status(401).json({ ok: false, error: "missing Bearer token" });
    return null;
  }

  const v = await verifyCustomerAccessToken(token);
  if (!v?.valid) {
    res.status(401).json({ ok: false, error: v?.reason || "invalid token" });
    return null;
  }

  const decoded = v.decoded || {};
  if (decoded.domain !== "platform") {
    res.status(403).json({ ok: false, error: "token domain not allowed" });
    return null;
  }

  const customerId = decoded.accountId;
  if (!customerId) {
    res.status(401).json({ ok: false, error: "token missing accountId" });
    return null;
  }

  if (decoded.metadata && typeof decoded.metadata === "object") {
    const metaCustomerId = decoded.metadata.customerId;
    if (metaCustomerId && String(metaCustomerId) !== String(customerId)) {
      res.status(403).json({ ok: false, error: "token customer mismatch" });
      return null;
    }
  }

  const tokenScopes = Array.isArray(decoded.scopes) ? decoded.scopes : [];
  if (requiredScope && !tokenScopes.includes(requiredScope)) {
    res.status(403).json({ ok: false, error: `missing scope: ${requiredScope}` });
    return null;
  }

  const state = await readState();
  const active = getActiveLicenseForCustomer(state, customerId);
  if (!active) {
    res.status(403).json({ ok: false, error: "no active license for customer" });
    return null;
  }

  return { customerId, tokenScopes, license: active.license, assignment: active.assignment };
}

// Customer-facing proxies (admin verifies customer token; upstreams don't need to know about it)
apiRouter.get(
  "/customer/metrics/*",
  asyncRoute(async (req, res) => {
    const auth = await requireCustomerScope(req, res, "platform:metrics_read");
    if (!auth) return;
    const rest = req.params[0] ? `/${req.params[0]}` : "/";

    const allow =
      parseAllowlistEnv(process.env.OGP_CUSTOMER_WATCHTOWER_METRICS_ALLOWLIST) ||
      ["/health", "/metrics", "/metrics.json"];
    if (!isPathAllowed(rest, allow)) {
      return res.status(403).json({ ok: false, error: "path not allowed" });
    }

    await forwardToUpstream(req, res, {
      serviceKey: "watchtower",
      method: "GET",
      path: rest,
      allowBody: false,
      forwardAuthorization: false,
      extraHeaders: { "x-ogp-customer-id": auth.customerId }
    });
  })
);

apiRouter.get(
  "/customer/logs/*",
  asyncRoute(async (req, res) => {
    const auth = await requireCustomerScope(req, res, "platform:logs_read");
    if (!auth) return;
    const rest = req.params[0] ? `/${req.params[0]}` : "/";

    const allow =
      parseAllowlistEnv(process.env.OGP_CUSTOMER_WATCHTOWER_LOGS_ALLOWLIST) ||
      ["/health", "/alerts"];
    if (!isPathAllowed(rest, allow)) {
      return res.status(403).json({ ok: false, error: "path not allowed" });
    }

    await forwardToUpstream(req, res, {
      serviceKey: "watchtower",
      method: "GET",
      path: rest,
      allowBody: false,
      forwardAuthorization: false,
      extraHeaders: { "x-ogp-customer-id": auth.customerId }
    });
  })
);

// ------------------------------------------------------------
// Customer contracts + tx execution (Token Authority protected)
// ------------------------------------------------------------

function toCsvArray(value) {
  if (!value) return null;
  const list = String(value)
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  return list.length ? list : null;
}

function getDomainFromContractId(contractId) {
  const raw = String(contractId || "").trim();
  if (!raw) return "";
  const firstDot = raw.indexOf(".");
  return firstDot === -1 ? raw : raw.slice(0, firstDot);
}

function getAllowedDomainsForCustomer({ state, customerId }) {
  const allowed = new Set();

  // Shared domains are globally available.
  for (const d of state.domains || []) {
    const mode = normalizeDomainMode(d.domainMode) || normalizeDomainMode(d.domain_mode) || "shared";
    if (mode === "shared") allowed.add(d.domain);
  }

  // Activated releases for the customer.
  const releases = (state.domainReleases || []).filter(
    (r) => r && r.customerId === customerId && r.status === "active"
  );
  for (const r of releases) allowed.add(r.domain);

  return [...allowed].filter(Boolean);
}

function getCustomerDomainManifests({ state, customerId }) {
  const allowDomains = new Set(getAllowedDomainsForCustomer({ state, customerId }));
  const manifests = [];

  // Prefer explicit domain records with stored manifest.
  for (const d of state.domains || []) {
    if (!allowDomains.has(d.domain)) continue;
    if (d.manifest && typeof d.manifest === "object") {
      manifests.push(d.manifest);
      continue;
    }

    // Fallback: build a minimal manifest from known fields.
    const domainMode = normalizeDomainMode(d.domainMode) || normalizeDomainMode(d.domain_mode) || "shared";
    const smartContracts = Array.isArray(d.smartContracts)
      ? d.smartContracts
      : Array.isArray(d.smart_contracts)
        ? d.smart_contracts
        : [];
    try {
      manifests.push(
        buildDomainManifest({
          domain: d.domain,
          version: d.version || "1.0.0",
          displayName: d.displayName || d.display_name || d.domain,
          domainMode,
          smartContracts
        })
      );
    } catch {
      manifests.push({ domain: d.domain, version: d.version || "1.0.0", metadata: { displayName: d.domain, mode: domainMode } });
    }
  }

  // Include manifests from approved proposals (for activated releases), if present.
  const activeReleases = (state.domainReleases || []).filter(
    (r) => r && r.customerId === customerId && r.status === "active" && r.proposalId
  );
  for (const rel of activeReleases) {
    const p = (state.domainProposals || []).find((x) => x && x.id === rel.proposalId);
    if (p?.manifest && typeof p.manifest === "object") {
      const has = manifests.some((m) => m && m.domain === p.manifest.domain);
      if (!has) manifests.push(p.manifest);
    }
  }

  // Stable order
  manifests.sort((a, b) => (String(a.domain) < String(b.domain) ? -1 : 1));
  return manifests;
}

apiRouter.get(
  "/customer/domains",
  asyncRoute(async (req, res) => {
    const auth = await requireCustomerScope(req, res, "platform:tx_read");
    if (!auth) return;
    const state = await readState();
    const manifests = getCustomerDomainManifests({ state, customerId: auth.customerId });
    return ok(res, { customerId: auth.customerId, domains: manifests });
  })
);

apiRouter.get(
  "/customer/contracts/catalog",
  asyncRoute(async (req, res) => {
    const auth = await requireCustomerScope(req, res, "platform:tx_read");
    if (!auth) return;

    const state = await readState();
    const allowedDomains = new Set(getAllowedDomainsForCustomer({ state, customerId: auth.customerId }));
    const requested = toCsvArray(req.query.domains);
    const domains = (requested || [...allowedDomains]).filter((d) => allowedDomains.has(d));

    const baseUrl = getUpstreamBaseUrl("contracts");
    if (!baseUrl) return badRequest(res, "Upstream not configured: contracts (set OGP_CONTRACTS_URL)");

    const url = new URL(baseUrl + "/api/contracts/catalog");
    url.searchParams.set("orgId", auth.customerId);
    if (req.query.version) url.searchParams.set("version", String(req.query.version));
    if (domains.length) url.searchParams.set("domains", domains.join(","));

    const upstream = await fetch(url.toString(), { method: "GET" });
    const text = await upstream.text();
    let json;
    try {
      json = text ? JSON.parse(text) : null;
    } catch {
      json = { raw: text };
    }
    return res.status(upstream.status).json(json);
  })
);

apiRouter.get(
  "/customer/contracts/registry",
  asyncRoute(async (req, res) => {
    const auth = await requireCustomerScope(req, res, "platform:tx_read");
    if (!auth) return;

    const baseUrl = getUpstreamBaseUrl("contracts");
    if (!baseUrl) return badRequest(res, "Upstream not configured: contracts (set OGP_CONTRACTS_URL)");

    const url = new URL(baseUrl + "/api/contracts/registry");
    url.searchParams.set("orgId", auth.customerId);
    if (req.query.includeSchema) url.searchParams.set("includeSchema", String(req.query.includeSchema));

    const upstream = await fetch(url.toString(), { method: "GET" });
    const text = await upstream.text();
    let json;
    try {
      json = text ? JSON.parse(text) : null;
    } catch {
      json = { raw: text };
    }
    return res.status(upstream.status).json(json);
  })
);

apiRouter.post(
  "/customer/tx/execute",
  express.json({ limit: "256kb" }),
  asyncRoute(async (req, res) => {
    const auth = await requireCustomerScope(req, res, "platform:tx_submit");
    if (!auth) return;

    if (!allowCustomerTxRate({ req, customerId: auth.customerId })) {
      return res.status(429).json({ ok: false, error: "rate_limited" });
    }

    const idemKey = getIdempotencyKey(req);
    if (idemKey) {
      const cached = idempotencyGet({ customerId: auth.customerId, key: idemKey });
      if (cached) return ok(res, cached);
    }

    const contractId = String(req.body?.contractId || "").trim();
    const txData = req.body?.txData;
    const version = req.body?.version != null ? String(req.body.version) : undefined;
    const participants = Array.isArray(req.body?.participants) ? req.body.participants : [];

    if (!contractId) return badRequest(res, "contractId is required");
    if (!txData || typeof txData !== "object") return badRequest(res, "txData must be an object");

    const state = await readState();
    const allowedDomains = new Set(getAllowedDomainsForCustomer({ state, customerId: auth.customerId }));
    const domain = getDomainFromContractId(contractId);
    if (domain && !allowedDomains.has(domain)) {
      return res.status(403).json({ ok: false, error: "domain not allowed" });
    }

    const baseUrl = getUpstreamBaseUrl("contracts");
    if (!baseUrl) return badRequest(res, "Upstream not configured: contracts (set OGP_CONTRACTS_URL)");

    const url = new URL(baseUrl + "/api/contracts/execute");
    const upstream = await fetch(url.toString(), {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        orgId: auth.customerId,
        contractId,
        txData,
        version,
        participants
      })
    });

    const text = await upstream.text();
    let json;
    try {
      json = text ? JSON.parse(text) : null;
    } catch {
      json = { raw: text };
    }

    if (!upstream.ok) {
      await appendLog({
        level: "warn",
        category: "tx",
        action: "tx.execute",
        msg: `customer tx execute failed (${auth.customerId} ${contractId})`,
        actor: { type: "customer", id: auth.customerId },
        target: { contractId },
        meta: {
          idempotencyKey: idemKey || null,
          upstreamStatus: upstream.status,
          upstream: json
        }
      });
      return res.status(upstream.status).json(json);
    }

    const payload = {
      ok: true,
      customerId: auth.customerId,
      contractId,
      result: json?.result ?? json?.data?.result ?? json?.data ?? json
    };

    await appendLog({
      level: "info",
      category: "tx",
      action: "tx.execute",
      msg: `customer tx executed (${auth.customerId} ${contractId})`,
      actor: { type: "customer", id: auth.customerId },
      target: { contractId },
      meta: {
        domain: getDomainFromContractId(contractId) || null,
        idempotencyKey: idemKey || null,
        receipt: payload?.result?.__receipt ?? null
      }
    });

    if (idemKey) idempotencySet({ customerId: auth.customerId, key: idemKey, value: payload });
    return ok(res, payload);
  })
);

// Customer tx audit logs (stored in platform-admin logs table/state).
// Only returns entries for the authenticated customer.
apiRouter.get(
  "/customer/tx/audit",
  asyncRoute(async (req, res) => {
    // Prefer dedicated audit scope, but allow legacy/broader tx_read.
    const auth = await requireCustomerScope(req, res, null);
    if (!auth) return;

    const scopes = Array.isArray(auth.tokenScopes) ? auth.tokenScopes : [];
    if (!scopes.includes("platform:tx_audit_read") && !scopes.includes("platform:tx_read")) {
      return res.status(403).json({ ok: false, error: "missing scope: platform:tx_audit_read" });
    }

    const limit = Math.max(1, Math.min(2000, Number(req.query.limit || 200)));
    const since = req.query.since ? String(req.query.since) : undefined;
    const contractId = req.query.contractId ? String(req.query.contractId).trim() : "";

    // Pull a larger window then filter to customer-safe subset.
    const raw = await listLogs({
      limit: Math.min(5000, limit * 5),
      categories: ["tx"],
      since
    });

    const filtered = raw
      .filter((e) => {
        if (!e || e.category !== "tx") return false;
        const actor = e.actor && typeof e.actor === "object" ? e.actor : null;
        if (!actor || actor.type !== "customer") return false;
        if (String(actor.id || "") !== String(auth.customerId)) return false;
        if (contractId && String(e?.target?.contractId || "") !== contractId) return false;
        return true;
      })
      .slice(0, limit);

    return ok(res, { customerId: auth.customerId, entries: filtered });
  })
);

apiRouter.get(
  "/customer/ledger/*",
  asyncRoute(async (req, res) => {
    const auth = await requireCustomerScope(req, res, "platform:tx_read");
    if (!auth) return;
    const rest = req.params[0] ? `/${req.params[0]}` : "/";

    const allow =
      parseAllowlistEnv(process.env.OGP_CUSTOMER_LEDGER_ALLOWLIST) ||
      ["/ledger/health-check", "/header", "/tx-proof", "/state-proof", "/stream/domain-updates"];
    if (!isPathAllowed(rest, allow)) {
      return res.status(403).json({ ok: false, error: "path not allowed" });
    }

    await forwardToUpstream(req, res, {
      serviceKey: "ledger",
      method: "GET",
      path: rest,
      allowBody: false,
      forwardAuthorization: false,
      extraHeaders: { "x-ogp-customer-id": auth.customerId }
    });
  })
);

// Upstreams (API/export catalog + generic proxy)
apiRouter.get(
  "/upstreams",
  asyncRoute(async (req, res) => {
    ok(res, listUpstreams());
  })
);

apiRouter.all(
  "/proxy/:service/*",
  asyncRoute(async (req, res) => {
    const { service } = req.params;
    const rest = req.params[0] ? `/${req.params[0]}` : "/";
    await forwardToUpstream(req, res, {
      serviceKey: String(service),
      method: req.method,
      path: rest,
      allowBody: true
    });
  })
);

// Token Authority (admin actions via proxy)
apiRouter.get(
  "/token-authority/config",
  asyncRoute(async (req, res) => {
    ok(res, tokenAuthorityConfig());
  })
);

apiRouter.get(
  "/token-authority/health",
  asyncRoute(async (req, res) => {
    await forwardToTokenAuthority(req, res, { method: "GET", path: "/health" });
  })
);

// Service keys
apiRouter.get(
  "/token-authority/service-keys/active",
  asyncRoute(async (req, res) => {
    await forwardToTokenAuthority(req, res, {
      method: "GET",
      path: "/service-keys/active",
      query: { serviceName: req.query.serviceName }
    });
  })
);

apiRouter.get(
  "/token-authority/service-keys",
  asyncRoute(async (req, res) => {
    await forwardToTokenAuthority(req, res, {
      method: "GET",
      path: "/service-keys",
      query: { serviceName: req.query.serviceName }
    });
  })
);

apiRouter.post(
  "/token-authority/verify/service-key",
  asyncRoute(async (req, res) => {
    await forwardToTokenAuthority(req, res, { method: "POST", path: "/verify/service-key" });
  })
);

apiRouter.get(
  "/token-authority/keys/:keyId",
  asyncRoute(async (req, res) => {
    await forwardToTokenAuthority(req, res, { method: "GET", path: `/keys/${encodeURIComponent(req.params.keyId)}` });
  })
);

apiRouter.get(
  "/token-authority/keys/:service/:keyId",
  asyncRoute(async (req, res) => {
    await forwardToTokenAuthority(req, res, {
      method: "GET",
      path: `/keys/${encodeURIComponent(req.params.service)}/${encodeURIComponent(req.params.keyId)}`
    });
  })
);

// Service tokens
apiRouter.post(
  "/token-authority/token/service/mint",
  asyncRoute(async (req, res) => {
    await forwardToTokenAuthority(req, res, { method: "POST", path: "/token/service/token/mint" });
  })
);

// Domain/account tokens
apiRouter.post(
  "/token-authority/token/issue",
  asyncRoute(async (req, res) => {
    await forwardToTokenAuthority(req, res, { method: "POST", path: "/token/issue" });
  })
);
apiRouter.post(
  "/token-authority/token/verify",
  asyncRoute(async (req, res) => {
    await forwardToTokenAuthority(req, res, { method: "POST", path: "/token/verify" });
  })
);
apiRouter.post(
  "/token-authority/token/revoke",
  asyncRoute(async (req, res) => {
    await forwardToTokenAuthority(req, res, { method: "POST", path: "/token/revoke" });
  })
);
apiRouter.get(
  "/token-authority/token/metadata",
  asyncRoute(async (req, res) => {
    await forwardToTokenAuthority(req, res, { method: "GET", path: "/token/metadata", query: { token: req.query.token } });
  })
);

// Scope introspection
apiRouter.post(
  "/token-authority/introspect/scope",
  asyncRoute(async (req, res) => {
    await forwardToTokenAuthority(req, res, { method: "POST", path: "/introspect/scope" });
  })
);

// Signed domain update broadcast
apiRouter.post(
  "/token-authority/domains/broadcast",
  asyncRoute(async (req, res) => {
    await forwardToTokenAuthority(req, res, { method: "POST", path: "/domains/broadcast" });
  })
);

// DB (admin visibility)
apiRouter.get(
  "/db",
  asyncRoute(async (req, res) => {
    ok(res, await readState());
  })
);

apiRouter.get(
  "/db/catalog",
  asyncRoute(async (req, res) => {
    ok(res, await adminDbCatalog());
  })
);

apiRouter.post(
  "/db/query",
  asyncRoute(async (req, res) => {
    if (!adminDbEnabled()) return badRequest(res, "DB query is only available in postgres store mode");
    const { sql } = req.body || {};
    const data = await adminDbQuery({ sql });
    ok(res, data);
  })
);

// Domain proposals (Model A: customer proposes, platform approves)
apiRouter.get(
  "/domain-proposals",
  asyncRoute(async (req, res) => {
    ok(res, (await readState()).domainProposals || []);
  })
);

apiRouter.post(
  "/domain-proposals",
  asyncRoute(async (req, res) => {
  const { customerId, domain, manifest, contracts, notes } = req.body || {};
  if (!customerId || !domain) return badRequest(res, "customerId and domain are required");
  if (manifest == null) return badRequest(res, "manifest is required");

  const id = `proposal-${Date.now()}`;
  const createdAt = new Date().toISOString();
  const next = await withState((s) => {
    s.domainProposals = s.domainProposals || [];
    s.domainProposals.unshift({
      id,
      customerId,
      domain,
      status: "submitted",
      createdAt,
      updatedAt: createdAt,
      manifest,
      contracts: contracts ?? null,
      notes: notes ?? null,
      decision: null
    });
    return s;
  });
  await appendLog({ level: "info", msg: `domain proposal submitted: ${id} (${customerId}/${domain})` });
  ok(res, next.domainProposals);
  })
);

apiRouter.post(
  "/domain-proposals/:id/approve",
  asyncRoute(async (req, res) => {
  const { id } = req.params;
  const { approvedBy = "admin", ogpSmartContractsVersion, activation = "inactive" } = req.body || {};

  if (!ogpSmartContractsVersion || typeof ogpSmartContractsVersion !== "string") {
    return badRequest(res, "ogpSmartContractsVersion is required to approve");
  }

  const now = new Date().toISOString();
  let domain;
  let customerId;
  const next = await withState((s) => {
    s.domainProposals = s.domainProposals || [];
    const p = s.domainProposals.find((x) => x.id === id);
    if (!p) return s;
    p.status = "approved";
    p.updatedAt = now;
    p.decision = { type: "approved", by: approvedBy, at: now };
    domain = p.domain;
    customerId = p.customerId;

    // Create a release record that can later be activated across regions.
    s.domainReleases = s.domainReleases || [];
    const releaseId = `release-${Date.now()}`;
    s.domainReleases.unshift({
      id: releaseId,
      proposalId: id,
      customerId: p.customerId,
      domain: p.domain,
      ogpSmartContractsVersion: ogpSmartContractsVersion ?? null,
      status: activation === "active" ? "active" : "released",
      createdAt: now,
      activatedAt: activation === "active" ? now : null
    });

    // If activated immediately, also ensure a domain record exists.
    if (activation === "active") {
      s.domains = s.domains || [];
      const version = "1.0.0";
      const existing = s.domains.find((d) => d.domain === p.domain && d.version === version);
      if (!existing) {
        const domId = `domain-${p.domain}@${version}`;
        s.domains.push({ id: domId, domain: p.domain, version, displayName: p.domain });
      }
    }
    return s;
  });

  const exists = (next.domainProposals || []).some((x) => x.id === id);
  if (!exists) return notFound(res, "proposal not found");
  await appendLog({ level: "info", msg: `domain proposal approved: ${id} (${customerId}/${domain})` });
  ok(res, { proposals: next.domainProposals, releases: next.domainReleases, domains: next.domains });
  })
);

apiRouter.post(
  "/domain-proposals/:id/reject",
  asyncRoute(async (req, res) => {
  const { id } = req.params;
  const { rejectedBy = "admin", reason } = req.body || {};
  const now = new Date().toISOString();
  const next = await withState((s) => {
    s.domainProposals = s.domainProposals || [];
    const p = s.domainProposals.find((x) => x.id === id);
    if (!p) return s;
    p.status = "rejected";
    p.updatedAt = now;
    p.decision = { type: "rejected", by: rejectedBy, at: now, reason: reason ?? null };
    return s;
  });
  const exists = (next.domainProposals || []).some((x) => x.id === id);
  if (!exists) return notFound(res, "proposal not found");
  await appendLog({ level: "warn", msg: `domain proposal rejected: ${id}` });
  ok(res, next.domainProposals);
  })
);

apiRouter.get(
  "/domain-releases",
  asyncRoute(async (req, res) => {
    ok(res, (await readState()).domainReleases || []);
  })
);

apiRouter.post(
  "/domain-releases/:id/activate",
  asyncRoute(async (req, res) => {
  const { id } = req.params;
  const now = new Date().toISOString();
  const next = await withState((s) => {
    s.domainReleases = s.domainReleases || [];
    const r = s.domainReleases.find((x) => x.id === id);
    if (!r) return s;
    r.status = "active";
    r.activatedAt = now;

    // Ensure domain exists when release is activated.
    s.domains = s.domains || [];
    const version = "1.0.0";
    const existing = s.domains.find((d) => d.domain === r.domain && d.version === version);
    if (!existing) {
      const domId = `domain-${r.domain}@${version}`;
      s.domains.push({ id: domId, domain: r.domain, version, displayName: r.domain });
    }
    return s;
  });
  const exists = (next.domainReleases || []).some((x) => x.id === id);
  if (!exists) return notFound(res, "release not found");
  await appendLog({ level: "info", msg: `domain release activated: ${id}` });
  ok(res, { releases: next.domainReleases, domains: next.domains });
  })
);

// Nodes
apiRouter.get(
  "/nodes",
  asyncRoute(async (req, res) => {
    ok(res, (await readState()).nodes || []);
  })
);

apiRouter.post(
  "/nodes",
  asyncRoute(async (req, res) => {
  const { name, host, region, status = "active" } = req.body || {};
  if (!name || !host) return badRequest(res, "name and host are required");
  const id = `node-${Date.now()}`;
  const next = await withState((s) => {
    s.nodes = s.nodes || [];
    s.nodes.push({ id, name, host, region: region || null, status });
    return s;
  });
  await appendLog({ level: "info", msg: `node added: ${id}` });
  ok(res, next.nodes);
  })
);

apiRouter.patch(
  "/nodes/:id",
  asyncRoute(async (req, res) => {
  const { id } = req.params;
  const { name, host, region, status } = req.body || {};
  const next = await withState((s) => {
    const n = (s.nodes || []).find((x) => x.id === id);
    if (!n) return s;
    if (typeof name === "string") n.name = name;
    if (typeof host === "string") n.host = host;
    if (typeof region === "string" || region === null) n.region = region;
    if (typeof status === "string") n.status = status;
    return s;
  });
  const exists = (next.nodes || []).some((x) => x.id === id);
  if (!exists) return notFound(res, "node not found");
  await appendLog({ level: "info", msg: `node updated: ${id}` });
  ok(res, next.nodes);
  })
);

apiRouter.delete(
  "/nodes/:id",
  asyncRoute(async (req, res) => {
  const { id } = req.params;
  const before = await readState();
  if (!(before.nodes || []).some((x) => x.id === id)) return notFound(res, "node not found");
  const next = await withState((s) => {
    s.nodes = (s.nodes || []).filter((x) => x.id !== id);
    return s;
  });
  await appendLog({ level: "info", msg: `node removed: ${id}` });
  ok(res, next.nodes);
  })
);

// Services
apiRouter.get(
  "/services",
  asyncRoute(async (req, res) => {
    ok(res, (await readState()).services || []);
  })
);

// Licenses
apiRouter.get(
  "/licenses",
  asyncRoute(async (req, res) => {
    ok(res, (await readState()).licenses || []);
  })
);

apiRouter.post(
  "/licenses",
  asyncRoute(async (req, res) => {
    const {
      name,
      status = "active",
      ledgerMode,
      dbMode,
      domainMode,
      features,
      usage
    } = req.body || {};

    if (!name || typeof name !== "string") return badRequest(res, "name is required");
    const id = `lic-${Date.now()}`;
    const now = new Date().toISOString();

    const next = await withState((s) => {
      s.licenses = s.licenses || [];
      s.licenses.unshift({
        id,
        name,
        status,
        ledgerMode: ledgerMode ?? null,
        dbMode: dbMode ?? null,
        domainMode: domainMode ?? null,
        features: features ?? null,
        usage: usage ?? null,
        createdAt: now,
        updatedAt: now
      });
      return s;
    });

    await appendLog({ level: "info", msg: `license created: ${id} (${name})` });
    ok(res, next.licenses);
  })
);

apiRouter.patch(
  "/licenses/:id",
  asyncRoute(async (req, res) => {
    const { id } = req.params;
    const { name, status, ledgerMode, dbMode, domainMode, features, usage } = req.body || {};
    const now = new Date().toISOString();

    const next = await withState((s) => {
      s.licenses = s.licenses || [];
      const lic = s.licenses.find((x) => x.id === id);
      if (!lic) return s;
      if (typeof name === "string") lic.name = name;
      if (typeof status === "string") lic.status = status;
      if (typeof ledgerMode === "string" || ledgerMode === null) lic.ledgerMode = ledgerMode;
      if (typeof dbMode === "string" || dbMode === null) lic.dbMode = dbMode;
      if (typeof domainMode === "string" || domainMode === null) lic.domainMode = domainMode;
      if (features !== undefined) lic.features = features;
      if (usage !== undefined) lic.usage = usage;
      lic.updatedAt = now;
      return s;
    });

    const exists = (next.licenses || []).some((x) => x.id === id);
    if (!exists) return notFound(res, "license not found");
    await appendLog({ level: "info", msg: `license updated: ${id}` });
    ok(res, next.licenses);
  })
);

apiRouter.delete(
  "/licenses/:id",
  asyncRoute(async (req, res) => {
    const { id } = req.params;
    const before = await readState();
    if (!(before.licenses || []).some((x) => x.id === id)) return notFound(res, "license not found");
    const next = await withState((s) => {
      s.licenses = (s.licenses || []).filter((x) => x.id !== id);
      s.customerLicenses = (s.customerLicenses || []).filter((a) => a.licenseId !== id);
      return s;
    });
    await appendLog({ level: "info", msg: `license deleted: ${id}` });
    ok(res, { licenses: next.licenses, customerLicenses: next.customerLicenses });
  })
);

// Customer license assignments
apiRouter.get(
  "/customer-licenses",
  asyncRoute(async (req, res) => {
    const { customerId } = req.query || {};
    const list = (await readState()).customerLicenses || [];
    ok(res, customerId ? list.filter((x) => x.customerId === String(customerId)) : list);
  })
);

apiRouter.post(
  "/customer-licenses",
  asyncRoute(async (req, res) => {
    const { customerId, licenseId, validFrom, validTo, status = "active", notes } = req.body || {};
    if (!customerId || !licenseId) return badRequest(res, "customerId and licenseId are required");
    if (!isIsoDateOrNull(validFrom)) return badRequest(res, "validFrom must be ISO date or null");
    if (!isIsoDateOrNull(validTo)) return badRequest(res, "validTo must be ISO date or null");
    if (validFrom && validTo && new Date(validFrom) > new Date(validTo)) {
      return badRequest(res, "validFrom must be <= validTo");
    }

    const id = `custlic-${Date.now()}`;
    const assignedAt = new Date().toISOString();

    const next = await withState((s) => {
      s.customers = s.customers || [];
      if (!s.customers.some((c) => c.id === customerId)) return s;
      s.licenses = s.licenses || [];
      if (!s.licenses.some((l) => l.id === licenseId)) return s;

      s.customerLicenses = s.customerLicenses || [];

      // Enforce one active license per customer: deactivate previous active.
      if (status === "active") {
        for (const a of s.customerLicenses) {
          if (a.customerId === customerId && a.status === "active") a.status = "inactive";
        }
      }

      s.customerLicenses.unshift({
        id,
        customerId,
        licenseId,
        status,
        validFrom: validFrom || null,
        validTo: validTo || null,
        assignedAt,
        notes: notes ?? null
      });
      return s;
    });

    const customerExists = (next.customers || []).some((c) => c.id === customerId);
    if (!customerExists) return notFound(res, "customer not found");
    const licenseExists = (next.licenses || []).some((l) => l.id === licenseId);
    if (!licenseExists) return notFound(res, "license not found");

    await appendLog({ level: "info", msg: `license assigned: ${licenseId} -> ${customerId}` });
    ok(res, next.customerLicenses);
  })
);

apiRouter.patch(
  "/customer-licenses/:id",
  asyncRoute(async (req, res) => {
    const { id } = req.params;
    const { status, validFrom, validTo, notes } = req.body || {};
    if (!isIsoDateOrNull(validFrom)) return badRequest(res, "validFrom must be ISO date or null");
    if (!isIsoDateOrNull(validTo)) return badRequest(res, "validTo must be ISO date or null");
    if (validFrom && validTo && new Date(validFrom) > new Date(validTo)) {
      return badRequest(res, "validFrom must be <= validTo");
    }

    const next = await withState((s) => {
      s.customerLicenses = s.customerLicenses || [];
      const a = s.customerLicenses.find((x) => x.id === id);
      if (!a) return s;

      if (typeof status === "string") {
        if (status === "active") {
          for (const other of s.customerLicenses) {
            if (other.customerId === a.customerId && other.status === "active") other.status = "inactive";
          }
        }
        a.status = status;
      }
      if (validFrom !== undefined) a.validFrom = validFrom || null;
      if (validTo !== undefined) a.validTo = validTo || null;
      if (notes !== undefined) a.notes = notes;
      return s;
    });

    const exists = (next.customerLicenses || []).some((x) => x.id === id);
    if (!exists) return notFound(res, "customer license assignment not found");
    await appendLog({ level: "info", msg: `customer license updated: ${id}` });
    ok(res, next.customerLicenses);
  })
);

apiRouter.delete(
  "/customer-licenses/:id",
  asyncRoute(async (req, res) => {
    const { id } = req.params;
    const before = await readState();
    if (!(before.customerLicenses || []).some((x) => x.id === id)) return notFound(res, "customer license assignment not found");
    const next = await withState((s) => {
      s.customerLicenses = (s.customerLicenses || []).filter((x) => x.id !== id);
      return s;
    });
    await appendLog({ level: "info", msg: `customer license removed: ${id}` });
    ok(res, next.customerLicenses);
  })
);

apiRouter.post(
  "/services",
  asyncRoute(async (req, res) => {
  const { name, nodeId, type, status = "running" } = req.body || {};
  if (!name || !type) return badRequest(res, "name and type are required");
  const id = `svc-${Date.now()}`;
  const next = await withState((s) => {
    s.services = s.services || [];
    s.services.push({ id, name, type, nodeId: nodeId || null, status });
    return s;
  });
  await appendLog({ level: "info", msg: `service added: ${id}` });
  ok(res, next.services);
  })
);

apiRouter.patch(
  "/services/:id",
  asyncRoute(async (req, res) => {
  const { id } = req.params;
  const { name, nodeId, type, status } = req.body || {};
  const next = await withState((s) => {
    const svc = (s.services || []).find((x) => x.id === id);
    if (!svc) return s;
    if (typeof name === "string") svc.name = name;
    if (typeof type === "string") svc.type = type;
    if (typeof nodeId === "string" || nodeId === null) svc.nodeId = nodeId;
    if (typeof status === "string") svc.status = status;
    return s;
  });
  const exists = (next.services || []).some((x) => x.id === id);
  if (!exists) return notFound(res, "service not found");
  await appendLog({ level: "info", msg: `service updated: ${id}` });
  ok(res, next.services);
  })
);

apiRouter.delete(
  "/services/:id",
  asyncRoute(async (req, res) => {
  const { id } = req.params;
  const before = await readState();
  if (!(before.services || []).some((x) => x.id === id)) return notFound(res, "service not found");
  const next = await withState((s) => {
    s.services = (s.services || []).filter((x) => x.id !== id);
    return s;
  });
  await appendLog({ level: "info", msg: `service removed: ${id}` });
  ok(res, next.services);
  })
);

// Customers
apiRouter.get(
  "/customers",
  asyncRoute(async (req, res) => {
    ok(res, (await readState()).customers || []);
  })
);

apiRouter.get(
  "/customers/:id/deployment",
  asyncRoute(async (req, res) => {
    const { id: customerId } = req.params;
    const format = normalizeFormat(req.query?.format || "docker-compose");
    if (!format) return badRequest(res, "format must be docker-compose or k8s");

    const state = await readState();
    const customer = (state.customers || []).find((c) => c.id === customerId);
    if (!customer) return notFound(res, "customer not found");

    const active = getActiveLicenseForCustomer(state, customerId);
    if (!active) return res.status(403).json({ ok: false, error: "no active license for customer" });

    const bundle = buildDeploymentBundle({
      customer,
      license: active.license,
      assignment: active.assignment,
      format
    });

    ok(res, bundle);
  })
);

apiRouter.post(
  "/customers",
  asyncRoute(async (req, res) => {
  const { name, customerId, status = "active" } = req.body || {};
  if (!name) return badRequest(res, "name is required");
  const id = customerId || `cust-${Date.now()}`;
  const next = await withState((s) => {
    s.customers = s.customers || [];
    if (s.customers.some((c) => c.id === id)) return s;
    s.customers.push({ id, name, status });
    return s;
  });
  if ((next.customers || []).some((c) => c.id === id && c.name !== name)) {
    return badRequest(res, "customerId already exists");
  }
  await appendLog({ level: "info", msg: `customer onboarded: ${id}` });
  ok(res, next.customers);
  })
);

apiRouter.patch(
  "/customers/:id",
  asyncRoute(async (req, res) => {
  const { id } = req.params;
  const { name, status } = req.body || {};
  const next = await withState((s) => {
    const c = (s.customers || []).find((x) => x.id === id);
    if (!c) return s;
    if (typeof name === "string") c.name = name;
    if (typeof status === "string") c.status = status;
    return s;
  });
  const exists = (next.customers || []).some((x) => x.id === id);
  if (!exists) return notFound(res, "customer not found");
  await appendLog({ level: "info", msg: `customer updated: ${id}` });
  ok(res, next.customers);
  })
);

apiRouter.post(
  "/customers/:id/suspend",
  asyncRoute(async (req, res) => {
  const { id } = req.params;
  const next = await withState((s) => {
    const c = (s.customers || []).find((x) => x.id === id);
    if (!c) return s;
    c.status = "suspended";
    return s;
  });
  const exists = (next.customers || []).some((x) => x.id === id);
  if (!exists) return notFound(res, "customer not found");
  await appendLog({ level: "warn", msg: `customer suspended: ${id}` });
  ok(res, next.customers);
  })
);

apiRouter.post(
  "/customers/:id/offboard",
  asyncRoute(async (req, res) => {
  const { id } = req.params;
  const before = await readState();
  if (!(before.customers || []).some((x) => x.id === id)) return notFound(res, "customer not found");
  const next = await withState((s) => {
    s.customers = (s.customers || []).filter((x) => x.id !== id);
    return s;
  });
  await appendLog({ level: "info", msg: `customer offboarded: ${id}` });
  ok(res, next.customers);
  })
);

// Domains
apiRouter.get(
  "/domains",
  asyncRoute(async (req, res) => {
    ok(res, (await readState()).domains || []);
  })
);

apiRouter.post(
  "/domains",
  asyncRoute(async (req, res) => {
  const { domain, version = "1.0.0", displayName, domainMode, smartContracts } = req.body || {};
  if (!domain) return badRequest(res, "domain is required");
  if (!version || typeof version !== "string") return badRequest(res, "version is required");

  let normalizedMode;
  let normalizedContracts;
  try {
    normalizedMode = normalizeDomainMode(domainMode);
    normalizedContracts = normalizeSmartContracts(smartContracts);
  } catch (e) {
    return badRequest(res, e.message);
  }

  // Only allow contract attachment for custom/private modes.
  if (normalizedMode !== "custom" && normalizedMode !== "private") {
    normalizedContracts = [];
  }

  const manifest = buildDomainManifest({
    domain,
    version,
    displayName: displayName || domain,
    domainMode: normalizedMode || "shared",
    smartContracts: normalizedContracts
  });

  // Broadcast first (fail-closed): if we can't publish the domain update, do not persist it in Admin state.
  try {
    const b = await broadcastDomainChange({ action: "ADDED", domain, manifest });
    await appendLog({ level: "info", msg: `domain broadcast ok (${b.via}): ${domain}@${version}` });
  } catch (e) {
    await appendLog({ level: "error", msg: `domain broadcast failed: ${domain}@${version} (${e.message})` });
    return res.status(502).json({ ok: false, error: "domain_broadcast_failed", message: e.message });
  }

  const before = await readState();
  if ((before.domains || []).some((d) => d.domain === domain && d.version === version)) {
    return badRequest(res, "domain and version already exist");
  }

  const id = `domain-${domain}@${version}`;
  const next = await withState((s) => {
    s.domains = s.domains || [];
    s.domains.push({
      id,
      domain,
      version,
      displayName: displayName || domain,
      domainMode: normalizedMode || "shared",
      smartContracts: normalizedContracts,
      manifest
    });
    return s;
  });
  await appendLog({ level: "info", msg: `domain created: ${domain}` });
  ok(res, next.domains);
  })
);

apiRouter.patch(
  "/domains/:id",
  asyncRoute(async (req, res) => {
  const { id } = req.params;
  const { version, displayName, domainMode, smartContracts } = req.body || {};
  const before = await readState();
  const current = (before.domains || []).find((x) => x.id === id);
  if (!current) return notFound(res, "domain not found");

  if (version !== undefined) {
    if (!version || typeof version !== "string") return badRequest(res, "version is required");
    const conflict = (before.domains || []).some(
      (d) => d.id !== id && d.domain === current.domain && d.version === version
    );
    if (conflict) return badRequest(res, "domain and version already exist");
  }

  let normalizedMode;
  let normalizedContracts;
  try {
    normalizedMode = domainMode === undefined ? undefined : normalizeDomainMode(domainMode);
    normalizedContracts = smartContracts === undefined ? undefined : normalizeSmartContracts(smartContracts);
  } catch (e) {
    return badRequest(res, e.message);
  }

  const next = await withState((s) => {
    s.domains = s.domains || [];
    const d = s.domains.find((x) => x.id === id);
    if (!d) return s;

    if (typeof version === "string") {
      d.version = version;
      d.id = `domain-${d.domain}@${d.version}`;
    }
    if (typeof displayName === "string") d.displayName = displayName;

    if (normalizedMode !== undefined) d.domainMode = normalizedMode || "shared";
    if (normalizedContracts !== undefined) d.smartContracts = normalizedContracts;

    // Enforce: only custom/private store contracts.
    if (d.domainMode !== "custom" && d.domainMode !== "private") {
      d.smartContracts = [];
    }

    d.manifest = buildDomainManifest({
      domain: d.domain,
      version: d.version,
      displayName: d.displayName || d.domain,
      domainMode: d.domainMode || "shared",
      smartContracts: d.smartContracts || []
    });
    return s;
  });

  // Broadcast after computing next state but before responding. (Fail-closed for external consistency)
  const updated = (next.domains || []).find((x) => x.id === id || (x.domain === current.domain && x.version === (version || current.version)));
  if (updated?.manifest) {
    try {
      const b = await broadcastDomainChange({ action: "UPDATED", domain: updated.domain, manifest: updated.manifest });
      await appendLog({ level: "info", msg: `domain broadcast ok (${b.via}): ${updated.domain}@${updated.version}` });
    } catch (e) {
      await appendLog({ level: "error", msg: `domain broadcast failed: ${updated.domain}@${updated.version} (${e.message})` });
      return res.status(502).json({ ok: false, error: "domain_broadcast_failed", message: e.message });
    }
  }
  await appendLog({ level: "info", msg: `domain updated: ${id}` });
  ok(res, next.domains);
  })
);

apiRouter.delete(
  "/domains/:id",
  asyncRoute(async (req, res) => {
  const { id } = req.params;
  const before = await readState();
  if (!(before.domains || []).some((x) => x.id === id)) return notFound(res, "domain not found");
  const next = await withState((s) => {
    s.domains = (s.domains || []).filter((x) => x.id !== id);
    return s;
  });
  await appendLog({ level: "info", msg: `domain deleted: ${id}` });
  ok(res, next.domains);
  })
);

// Keys
apiRouter.get(
  "/keys",
  asyncRoute(async (req, res) => {
    ok(res, (await readState()).keys || { activeKeyId: null, keys: [] });
  })
);

apiRouter.post(
  "/keys/rotate",
  asyncRoute(async (req, res) => {
  const id = `key-${Date.now()}`;
  const next = await withState((s) => {
    s.keys = s.keys || { activeKeyId: null, keys: [] };
    s.keys.keys = s.keys.keys || [];
    if (s.keys.activeKeyId) {
      const prev = s.keys.keys.find((k) => k.id === s.keys.activeKeyId);
      if (prev) prev.status = "retired";
    }
    s.keys.keys.unshift({ id, status: "active", createdAt: new Date().toISOString() });
    s.keys.activeKeyId = id;
    return s;
  });
  await appendLog({ level: "info", msg: `key rotated: ${id}` });
  ok(res, next.keys);
  })
);

// Logs
apiRouter.get(
  "/logs",
  asyncRoute(async (req, res) => {
  const limit = Math.min(Number(req.query.limit || 200), 5000);
  const sources = req.query.sources;
  const levels = req.query.levels;
  const categories = req.query.categories;
  const since = req.query.since;
  ok(
    res,
    await listLogs({
      limit,
      sources,
      levels,
      categories,
      since
    })
  );
  })
);

apiRouter.get(
  "/settings/logs",
  asyncRoute(async (req, res) => {
    ok(res, await getLogSettings());
  })
);

apiRouter.put(
  "/settings/logs",
  asyncRoute(async (req, res) => {
    const body = req.body && typeof req.body === "object" ? req.body : {};
    ok(res, await updateLogSettings(body));
  })
);

apiRouter.post(
  "/logs/ingest",
  asyncRoute(async (req, res) => {
    // If request reached here without admin cookie, it must have the shared secret.
    if (isAdminAuthEnabled() && !req.adminUser && !isLogIngestAuthorized(req)) {
      return res.status(401).json({ ok: false, error: "unauthorized" });
    }

    const body = req.body && typeof req.body === "object" ? req.body : {};
    const entries = Array.isArray(body.entries) ? body.entries : [];
    if (entries.length > 5000) return res.status(413).json({ ok: false, error: "too_many_entries" });

    const max = body.max != null ? Number(body.max) : undefined;

    // Default source/category if caller didn't set them.
    const normalized = entries.map((e) => {
      if (!e || typeof e !== "object") return e;
      return {
        source: e.source || String(req.headers["x-ogp-log-source"] || "").trim() || "external",
        category: e.category || "audit",
        ...e
      };
    });

    const r = await ingestLogs(normalized, { max });
    ok(res, r);
  })
);

// Metrics
apiRouter.get(
  "/metrics/health",
  asyncRoute(async (req, res) => {
  const s = await readState();
  const nodes = s.nodes || [];
  const services = s.services || [];
  ok(res, {
    nodes: {
      total: nodes.length,
      active: nodes.filter((n) => n.status === "active").length,
      suspended: nodes.filter((n) => n.status === "suspended").length
    },
    services: {
      total: services.length,
      running: services.filter((x) => x.status === "running").length,
      stopped: services.filter((x) => x.status === "stopped").length
    }
  });
  })
);

apiRouter.get(
  "/metrics/billing",
  asyncRoute(async (req, res) => {
    const b = (await readState()).billing || { currency: "USD", usage: [], invoices: [] };
    ok(res, b);
  })
);

apiRouter.use((err, req, res, next) => {
  // eslint-disable-next-line no-console
  console.error(err);
  if (res.headersSent) return next(err);
  res.status(500).json({ ok: false, error: "Internal server error" });
});

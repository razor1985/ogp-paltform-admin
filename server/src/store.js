import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import { Pool } from "pg";
import { defaultState } from "./defaultState.js";

const dataDir = path.resolve(process.cwd(), "data");
const statePath = path.join(dataDir, "state.json");

const storeMode =
  process.env.OGP_ADMIN_STORE ||
  (process.env.DATABASE_URL || process.env.OGP_ADMIN_DATABASE_URL ? "postgres" : "file");

let pool;
let pgInit;

const DEFAULT_LOG_SETTINGS = {
  retentionDays: 30,
  maxEntries: 200000,
  captureCustomerTraffic: true
};

function normalizeLogSettings(raw) {
  const inObj = raw && typeof raw === "object" ? raw : {};
  const retentionDays = Math.max(1, Math.min(365, Number(inObj.retentionDays ?? DEFAULT_LOG_SETTINGS.retentionDays) || 30));
  const maxEntries = Math.max(1000, Math.min(2_000_000, Number(inObj.maxEntries ?? DEFAULT_LOG_SETTINGS.maxEntries) || 200000));
  const captureCustomerTraffic = inObj.captureCustomerTraffic ?? DEFAULT_LOG_SETTINGS.captureCustomerTraffic;
  return { retentionDays, maxEntries, captureCustomerTraffic: !!captureCustomerTraffic };
}

function getLogSettingsFromState(state) {
  const s = state && typeof state === "object" ? state : {};
  return normalizeLogSettings(s.settings?.logs);
}

function cutoffIsoForRetentionDays(retentionDays) {
  const days = Number(retentionDays) || DEFAULT_LOG_SETTINGS.retentionDays;
  const d = new Date(Date.now() - days * 24 * 60 * 60 * 1000);
  return d.toISOString();
}

function normalizeLogEntry(entry) {
  const e = entry && typeof entry === "object" ? entry : {};
  const ts = e.ts ? new Date(e.ts) : new Date();
  const tsIso = Number.isNaN(ts.getTime()) ? new Date().toISOString() : ts.toISOString();
  const level = String(e.level || "info").toLowerCase();
  const msg = String(e.msg || "").slice(0, 4000);
  const source = e.source != null ? String(e.source).slice(0, 120) : "platform-admin";
  const category = e.category != null ? String(e.category).slice(0, 80) : "audit";
  const action = e.action != null ? String(e.action).slice(0, 160) : null;
  const actor = e.actor && typeof e.actor === "object" ? e.actor : null;
  const target = e.target && typeof e.target === "object" ? e.target : null;
  const meta = e.meta && typeof e.meta === "object" ? e.meta : null;
  return { ts: tsIso, level, msg, source, category, action, actor, target, meta };
}

function isPostgresMode() {
  return storeMode === "postgres";
}

export function adminDbEnabled() {
  return isPostgresMode();
}

function normalizeSqlForReadOnlyQuery(sql) {
  const raw = String(sql || "").trim();
  if (!raw) throw new Error("sql is required");

  // Basic hardening: only allow SELECT-like statements.
  // - Allow WITH ... SELECT
  // - Reject obvious mutating keywords.
  const lowered = raw.toLowerCase();
  const startsOk = lowered.startsWith("select") || lowered.startsWith("with");
  if (!startsOk) throw new Error("Only SELECT queries are allowed");

  const forbidden = /\b(insert|update|delete|drop|alter|create|truncate|grant|revoke|vacuum|analyze)\b/i;
  if (forbidden.test(raw)) throw new Error("Query contains forbidden keyword");

  // Single-statement only.
  const parts = raw.split(";").map((p) => p.trim()).filter(Boolean);
  if (parts.length !== 1) throw new Error("Only a single SQL statement is allowed");
  return parts[0];
}

export async function adminDbCatalog() {
  if (!isPostgresMode()) {
    return {
      enabled: false,
      storeMode,
      currentDatabase: null,
      databases: [],
      tables: []
    };
  }

  await ensurePostgres();

  const [cur, dbs, tables] = await Promise.all([
    pool.query("SELECT current_database() AS name"),
    pool.query("SELECT datname AS name FROM pg_database WHERE datistemplate = false ORDER BY datname"),
    pool.query(
      `SELECT table_schema AS schema, table_name AS name
       FROM information_schema.tables
       WHERE table_type = 'BASE TABLE'
         AND table_schema NOT IN ('pg_catalog','information_schema')
       ORDER BY table_schema, table_name`
    )
  ]);

  return {
    enabled: true,
    storeMode,
    currentDatabase: cur.rows[0]?.name || null,
    databases: dbs.rows,
    tables: tables.rows
  };
}

export async function adminDbQuery({ sql }) {
  if (!isPostgresMode()) throw new Error("Admin DB query is only available in postgres store mode");
  await ensurePostgres();

  const normalized = normalizeSqlForReadOnlyQuery(sql);
  // Guard rails: cap output size.
  const wrapped = `SELECT * FROM (${normalized}) AS q LIMIT 5000`;

  const r = await pool.query(wrapped);
  const columns = (r.fields || []).map((f) => f.name);
  return { columns, rows: r.rows, rowCount: r.rowCount };
}

async function readStateFromFile() {
  if (!fs.existsSync(statePath)) {
    await fsp.mkdir(dataDir, { recursive: true });
    await fsp.writeFile(statePath, JSON.stringify(defaultState, null, 2));
    return structuredClone(defaultState);
  }
  const raw = await fsp.readFile(statePath, "utf-8");
  const loaded = JSON.parse(raw);

  // Forward-compatible schema migration: add any newly introduced top-level fields.
  const merged = structuredClone(defaultState);
  for (const [k, v] of Object.entries(loaded || {})) merged[k] = v;
  if (loaded?.keys && typeof loaded.keys === "object") {
    merged.keys = { ...structuredClone(defaultState.keys), ...loaded.keys };
  }
  if (loaded?.billing && typeof loaded.billing === "object") {
    merged.billing = { ...structuredClone(defaultState.billing), ...loaded.billing };
  }
  return merged;
}

async function writeStateToFile(nextState) {
  await fsp.mkdir(dataDir, { recursive: true });
  await fsp.writeFile(statePath, JSON.stringify(nextState, null, 2));
}

async function ensurePostgres() {
  if (pgInit) return pgInit;
  pgInit = (async () => {
    const connectionString = process.env.DATABASE_URL || process.env.OGP_ADMIN_DATABASE_URL;
    if (!connectionString) {
      throw new Error("DATABASE_URL (or OGP_ADMIN_DATABASE_URL) is required for postgres store");
    }
    // Per deployment requirements: do not use SSL/TLS for DB connections.
    pool = new Pool({ connectionString });

    // Normalized schema (keeps API-compatible state shape but stores in separate tables).
    await pool.query(`
      CREATE TABLE IF NOT EXISTS ogp_platform_admin_lock (
        id TEXT PRIMARY KEY
      );

      CREATE TABLE IF NOT EXISTS ogp_platform_admin_nodes (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        host TEXT NOT NULL,
        region TEXT,
        status TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS ogp_platform_admin_services (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        type TEXT NOT NULL,
        node_id TEXT,
        status TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS ogp_platform_admin_customers (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        status TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS ogp_platform_admin_licenses (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        status TEXT NOT NULL,
        ledger_mode TEXT,
        db_mode TEXT,
        domain_mode TEXT,
        features JSONB,
        usage JSONB,
        created_at TIMESTAMPTZ NOT NULL,
        updated_at TIMESTAMPTZ NOT NULL
      );

      CREATE TABLE IF NOT EXISTS ogp_platform_admin_customer_licenses (
        id TEXT PRIMARY KEY,
        customer_id TEXT NOT NULL,
        license_id TEXT NOT NULL,
        status TEXT NOT NULL,
        valid_from TIMESTAMPTZ,
        valid_to TIMESTAMPTZ,
        assigned_at TIMESTAMPTZ NOT NULL,
        notes JSONB
      );
      CREATE INDEX IF NOT EXISTS ogp_platform_admin_customer_licenses_customer_idx
        ON ogp_platform_admin_customer_licenses(customer_id);
      CREATE INDEX IF NOT EXISTS ogp_platform_admin_customer_licenses_license_idx
        ON ogp_platform_admin_customer_licenses(license_id);
      CREATE UNIQUE INDEX IF NOT EXISTS ogp_platform_admin_customer_licenses_one_active_per_customer
        ON ogp_platform_admin_customer_licenses(customer_id)
        WHERE status = 'active';

      CREATE TABLE IF NOT EXISTS ogp_platform_admin_domains (
        id TEXT PRIMARY KEY,
        domain TEXT NOT NULL,
        version TEXT NOT NULL,
        display_name TEXT NOT NULL
      );
      CREATE UNIQUE INDEX IF NOT EXISTS ogp_platform_admin_domains_domain_version_uq
        ON ogp_platform_admin_domains(domain, version);

      -- Forward-compatible schema evolution for domains.
      ALTER TABLE ogp_platform_admin_domains
        ADD COLUMN IF NOT EXISTS domain_mode TEXT;
      ALTER TABLE ogp_platform_admin_domains
        ADD COLUMN IF NOT EXISTS smart_contracts JSONB;
      ALTER TABLE ogp_platform_admin_domains
        ADD COLUMN IF NOT EXISTS manifest JSONB;

      CREATE TABLE IF NOT EXISTS ogp_platform_admin_domain_proposals (
        id TEXT PRIMARY KEY,
        customer_id TEXT NOT NULL,
        domain TEXT NOT NULL,
        status TEXT NOT NULL,
        created_at TIMESTAMPTZ NOT NULL,
        updated_at TIMESTAMPTZ NOT NULL,
        manifest JSONB NOT NULL,
        contracts JSONB,
        notes JSONB,
        decision JSONB
      );

      CREATE TABLE IF NOT EXISTS ogp_platform_admin_domain_releases (
        id TEXT PRIMARY KEY,
        proposal_id TEXT NOT NULL,
        customer_id TEXT NOT NULL,
        domain TEXT NOT NULL,
        ogp_smart_contracts_version TEXT,
        status TEXT NOT NULL,
        created_at TIMESTAMPTZ NOT NULL,
        activated_at TIMESTAMPTZ
      );

      CREATE TABLE IF NOT EXISTS ogp_platform_admin_keyring (
        id TEXT PRIMARY KEY,
        active_key_id TEXT
      );
      CREATE TABLE IF NOT EXISTS ogp_platform_admin_keys (
        id TEXT PRIMARY KEY,
        status TEXT NOT NULL,
        created_at TIMESTAMPTZ NOT NULL
      );

      CREATE TABLE IF NOT EXISTS ogp_platform_admin_logs (
        ts TIMESTAMPTZ NOT NULL,
        level TEXT NOT NULL,
        msg TEXT NOT NULL
      );

      -- Forward-compatible schema evolution for logs (structured audit/tx logging).
      ALTER TABLE ogp_platform_admin_logs
        ADD COLUMN IF NOT EXISTS source TEXT;
      ALTER TABLE ogp_platform_admin_logs
        ADD COLUMN IF NOT EXISTS category TEXT;
      ALTER TABLE ogp_platform_admin_logs
        ADD COLUMN IF NOT EXISTS action TEXT;
      ALTER TABLE ogp_platform_admin_logs
        ADD COLUMN IF NOT EXISTS actor JSONB;
      ALTER TABLE ogp_platform_admin_logs
        ADD COLUMN IF NOT EXISTS target JSONB;
      ALTER TABLE ogp_platform_admin_logs
        ADD COLUMN IF NOT EXISTS meta JSONB;
      CREATE INDEX IF NOT EXISTS ogp_platform_admin_logs_ts_idx ON ogp_platform_admin_logs(ts DESC);
      CREATE INDEX IF NOT EXISTS ogp_platform_admin_logs_source_idx ON ogp_platform_admin_logs(source);

      CREATE TABLE IF NOT EXISTS ogp_platform_admin_settings (
        id TEXT PRIMARY KEY,
        settings JSONB NOT NULL
      );

      CREATE TABLE IF NOT EXISTS ogp_platform_admin_billing (
        id TEXT PRIMARY KEY,
        billing JSONB NOT NULL
      );

      -- Append-only audit trail for customer access tokens (do NOT store raw token strings).
      CREATE TABLE IF NOT EXISTS ogp_platform_admin_customer_access_token_audit (
        id TEXT PRIMARY KEY,
        customer_id TEXT NOT NULL,
        license_id TEXT,
        assignment_id TEXT,
        jti TEXT,
        kid TEXT,
        scopes JSONB,
        ttl_seconds INT,
        issued_at TIMESTAMPTZ NOT NULL,
        expires_at TIMESTAMPTZ,
        ip TEXT,
        user_agent TEXT,
        meta JSONB
      );
      CREATE INDEX IF NOT EXISTS ogp_platform_admin_customer_access_token_audit_customer_idx
        ON ogp_platform_admin_customer_access_token_audit(customer_id, issued_at DESC);
    `);

    await pool.query(
      "INSERT INTO ogp_platform_admin_lock (id) VALUES ($1) ON CONFLICT (id) DO NOTHING",
      ["default"]
    );
    await pool.query(
      "INSERT INTO ogp_platform_admin_keyring (id, active_key_id) VALUES ($1, $2) ON CONFLICT (id) DO NOTHING",
      ["default", null]
    );
    await pool.query(
      "INSERT INTO ogp_platform_admin_billing (id, billing) VALUES ($1, $2::jsonb) ON CONFLICT (id) DO NOTHING",
      ["default", JSON.stringify(defaultState.billing)]
    );

    await pool.query(
      "INSERT INTO ogp_platform_admin_settings (id, settings) VALUES ($1, $2::jsonb) ON CONFLICT (id) DO NOTHING",
      ["default", JSON.stringify({ logs: DEFAULT_LOG_SETTINGS })]
    );

    // Legacy blob table (kept for one-time migration if it exists).
    await pool.query(`
      CREATE TABLE IF NOT EXISTS ogp_platform_admin_state (
        id TEXT PRIMARY KEY,
        state JSONB NOT NULL,
        updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
      );
    `);

    // If normalized tables are empty, seed them from:
    // 1) legacy blob row (if present)
    // 2) local state.json (if present)
    // 3) defaultState
    const { rows: domainCountRows } = await pool.query(
      "SELECT count(*)::int AS c FROM ogp_platform_admin_domains"
    );
    const empty = (domainCountRows[0]?.c ?? 0) === 0;

    if (empty) {
      let seed = structuredClone(defaultState);

      const { rows: legacyRows } = await pool.query(
        "SELECT state FROM ogp_platform_admin_state WHERE id = $1",
        ["default"]
      );
      if (legacyRows.length) {
        seed = legacyRows[0].state;
      } else if (fs.existsSync(statePath)) {
        try {
          seed = await readStateFromFile();
        } catch {
          // ignore
        }
      }

      await writeStateToPostgresTables(seed);
    }
  })();
  return pgInit;
}

export async function recordCustomerAccessTokenAudit({
  customerId,
  licenseId,
  assignmentId,
  jti,
  kid,
  scopes,
  ttlSeconds,
  issuedAt,
  expiresAt,
  ip,
  userAgent,
  meta
}) {
  try {
    if (!isPostgresMode()) {
      await appendLog({ level: "info", msg: `token_audit (file-store): customerId=${customerId} jti=${jti || ""}` });
      return { ok: true, mode: "file" };
    }

    await ensurePostgres();
    const id = `tokaud-${Date.now()}-${Math.random().toString(16).slice(2)}`;
    const issued = issuedAt ? new Date(issuedAt) : new Date();
    const exp = expiresAt ? new Date(expiresAt) : null;

    await pool.query(
      `INSERT INTO ogp_platform_admin_customer_access_token_audit
        (id, customer_id, license_id, assignment_id, jti, kid, scopes, ttl_seconds, issued_at, expires_at, ip, user_agent, meta)
       VALUES ($1,$2,$3,$4,$5,$6,$7::jsonb,$8,$9,$10,$11,$12,$13::jsonb)`,
      [
        id,
        customerId,
        licenseId ?? null,
        assignmentId ?? null,
        jti ?? null,
        kid ?? null,
        JSON.stringify(scopes ?? null),
        Number.isFinite(Number(ttlSeconds)) ? Number(ttlSeconds) : null,
        issued,
        exp,
        ip ?? null,
        userAgent ?? null,
        JSON.stringify(meta ?? null)
      ]
    );

    return { ok: true, mode: "postgres", id };
  } catch (e) {
    // Audit should never block runtime flows.
    return { ok: false, error: e.message };
  }
}

export async function listCustomerAccessTokenAudit({ customerId, limit = 200 } = {}) {
  if (!isPostgresMode()) return [];
  await ensurePostgres();

  const lim = Math.max(1, Math.min(2000, Number(limit || 200)));
  const where = customerId ? "WHERE customer_id = $1" : "";
  const params = customerId ? [String(customerId), lim] : [lim];
  const sql = customerId
    ? `SELECT * FROM ogp_platform_admin_customer_access_token_audit ${where} ORDER BY issued_at DESC LIMIT $2`
    : `SELECT * FROM ogp_platform_admin_customer_access_token_audit ORDER BY issued_at DESC LIMIT $1`;

  const { rows } = await pool.query(sql, params);
  return rows.map((r) => ({
    id: r.id,
    customerId: r.customer_id,
    licenseId: r.license_id,
    assignmentId: r.assignment_id,
    jti: r.jti,
    kid: r.kid,
    scopes: r.scopes ?? null,
    ttlSeconds: r.ttl_seconds ?? null,
    issuedAt: new Date(r.issued_at).toISOString(),
    expiresAt: r.expires_at ? new Date(r.expires_at).toISOString() : null,
    ip: r.ip ?? null,
    userAgent: r.user_agent ?? null,
    meta: r.meta ?? null
  }));
}

async function readStateFromPostgresTables(client) {
  const c = client || pool;

  const [nodes, services, customers, licenses, customerLicenses, domains, proposals, releases, keyring, keys, logs, billing, settings] =
    await Promise.all([
      c.query("SELECT id, name, host, region, status FROM ogp_platform_admin_nodes"),
      c.query("SELECT id, name, type, node_id, status FROM ogp_platform_admin_services"),
      c.query("SELECT id, name, status FROM ogp_platform_admin_customers"),
      c.query(
        "SELECT id, name, status, ledger_mode, db_mode, domain_mode, features, usage, created_at, updated_at FROM ogp_platform_admin_licenses ORDER BY updated_at DESC"
      ),
      c.query(
        "SELECT id, customer_id, license_id, status, valid_from, valid_to, assigned_at, notes FROM ogp_platform_admin_customer_licenses ORDER BY assigned_at DESC"
      ),
      c.query("SELECT id, domain, version, display_name, domain_mode, smart_contracts, manifest FROM ogp_platform_admin_domains"),
      c.query(
        "SELECT id, customer_id, domain, status, created_at, updated_at, manifest, contracts, notes, decision FROM ogp_platform_admin_domain_proposals"
      ),
      c.query(
        "SELECT id, proposal_id, customer_id, domain, ogp_smart_contracts_version, status, created_at, activated_at FROM ogp_platform_admin_domain_releases"
      ),
      c.query("SELECT active_key_id FROM ogp_platform_admin_keyring WHERE id = $1", ["default"]),
      c.query("SELECT id, status, created_at FROM ogp_platform_admin_keys"),
      c.query("SELECT ts, level, msg, source, category, action, actor, target, meta FROM ogp_platform_admin_logs ORDER BY ts DESC LIMIT 5000"),
      c.query("SELECT billing FROM ogp_platform_admin_billing WHERE id = $1", ["default"]),
      c.query("SELECT settings FROM ogp_platform_admin_settings WHERE id = $1", ["default"])
    ]);

  const keyringRow = keyring.rows[0] || { active_key_id: null };
  const settingsRow = settings.rows[0]?.settings && typeof settings.rows[0].settings === "object" ? settings.rows[0].settings : {};
  return {
        settings: {
          logs: normalizeLogSettings(settingsRow.logs)
        },
    nodes: nodes.rows.map((r) => ({
      id: r.id,
      name: r.name,
      host: r.host,
      region: r.region,
      status: r.status
    })),
    services: services.rows.map((r) => ({
      id: r.id,
      name: r.name,
      type: r.type,
      nodeId: r.node_id,
      status: r.status
    })),
    customers: customers.rows.map((r) => ({ id: r.id, name: r.name, status: r.status })),
    licenses: licenses.rows.map((r) => ({
      id: r.id,
      name: r.name,
      status: r.status,
      ledgerMode: r.ledger_mode ?? null,
      dbMode: r.db_mode ?? null,
      domainMode: r.domain_mode ?? null,
      features: r.features ?? null,
      usage: r.usage ?? null,
      createdAt: new Date(r.created_at).toISOString(),
      updatedAt: new Date(r.updated_at).toISOString()
    })),
    customerLicenses: customerLicenses.rows.map((r) => ({
      id: r.id,
      customerId: r.customer_id,
      licenseId: r.license_id,
      status: r.status,
      validFrom: r.valid_from ? new Date(r.valid_from).toISOString() : null,
      validTo: r.valid_to ? new Date(r.valid_to).toISOString() : null,
      assignedAt: new Date(r.assigned_at).toISOString(),
      notes: r.notes ?? null
    })),
    domainProposals: proposals.rows
      .map((r) => ({
        id: r.id,
        customerId: r.customer_id,
        domain: r.domain,
        status: r.status,
        createdAt: new Date(r.created_at).toISOString(),
        updatedAt: new Date(r.updated_at).toISOString(),
        manifest: r.manifest,
        contracts: r.contracts ?? null,
        notes: r.notes ?? null,
        decision: r.decision ?? null
      }))
      .sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1)),
    domainReleases: releases.rows
      .map((r) => ({
        id: r.id,
        proposalId: r.proposal_id,
        customerId: r.customer_id,
        domain: r.domain,
        ogpSmartContractsVersion: r.ogp_smart_contracts_version ?? null,
        status: r.status,
        createdAt: new Date(r.created_at).toISOString(),
        activatedAt: r.activated_at ? new Date(r.activated_at).toISOString() : null
      }))
      .sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1)),
    domains: domains.rows.map((r) => ({
      id: r.id,
      domain: r.domain,
      version: r.version,
      displayName: r.display_name,
      domainMode: r.domain_mode ?? null,
      smartContracts: r.smart_contracts ?? null,
      manifest: r.manifest ?? null
    })),
    keys: {
      activeKeyId: keyringRow.active_key_id,
      keys: keys.rows
        .map((r) => ({ id: r.id, status: r.status, createdAt: new Date(r.created_at).toISOString() }))
        .sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1))
    },
    logs: logs.rows.map((r) => ({
      ts: new Date(r.ts).toISOString(),
      level: r.level,
      msg: r.msg,
      source: r.source || "platform-admin",
      category: r.category || "audit",
      action: r.action ?? null,
      actor: r.actor ?? null,
      target: r.target ?? null,
      meta: r.meta ?? null
    })),
    billing: billing.rows[0]?.billing ?? structuredClone(defaultState.billing)
  };
}

async function writeStateToPostgresTables(nextState, client) {
  const c = client || pool;
  const s = nextState || structuredClone(defaultState);

  // Normalize: best-effort to keep ids consistent.
  const domains = (s.domains || []).map((d) => {
    const version = d.version || "1.0.0";
    const id = d.id || `domain-${d.domain}@${version}`;
    return {
      id,
      domain: d.domain,
      version,
      displayName: d.displayName || d.domain,
      domainMode: d.domainMode ?? null,
      smartContracts: d.smartContracts ?? null,
      manifest: d.manifest ?? null
    };
  });

  await c.query("DELETE FROM ogp_platform_admin_nodes");
  await c.query("DELETE FROM ogp_platform_admin_services");
  await c.query("DELETE FROM ogp_platform_admin_customers");
  await c.query("DELETE FROM ogp_platform_admin_customer_licenses");
  await c.query("DELETE FROM ogp_platform_admin_licenses");
  await c.query("DELETE FROM ogp_platform_admin_domains");
  await c.query("DELETE FROM ogp_platform_admin_domain_proposals");
  await c.query("DELETE FROM ogp_platform_admin_domain_releases");
  await c.query("DELETE FROM ogp_platform_admin_keys");
  await c.query("DELETE FROM ogp_platform_admin_logs");
  await c.query("DELETE FROM ogp_platform_admin_settings");

  for (const n of s.nodes || []) {
    await c.query(
      "INSERT INTO ogp_platform_admin_nodes (id, name, host, region, status) VALUES ($1, $2, $3, $4, $5)",
      [n.id, n.name, n.host, n.region ?? null, n.status]
    );
  }
  for (const svc of s.services || []) {
    await c.query(
      "INSERT INTO ogp_platform_admin_services (id, name, type, node_id, status) VALUES ($1, $2, $3, $4, $5)",
      [svc.id, svc.name, svc.type, svc.nodeId ?? null, svc.status]
    );
  }
  for (const cust of s.customers || []) {
    await c.query(
      "INSERT INTO ogp_platform_admin_customers (id, name, status) VALUES ($1, $2, $3)",
      [cust.id, cust.name, cust.status]
    );
  }

  for (const lic of s.licenses || []) {
    const now = new Date();
    await c.query(
      `INSERT INTO ogp_platform_admin_licenses
        (id, name, status, ledger_mode, db_mode, domain_mode, features, usage, created_at, updated_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7::jsonb,$8::jsonb,$9,$10)`,
      [
        lic.id,
        lic.name,
        lic.status ?? "active",
        lic.ledgerMode ?? null,
        lic.dbMode ?? null,
        lic.domainMode ?? null,
        JSON.stringify(lic.features ?? null),
        JSON.stringify(lic.usage ?? null),
        lic.createdAt ? new Date(lic.createdAt) : now,
        lic.updatedAt ? new Date(lic.updatedAt) : now
      ]
    );
  }

  for (const a of s.customerLicenses || []) {
    await c.query(
      `INSERT INTO ogp_platform_admin_customer_licenses
        (id, customer_id, license_id, status, valid_from, valid_to, assigned_at, notes)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8::jsonb)`,
      [
        a.id,
        a.customerId,
        a.licenseId,
        a.status ?? "active",
        a.validFrom ? new Date(a.validFrom) : null,
        a.validTo ? new Date(a.validTo) : null,
        a.assignedAt ? new Date(a.assignedAt) : new Date(),
        JSON.stringify(a.notes ?? null)
      ]
    );
  }
  for (const d of domains) {
    await c.query(
      "INSERT INTO ogp_platform_admin_domains (id, domain, version, display_name, domain_mode, smart_contracts, manifest) VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7::jsonb)",
      [d.id, d.domain, d.version, d.displayName, d.domainMode, JSON.stringify(d.smartContracts ?? null), JSON.stringify(d.manifest ?? null)]
    );
  }

  for (const p of s.domainProposals || []) {
    await c.query(
      `INSERT INTO ogp_platform_admin_domain_proposals
        (id, customer_id, domain, status, created_at, updated_at, manifest, contracts, notes, decision)
       VALUES ($1,$2,$3,$4,$5,$6,$7::jsonb,$8::jsonb,$9::jsonb,$10::jsonb)`,
      [
        p.id,
        p.customerId,
        p.domain,
        p.status,
        p.createdAt ? new Date(p.createdAt) : new Date(),
        p.updatedAt ? new Date(p.updatedAt) : new Date(),
        JSON.stringify(p.manifest ?? null),
        JSON.stringify(p.contracts ?? null),
        JSON.stringify(p.notes ?? null),
        JSON.stringify(p.decision ?? null)
      ]
    );
  }

  for (const r of s.domainReleases || []) {
    await c.query(
      `INSERT INTO ogp_platform_admin_domain_releases
        (id, proposal_id, customer_id, domain, ogp_smart_contracts_version, status, created_at, activated_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
      [
        r.id,
        r.proposalId,
        r.customerId,
        r.domain,
        r.ogpSmartContractsVersion ?? null,
        r.status,
        r.createdAt ? new Date(r.createdAt) : new Date(),
        r.activatedAt ? new Date(r.activatedAt) : null
      ]
    );
  }

  // Keyring
  const activeKeyId = s.keys?.activeKeyId ?? null;
  await c.query(
    "UPDATE ogp_platform_admin_keyring SET active_key_id = $2 WHERE id = $1",
    ["default", activeKeyId]
  );
  for (const k of s.keys?.keys || []) {
    await c.query(
      "INSERT INTO ogp_platform_admin_keys (id, status, created_at) VALUES ($1, $2, $3)",
      [k.id, k.status, k.createdAt ? new Date(k.createdAt) : new Date()]
    );
  }

  // Logs
  for (const l of s.logs || []) {
    const e = normalizeLogEntry(l);
    await c.query(
      "INSERT INTO ogp_platform_admin_logs (ts, level, msg, source, category, action, actor, target, meta) VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8::jsonb, $9::jsonb)",
      [
        e.ts ? new Date(e.ts) : new Date(),
        e.level || "info",
        e.msg || "",
        e.source || null,
        e.category || null,
        e.action ?? null,
        JSON.stringify(e.actor ?? null),
        JSON.stringify(e.target ?? null),
        JSON.stringify(e.meta ?? null)
      ]
    );
  }

  // Settings
  const settings = {
    logs: getLogSettingsFromState(s)
  };
  await c.query(
    "INSERT INTO ogp_platform_admin_settings (id, settings) VALUES ($1, $2::jsonb)",
    ["default", JSON.stringify(settings)]
  );

  // Billing (keep as JSONB for now)
  await c.query(
    "UPDATE ogp_platform_admin_billing SET billing = $2::jsonb WHERE id = $1",
    ["default", JSON.stringify(s.billing ?? defaultState.billing)]
  );
}

export async function readState() {
  if (storeMode === "postgres") {
    await ensurePostgres();
    return readStateFromPostgresTables();
  }
  return readStateFromFile();
}

export async function writeState(nextState) {
  if (storeMode === "postgres") {
    await ensurePostgres();
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      await client.query(
        "SELECT id FROM ogp_platform_admin_lock WHERE id = $1 FOR UPDATE",
        ["default"]
      );
      await writeStateToPostgresTables(nextState, client);
      await client.query("COMMIT");
    } catch (e) {
      try {
        await client.query("ROLLBACK");
      } catch {
        // ignore
      }
      throw e;
    } finally {
      client.release();
    }
    return;
  }
  await writeStateToFile(nextState);
}

export async function withState(mutator) {
  if (storeMode === "postgres") {
    await ensurePostgres();
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      await client.query(
        "SELECT id FROM ogp_platform_admin_lock WHERE id = $1 FOR UPDATE",
        ["default"]
      );
      const state = await readStateFromPostgresTables(client);
      const next = mutator(structuredClone(state));
      await writeStateToPostgresTables(next, client);
      await client.query("COMMIT");
      return next;
    } catch (e) {
      try {
        await client.query("ROLLBACK");
      } catch {
        // ignore
      }
      throw e;
    } finally {
      client.release();
    }
  }

  const state = await readStateFromFile();
  const next = mutator(structuredClone(state));
  await writeStateToFile(next);
  return next;
}

async function readLogSettingsFromPostgres(client) {
  const c = client || pool;
  const { rows } = await c.query("SELECT settings FROM ogp_platform_admin_settings WHERE id = $1", ["default"]);
  const loaded = rows[0]?.settings && typeof rows[0].settings === "object" ? rows[0].settings : {};
  return normalizeLogSettings(loaded.logs);
}

async function pruneLogs({ client } = {}) {
  if (storeMode !== "postgres") {
    await withState((s) => {
      const settings = getLogSettingsFromState(s);
      const cutoffIso = cutoffIsoForRetentionDays(settings.retentionDays);
      const list = Array.isArray(s.logs) ? s.logs.map(normalizeLogEntry) : [];
      s.logs = list.filter((l) => l.ts >= cutoffIso).slice(0, settings.maxEntries);
      s.settings = s.settings && typeof s.settings === "object" ? s.settings : {};
      s.settings.logs = settings;
      return s;
    });
    return;
  }

  await ensurePostgres();
  const c = client || pool;
  const settings = await readLogSettingsFromPostgres(c);
  const cutoffIso = cutoffIsoForRetentionDays(settings.retentionDays);
  await c.query("DELETE FROM ogp_platform_admin_logs WHERE ts < $1::timestamptz", [cutoffIso]);

  // Cap by maxEntries: delete oldest beyond cap.
  await c.query(
    `DELETE FROM ogp_platform_admin_logs
     WHERE ctid IN (
       SELECT ctid FROM ogp_platform_admin_logs
       ORDER BY ts DESC
       OFFSET $1
     )`,
    [settings.maxEntries]
  );
}

export async function getLogSettings() {
  if (storeMode !== "postgres") {
    const s = await readStateFromFile();
    return getLogSettingsFromState(s);
  }
  await ensurePostgres();
  return readLogSettingsFromPostgres();
}

export async function updateLogSettings(patch) {
  const p = patch && typeof patch === "object" ? patch : {};
  if (storeMode !== "postgres") {
    const next = await withState((s) => {
      s.settings = s.settings && typeof s.settings === "object" ? s.settings : {};
      const cur = getLogSettingsFromState(s);
      const merged = normalizeLogSettings({ ...cur, ...(p || {}) });
      s.settings.logs = merged;
      return s;
    });
    await pruneLogs();
    return getLogSettingsFromState(next);
  }

  await ensurePostgres();
  const cur = await readLogSettingsFromPostgres();
  const merged = normalizeLogSettings({ ...cur, ...(p || {}) });
  await pool.query(
    "INSERT INTO ogp_platform_admin_settings (id, settings) VALUES ($1, $2::jsonb) ON CONFLICT (id) DO UPDATE SET settings = EXCLUDED.settings",
    ["default", JSON.stringify({ logs: merged })]
  );
  await pruneLogs();
  return merged;
}

export async function listLogs({ limit = 200, sources, levels, categories, since } = {}) {
  const lim = Math.max(1, Math.min(5000, Number(limit || 200)));
  const srcList = Array.isArray(sources)
    ? sources.map((x) => String(x)).filter(Boolean)
    : String(sources || "")
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean);
  const lvlList = Array.isArray(levels)
    ? levels.map((x) => String(x)).filter(Boolean)
    : String(levels || "")
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean);
  const catList = Array.isArray(categories)
    ? categories.map((x) => String(x)).filter(Boolean)
    : String(categories || "")
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean);

  const sinceIso = since ? new Date(since).toISOString() : null;

  if (storeMode !== "postgres") {
    const s = await readStateFromFile();
    const list = Array.isArray(s.logs) ? s.logs.map(normalizeLogEntry) : [];
    let out = list;
    if (sinceIso) out = out.filter((l) => l.ts >= sinceIso);
    if (srcList.length) out = out.filter((l) => srcList.includes(String(l.source || "platform-admin")));
    if (lvlList.length) out = out.filter((l) => lvlList.includes(String(l.level || "info")));
    if (catList.length) out = out.filter((l) => catList.includes(String(l.category || "audit")));
    return out.slice(0, lim);
  }

  await ensurePostgres();
  const where = [];
  const params = [];

  if (sinceIso) {
    params.push(sinceIso);
    where.push(`ts >= $${params.length}::timestamptz`);
  }
  if (srcList.length) {
    params.push(srcList);
    where.push(`source = ANY($${params.length}::text[])`);
  }
  if (lvlList.length) {
    params.push(lvlList);
    where.push(`level = ANY($${params.length}::text[])`);
  }
  if (catList.length) {
    params.push(catList);
    where.push(`category = ANY($${params.length}::text[])`);
  }
  params.push(lim);

  const sql = `SELECT ts, level, msg, source, category, action, actor, target, meta
               FROM ogp_platform_admin_logs
               ${where.length ? "WHERE " + where.join(" AND ") : ""}
               ORDER BY ts DESC
               LIMIT $${params.length}`;
  const { rows } = await pool.query(sql, params);
  return rows.map((r) => ({
    ts: new Date(r.ts).toISOString(),
    level: r.level,
    msg: r.msg,
    source: r.source || "platform-admin",
    category: r.category || "audit",
    action: r.action ?? null,
    actor: r.actor ?? null,
    target: r.target ?? null,
    meta: r.meta ?? null
  }));
}

export async function ingestLogs(entries, { max = 1000 } = {}) {
  const list = Array.isArray(entries) ? entries : [];
  const capped = list.slice(0, Math.max(1, Math.min(5000, Number(max || 1000)))).map(normalizeLogEntry);
  if (!capped.length) return { ok: true, inserted: 0 };

  if (storeMode !== "postgres") {
    await withState((s) => {
      s.logs = Array.isArray(s.logs) ? s.logs : [];
      // Prepend newest-first
      for (const e of capped.sort((a, b) => (a.ts < b.ts ? 1 : -1))) {
        s.logs.unshift(e);
      }
      return s;
    });
    await pruneLogs();
    return { ok: true, inserted: capped.length, mode: "file" };
  }

  await ensurePostgres();
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    for (const e of capped) {
      await client.query(
        `INSERT INTO ogp_platform_admin_logs (ts, level, msg, source, category, action, actor, target, meta)
         VALUES ($1,$2,$3,$4,$5,$6,$7::jsonb,$8::jsonb,$9::jsonb)`,
        [
          e.ts ? new Date(e.ts) : new Date(),
          e.level || "info",
          e.msg || "",
          e.source || null,
          e.category || null,
          e.action ?? null,
          JSON.stringify(e.actor ?? null),
          JSON.stringify(e.target ?? null),
          JSON.stringify(e.meta ?? null)
        ]
      );
    }
    await client.query("COMMIT");
  } catch (e) {
    try {
      await client.query("ROLLBACK");
    } catch {
      // ignore
    }
    throw e;
  } finally {
    client.release();
  }
  await pruneLogs();
  return { ok: true, inserted: capped.length, mode: "postgres" };
}

export async function appendLog({ level = "info", msg, source, category, action, actor, target, meta } = {}) {
  const entry = normalizeLogEntry({
    ts: new Date().toISOString(),
    level,
    msg,
    source: source || "platform-admin",
    category: category || "audit",
    action: action ?? null,
    actor: actor ?? null,
    target: target ?? null,
    meta: meta ?? null
  });

  if (storeMode !== "postgres") {
    await withState((s) => {
      s.logs = Array.isArray(s.logs) ? s.logs : [];
      s.logs.unshift(entry);
      return s;
    });
    await pruneLogs();
    return;
  }

  await ensurePostgres();
  await pool.query(
    `INSERT INTO ogp_platform_admin_logs (ts, level, msg, source, category, action, actor, target, meta)
     VALUES ($1,$2,$3,$4,$5,$6,$7::jsonb,$8::jsonb,$9::jsonb)`,
    [
      entry.ts ? new Date(entry.ts) : new Date(),
      entry.level || "info",
      entry.msg || "",
      entry.source || null,
      entry.category || null,
      entry.action ?? null,
      JSON.stringify(entry.actor ?? null),
      JSON.stringify(entry.target ?? null),
      JSON.stringify(entry.meta ?? null)
    ]
  );
  await pruneLogs();
}

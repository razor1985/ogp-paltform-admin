import { badRequest } from "./http.js";

const UPSTREAMS = {
  ledger: {
    env: ["OGP_LEDGER_URL", "LEDGER_URL"],
    label: "Ledger"
  },
  appbridge: {
    env: ["OGP_APPBRIDGE_URL", "APPBRIDGE_URL"],
    label: "AppBridge"
  },
  contracts: {
    env: ["OGP_CONTRACTS_URL", "CONTRACTS_URL"],
    label: "Contracts"
  },
  fabric: {
    env: ["OGP_FABRIC_URL", "FABRIC_URL"],
    label: "Fabric"
  },
  fabricMetrics: {
    env: ["OGP_FABRIC_METRICS_URL", "FABRIC_METRICS_URL"],
    label: "Fabric Metrics"
  },
  watchtower: {
    env: ["OGP_WATCHTOWER_URL", "WATCHTOWER_URL"],
    label: "Watchtower"
  },
  domainRegistry: {
    env: ["OGP_DOMAIN_REGISTRY_URL", "DOMAIN_REGISTRY_URL"],
    label: "Domain Registry"
  },
  tokenAuthority: {
    env: ["OGP_TOKEN_AUTHORITY_URL", "TOKEN_AUTHORITY_URL", "TA_URL"],
    label: "Token Authority"
  }
};

function pickEnv(keys) {
  for (const k of keys) {
    const v = process.env[k];
    if (v && String(v).trim()) return String(v).trim();
  }
  return "";
}

function normalizeBaseUrl(url) {
  return String(url || "").replace(/\/+$/, "");
}

export function listUpstreams() {
  return Object.entries(UPSTREAMS).map(([key, cfg]) => {
    const baseUrl = normalizeBaseUrl(pickEnv(cfg.env));
    return {
      key,
      label: cfg.label,
      baseUrl: baseUrl || null,
      enabled: !!baseUrl
    };
  });
}

export function getUpstreamBaseUrl(serviceKey) {
  const cfg = UPSTREAMS[serviceKey];
  if (!cfg) return null;
  const baseUrl = normalizeBaseUrl(pickEnv(cfg.env));
  return baseUrl || null;
}

async function readBodySafe(res) {
  const text = await res.text();
  try {
    return text ? JSON.parse(text) : null;
  } catch {
    return { raw: text };
  }
}

export async function forwardToUpstream(
  req,
  res,
  { serviceKey, method, path, allowBody = true, forwardAuthorization = true, extraHeaders }
) {
  const baseUrl = getUpstreamBaseUrl(serviceKey);
  if (!baseUrl) {
    return badRequest(res, `Upstream not configured: ${serviceKey}`);
  }

  const url = new URL(baseUrl + path);
  // preserve query string from incoming request
  for (const [k, v] of Object.entries(req.query || {})) {
    if (v == null) continue;
    url.searchParams.set(k, String(v));
  }

  const m = String(method || req.method || "GET").toUpperCase();
  const init = {
    method: m,
    headers: {}
  };

  // Forward Authorization if present (useful for AppBridge)
  if (forwardAuthorization && req.headers.authorization) init.headers.authorization = req.headers.authorization;

  if (extraHeaders && typeof extraHeaders === "object") {
    for (const [k, v] of Object.entries(extraHeaders)) {
      if (v === undefined || v === null) continue;
      init.headers[String(k).toLowerCase()] = String(v);
    }
  }

  if (m !== "GET" && m !== "HEAD" && allowBody) {
    init.headers["content-type"] = "application/json";
    init.body = JSON.stringify(req.body ?? {});
  }

  const upstream = await fetch(url.toString(), init);
  const body = await readBodySafe(upstream);

  if (!upstream.ok) {
    return res.status(upstream.status).json({
      ok: false,
      error: body?.error || body?.message || `Upstream error (${upstream.status})`,
      upstream: { serviceKey, url: url.toString(), body }
    });
  }

  return res.status(200).json({ ok: true, data: body });
}

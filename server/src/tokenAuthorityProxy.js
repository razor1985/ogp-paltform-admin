import { badRequest } from "./http.js";

function getBaseUrl() {
  const raw =
    process.env.OGP_TOKEN_AUTHORITY_URL ||
    process.env.TOKEN_AUTHORITY_URL ||
    process.env.TA_URL ||
    "";
  return String(raw || "").replace(/\/+$/, "");
}

async function readJsonSafe(res) {
  const text = await res.text();
  try {
    return text ? JSON.parse(text) : null;
  } catch {
    return { raw: text };
  }
}

export function tokenAuthorityEnabled() {
  return !!getBaseUrl();
}

export function tokenAuthorityConfig() {
  return { enabled: tokenAuthorityEnabled(), baseUrl: getBaseUrl() || null };
}

export async function callTokenAuthorityJson({ method, path, query, body }) {
  const baseUrl = getBaseUrl();
  if (!baseUrl) throw new Error("Token Authority not configured (set OGP_TOKEN_AUTHORITY_URL)");

  const url = new URL(baseUrl + path);
  if (query) {
    for (const [k, v] of Object.entries(query)) {
      if (v === undefined || v === null || v === "") continue;
      url.searchParams.set(k, String(v));
    }
  }

  const m = String(method || "GET").toUpperCase();
  const init = {
    method: m,
    headers: { "Content-Type": "application/json" }
  };

  if (m !== "GET" && m !== "HEAD") {
    init.body = JSON.stringify(body ?? {});
  }

  const upstream = await fetch(url.toString(), init);
  const json = await readJsonSafe(upstream);
  return { ok: upstream.ok, status: upstream.status, body: json };
}

export async function forwardToTokenAuthority(req, res, { method, path, query }) {
  const baseUrl = getBaseUrl();
  if (!baseUrl) return badRequest(res, "Token Authority not configured (set OGP_TOKEN_AUTHORITY_URL)");

  const url = new URL(baseUrl + path);
  if (query) {
    for (const [k, v] of Object.entries(query)) {
      if (v === undefined || v === null || v === "") continue;
      url.searchParams.set(k, String(v));
    }
  }

  const init = {
    method,
    headers: { "Content-Type": "application/json" }
  };

  if (method !== "GET" && method !== "HEAD") {
    // req.body is already parsed JSON by express
    init.body = JSON.stringify(req.body ?? {});
  }

  const upstream = await fetch(url.toString(), init);
  const body = await readJsonSafe(upstream);

  if (!upstream.ok) {
    res.status(upstream.status).json({
      ok: false,
      error: body?.error || body?.message || `Token Authority error (${upstream.status})`,
      upstream: body
    });
    return;
  }

  res.status(200).json({ ok: true, data: body });
}

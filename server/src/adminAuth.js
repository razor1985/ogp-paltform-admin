import crypto from "node:crypto";

const COOKIE_NAME = "ogp_admin_session";

function isProduction() {
  return String(process.env.NODE_ENV || "").toLowerCase() === "production";
}

function base64urlEncode(buf) {
  return Buffer.from(buf)
    .toString("base64")
    .replace(/=/g, "")
    .replace(/\+/g, "-")
    .replace(/\//g, "_");
}

function base64urlDecode(s) {
  const str = String(s || "").replace(/-/g, "+").replace(/_/g, "/");
  const pad = str.length % 4 ? "=".repeat(4 - (str.length % 4)) : "";
  return Buffer.from(str + pad, "base64");
}

function timingSafeEqualString(a, b) {
  const aa = Buffer.from(String(a || ""));
  const bb = Buffer.from(String(b || ""));
  if (aa.length !== bb.length) return false;
  return crypto.timingSafeEqual(aa, bb);
}

export function getAdminCredentials() {
  const username = String(process.env.OGP_ADMIN_USERNAME || "admin");
  const password = String(process.env.OGP_ADMIN_PASSWORD || "admin123");

  if (isProduction() && username === "admin" && password === "admin123") {
    throw new Error(
      "Unsafe admin credentials for production. Set OGP_ADMIN_USERNAME and OGP_ADMIN_PASSWORD (do not use defaults)."
    );
  }

  return { username, password };
}

export function getAuthSecret() {
  // Must be stable across restarts in production.
  // For dev, a default is fine.
  const secret = String(process.env.OGP_ADMIN_AUTH_SECRET || "ogp-platform-admin-dev-secret");
  if (isProduction() && secret === "ogp-platform-admin-dev-secret") {
    throw new Error(
      "Unsafe admin auth secret for production. Set OGP_ADMIN_AUTH_SECRET (do not use the dev default)."
    );
  }
  return secret;
}

export function parseCookies(req) {
  const header = String(req.headers.cookie || "");
  const out = {};
  if (!header) return out;

  for (const part of header.split(";")) {
    const idx = part.indexOf("=");
    if (idx <= 0) continue;
    const k = part.slice(0, idx).trim();
    const v = part.slice(idx + 1).trim();
    if (!k) continue;
    out[k] = decodeURIComponent(v);
  }
  return out;
}

function sign(data, secret) {
  return base64urlEncode(crypto.createHmac("sha256", secret).update(data).digest());
}

export function createSessionToken({ username, ttlSeconds = 12 * 60 * 60 }) {
  const now = Math.floor(Date.now() / 1000);
  const payload = {
    u: String(username || ""),
    iat: now,
    exp: now + Math.max(60, Number(ttlSeconds) || 3600)
  };

  const payloadB64 = base64urlEncode(JSON.stringify(payload));
  const sig = sign(payloadB64, getAuthSecret());
  return `${payloadB64}.${sig}`;
}

export function verifySessionToken(token) {
  const raw = String(token || "");
  const parts = raw.split(".");
  if (parts.length !== 2) return { ok: false, error: "invalid_token" };

  const [payloadB64, sig] = parts;
  const expected = sign(payloadB64, getAuthSecret());
  if (!timingSafeEqualString(sig, expected)) return { ok: false, error: "bad_signature" };

  let payload;
  try {
    payload = JSON.parse(base64urlDecode(payloadB64).toString("utf-8"));
  } catch {
    return { ok: false, error: "bad_payload" };
  }

  const now = Math.floor(Date.now() / 1000);
  if (!payload?.exp || now > Number(payload.exp)) return { ok: false, error: "expired" };

  return { ok: true, username: payload.u || "admin", payload };
}

export function setSessionCookie(res, token) {
  const isProd = String(process.env.NODE_ENV || "").toLowerCase() === "production";
  const cookie = [
    `${COOKIE_NAME}=${encodeURIComponent(token)}`,
    "Path=/",
    "HttpOnly",
    "SameSite=Lax",
    // Only mark Secure when behind HTTPS.
    ...(isProd ? ["Secure"] : [])
  ].join("; ");
  res.setHeader("Set-Cookie", cookie);
}

export function clearSessionCookie(res) {
  const isProd = String(process.env.NODE_ENV || "").toLowerCase() === "production";
  const cookie = [
    `${COOKIE_NAME}=`,
    "Path=/",
    "HttpOnly",
    "SameSite=Lax",
    "Max-Age=0",
    ...(isProd ? ["Secure"] : [])
  ].join("; ");
  res.setHeader("Set-Cookie", cookie);
}

export function requireAdminAuth(req) {
  const cookies = parseCookies(req);
  const token = cookies[COOKIE_NAME];
  if (!token) return { ok: false, error: "missing" };
  return verifySessionToken(token);
}

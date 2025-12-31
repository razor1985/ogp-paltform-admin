import React from "react";

async function fetchJson(url, options) {
  const res = await fetch(url, options);
  const text = await res.text();
  let json;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = { raw: text };
  }
  if (!res.ok) {
    const msg = json?.error || json?.message || `Request failed (${res.status})`;
    const err = new Error(msg);
    err.status = res.status;
    err.payload = json;
    throw err;
  }
  return json;
}

const PRESETS = [
  { label: "Ledger: health", service: "ledger", method: "GET", path: "/health" },
  { label: "Ledger: status", service: "ledger", method: "GET", path: "/api/v1/status" },
  { label: "Ledger: latest block", service: "ledger", method: "GET", path: "/api/v1/blocks/latest" },

  { label: "AppBridge: health", service: "appbridge", method: "GET", path: "/health" },
  { label: "AppBridge: orgs list", service: "appbridge", method: "GET", path: "/api/orgs/list" },
  { label: "AppBridge: plans", service: "appbridge", method: "GET", path: "/api/plans/all" },

  { label: "Contracts: health", service: "contracts", method: "GET", path: "/health" },
  { label: "Fabric metrics: health", service: "fabricMetrics", method: "GET", path: "/health" },
  { label: "Fabric metrics: metrics", service: "fabricMetrics", method: "GET", path: "/metrics" },

  { label: "Watchtower: metrics", service: "watchtower", method: "GET", path: "/metrics" },

  { label: "Domain Registry: list domains", service: "domainRegistry", method: "GET", path: "/domains" },
  { label: "Token Authority: health", service: "tokenAuthority", method: "GET", path: "/health" }
];

export default function ApiConsolePage() {
  const [upstreams, setUpstreams] = React.useState([]);
  const [preset, setPreset] = React.useState("");

  const [service, setService] = React.useState("ledger");
  const [method, setMethod] = React.useState("GET");
  const [path, setPath] = React.useState("/health");
  const [authHeader, setAuthHeader] = React.useState("");
  const [bodyText, setBodyText] = React.useState("{}");

  const [loading, setLoading] = React.useState(false);
  const [error, setError] = React.useState(null);
  const [result, setResult] = React.useState(null);

  async function loadUpstreams() {
    const resp = await fetchJson("/api/upstreams");
    const list = resp?.data || [];
    setUpstreams(list);
    // pick a sensible default service
    if (list.length && !list.some((u) => u.key === service)) {
      setService(list[0].key);
    }
  }

  React.useEffect(() => {
    loadUpstreams().catch((e) => setError(e.message || String(e)));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function applyPreset(p) {
    setService(p.service);
    setMethod(p.method);
    setPath(p.path);
    if (p.method === "GET") setBodyText("{}");
  }

  async function run() {
    setError(null);
    setLoading(true);
    setResult(null);
    try {
      const m = method.toUpperCase();
      const headers = {};
      if (authHeader && authHeader.trim()) {
        headers.authorization = authHeader.trim();
      }

      const opts = { method: m, headers };
      if (m !== "GET" && m !== "HEAD") {
        let parsed = {};
        const raw = String(bodyText || "").trim();
        if (raw) parsed = JSON.parse(raw);
        opts.headers["content-type"] = "application/json";
        opts.body = JSON.stringify(parsed);
      }

      const resp = await fetchJson(`/api/proxy/${encodeURIComponent(service)}${path}`, opts);
      setResult(resp);
    } catch (e) {
      setError(e.message || String(e));
      setResult(e.payload || null);
    } finally {
      setLoading(false);
    }
  }

  const enabled = upstreams.find((u) => u.key === service)?.enabled;

  return (
    <div>
      <h2 style={{ marginTop: 0 }}>API Console</h2>
      <p style={{ marginTop: 0, color: "#333" }}>
        Calls are proxied through this admin server. Configure upstream base URLs via env vars.
      </p>

      {error ? (
        <div style={{ background: "#fee", border: "1px solid #f99", padding: 10, borderRadius: 8, marginBottom: 12 }}>
          <b>Error:</b> {error}
        </div>
      ) : null}

      <div style={{ border: "1px solid #ddd", borderRadius: 10, padding: 12, marginBottom: 12 }}>
        <div style={{ display: "flex", gap: 10, flexWrap: "wrap", alignItems: "center" }}>
          <label>
            Preset:{" "}
            <select
              value={preset}
              onChange={(e) => {
                const v = e.target.value;
                setPreset(v);
                const p = PRESETS.find((x) => x.label === v);
                if (p) applyPreset(p);
              }}
            >
              <option value="">(none)</option>
              {PRESETS.map((p) => (
                <option key={p.label} value={p.label}>
                  {p.label}
                </option>
              ))}
            </select>
          </label>

          <button onClick={() => loadUpstreams().catch((e) => setError(e.message || String(e)))}>
            Refresh services
          </button>
        </div>

        <div style={{ display: "grid", gridTemplateColumns: "1fr", gap: 10, marginTop: 12 }}>
          <div style={{ display: "flex", gap: 10, flexWrap: "wrap", alignItems: "center" }}>
            <label>
              Service:{" "}
              <select value={service} onChange={(e) => setService(e.target.value)}>
                {upstreams.length ? (
                  upstreams.map((u) => (
                    <option key={u.key} value={u.key}>
                      {u.label} ({u.key}){u.enabled ? "" : " — not configured"}
                    </option>
                  ))
                ) : (
                  <>
                    <option value="ledger">Ledger</option>
                    <option value="appbridge">AppBridge</option>
                    <option value="contracts">Contracts</option>
                    <option value="fabric">Fabric</option>
                    <option value="fabricMetrics">Fabric Metrics</option>
                    <option value="watchtower">Watchtower</option>
                    <option value="domainRegistry">Domain Registry</option>
                    <option value="tokenAuthority">Token Authority</option>
                  </>
                )}
              </select>
            </label>

            <label>
              Method:{" "}
              <select value={method} onChange={(e) => setMethod(e.target.value)}>
                <option value="GET">GET</option>
                <option value="POST">POST</option>
                <option value="PUT">PUT</option>
                <option value="PATCH">PATCH</option>
                <option value="DELETE">DELETE</option>
              </select>
            </label>

            <label style={{ flex: 1, minWidth: 320 }}>
              Path:{" "}
              <input
                value={path}
                onChange={(e) => setPath(e.target.value)}
                style={{ width: "100%" }}
                placeholder="/health or /api/v1/status"
              />
            </label>
          </div>

          <label>
            Authorization header (optional):
            <input
              value={authHeader}
              onChange={(e) => setAuthHeader(e.target.value)}
              style={{ width: "100%" }}
              placeholder="Bearer <token>"
            />
          </label>

          {method !== "GET" && method !== "HEAD" ? (
            <label>
              JSON body:
              <textarea value={bodyText} onChange={(e) => setBodyText(e.target.value)} rows={8} style={{ width: "100%" }} />
            </label>
          ) : null}

          <div style={{ display: "flex", gap: 10, alignItems: "center" }}>
            <button disabled={loading || !enabled} onClick={() => run()}>
              {loading ? "Calling..." : "Call"}
            </button>
            {!enabled ? <span style={{ color: "#a00" }}>Selected service not configured</span> : null}
          </div>
        </div>
      </div>

      <div style={{ border: "1px solid #ddd", borderRadius: 10, padding: 12 }}>
        <h3 style={{ marginTop: 0 }}>Response</h3>
        <pre
          style={{
            margin: 0,
            padding: 10,
            background: "#f7f7f7",
            borderRadius: 8,
            overflow: "auto",
            maxHeight: 420,
            whiteSpace: "pre-wrap"
          }}
        >
          {result == null ? "" : JSON.stringify(result, null, 2)}
        </pre>
      </div>
    </div>
  );
}

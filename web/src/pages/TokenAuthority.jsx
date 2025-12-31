import React from "react";
import { api } from "../api.js";

function Card({ title, children }) {
  return (
    <div style={{ border: "1px solid #ddd", borderRadius: 10, padding: 12, marginBottom: 12 }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
        <h3 style={{ margin: 0 }}>{title}</h3>
      </div>
      <div style={{ marginTop: 10 }}>{children}</div>
    </div>
  );
}

function JsonBox({ value }) {
  return (
    <pre
      style={{
        margin: 0,
        padding: 10,
        background: "#f7f7f7",
        borderRadius: 8,
        overflow: "auto",
        maxHeight: 320,
        whiteSpace: "pre-wrap"
      }}
    >
      {value == null ? "" : JSON.stringify(value, null, 2)}
    </pre>
  );
}

function parseJsonOrThrow(raw) {
  if (!raw || !String(raw).trim()) return null;
  return JSON.parse(String(raw));
}

export default function TokenAuthorityPage() {
  const [config, setConfig] = React.useState(null);
  const [error, setError] = React.useState(null);
  const [result, setResult] = React.useState(null);

  const [serviceName, setServiceName] = React.useState("ogp-domain-registry");

  const [domainAction, setDomainAction] = React.useState("UPDATED");
  const [domainManifestJson, setDomainManifestJson] = React.useState(
    JSON.stringify({ domain: "banking", version: "1.0.0" }, null, 2)
  );

  const [issueDomain, setIssueDomain] = React.useState("banking");
  const [issueScopes, setIssueScopes] = React.useState("banking.read,banking.write");

  const [tokenValue, setTokenValue] = React.useState("");
  const [canonicalScope, setCanonicalScope] = React.useState("banking.read");

  const [verifyKeyId, setVerifyKeyId] = React.useState("");
  const [verifySignature, setVerifySignature] = React.useState("");
  const [verifyPayloadJson, setVerifyPayloadJson] = React.useState(
    JSON.stringify({ payload: { hello: "world" }, timestamp: Date.now(), nonce: "n" }, null, 2)
  );

  async function run(fn) {
    setError(null);
    try {
      const data = await fn();
      setResult(data);
    } catch (e) {
      setError(e.message || String(e));
    }
  }

  React.useEffect(() => {
    run(async () => {
      const cfg = await api.taConfig();
      setConfig(cfg);
      return cfg;
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const enabled = !!config?.enabled;

  return (
    <div>
      <h2 style={{ marginTop: 0 }}>Token Authority</h2>
      <p style={{ marginTop: 0, color: "#333" }}>
        Admin actions are proxied via this server. Configure with <b>OGP_TOKEN_AUTHORITY_URL</b>.
      </p>

      {error ? (
        <div style={{ background: "#fee", border: "1px solid #f99", padding: 10, borderRadius: 8, marginBottom: 12 }}>
          <b>Error:</b> {error}
        </div>
      ) : null}

      <Card title="Config">
        <JsonBox value={config} />
      </Card>

      <Card title="Health">
        <button disabled={!enabled} onClick={() => run(() => api.taHealth())}>Refresh</button>
      </Card>

      <Card title="Service Keys">
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center", marginBottom: 10 }}>
          <label>
            Service Name:{" "}
            <input value={serviceName} onChange={(e) => setServiceName(e.target.value)} style={{ width: 260 }} />
          </label>
          <button disabled={!enabled} onClick={() => run(() => api.taGetActiveServiceKey(serviceName))}>Get Active Key</button>
          <button disabled={!enabled} onClick={() => run(() => api.taListServiceKeys(serviceName))}>List Keys</button>
        </div>
      </Card>

      <Card title="Mint Service Token">
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
          <label>
            serviceName:{" "}
            <input value={serviceName} onChange={(e) => setServiceName(e.target.value)} style={{ width: 260 }} />
          </label>
          <button
            disabled={!enabled}
            onClick={() => run(() => api.taMintServiceToken({ serviceName }))}
          >
            Mint
          </button>
        </div>
      </Card>

      <Card title="Verify Service Key">
        <div style={{ display: "grid", gap: 8 }}>
          <label>
            keyId:{" "}
            <input value={verifyKeyId} onChange={(e) => setVerifyKeyId(e.target.value)} style={{ width: 420 }} />
          </label>
          <label>
            signature:{" "}
            <input value={verifySignature} onChange={(e) => setVerifySignature(e.target.value)} style={{ width: 420 }} />
          </label>
          <label>
            payload (JSON):
            <textarea value={verifyPayloadJson} onChange={(e) => setVerifyPayloadJson(e.target.value)} rows={6} style={{ width: "100%" }} />
          </label>
          <button
            disabled={!enabled}
            onClick={() =>
              run(() =>
                api.taVerifyServiceKey({
                  keyId: verifyKeyId,
                  signature: verifySignature,
                  payload: parseJsonOrThrow(verifyPayloadJson)
                })
              )
            }
          >
            Verify
          </button>
        </div>
      </Card>

      <Card title="Domain Broadcast (signed)">
        <div style={{ display: "grid", gap: 8 }}>
          <label>
            action:{" "}
            <select value={domainAction} onChange={(e) => setDomainAction(e.target.value)}>
              <option value="ADDED">ADDED</option>
              <option value="UPDATED">UPDATED</option>
              <option value="REMOVED">REMOVED</option>
            </select>
          </label>
          <label>
            manifest (JSON):
            <textarea value={domainManifestJson} onChange={(e) => setDomainManifestJson(e.target.value)} rows={7} style={{ width: "100%" }} />
          </label>
          <button
            disabled={!enabled}
            onClick={() => run(() => api.taBroadcastDomain({ action: domainAction, manifest: parseJsonOrThrow(domainManifestJson) }))}
          >
            Broadcast
          </button>
        </div>
      </Card>

      <Card title="Domain/Account Tokens">
        <div style={{ display: "grid", gap: 10 }}>
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
            <label>
              domain:{" "}
              <input value={issueDomain} onChange={(e) => setIssueDomain(e.target.value)} style={{ width: 260 }} />
            </label>
            <label>
              scopes (comma-separated):{" "}
              <input value={issueScopes} onChange={(e) => setIssueScopes(e.target.value)} style={{ width: 420 }} />
            </label>
            <button
              disabled={!enabled}
              onClick={() =>
                run(() =>
                  api.taIssueToken({
                    domain: issueDomain,
                    scopes: issueScopes
                      .split(",")
                      .map((s) => s.trim())
                      .filter(Boolean)
                  })
                )
              }
            >
              Issue
            </button>
          </div>

          <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
            <label>
              token:{" "}
              <input value={tokenValue} onChange={(e) => setTokenValue(e.target.value)} style={{ width: 820, maxWidth: "100%" }} />
            </label>
          </div>

          <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
            <button disabled={!enabled} onClick={() => run(() => api.taVerifyToken({ token: tokenValue }))}>Verify</button>
            <button disabled={!enabled} onClick={() => run(() => api.taRevokeToken({ token: tokenValue }))}>Revoke</button>
            <button disabled={!enabled} onClick={() => run(() => api.taTokenMetadata(tokenValue))}>Metadata</button>
          </div>

          <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
            <label>
              canonicalScope:{" "}
              <input value={canonicalScope} onChange={(e) => setCanonicalScope(e.target.value)} style={{ width: 420 }} />
            </label>
            <button
              disabled={!enabled}
              onClick={() => run(() => api.taIntrospectScope({ token: tokenValue, canonicalScope }))}
            >
              Introspect Scope
            </button>
          </div>
        </div>
      </Card>

      <Card title="Last Result">
        <JsonBox value={result} />
      </Card>
    </div>
  );
}

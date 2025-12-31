import React, { useEffect, useState } from "react";
import { api } from "../api.js";

export default function KeysDomainsPage() {
  const [keys, setKeys] = useState(null);
  const [domains, setDomains] = useState([]);
  const [err, setErr] = useState("");

  const [domainForm, setDomainForm] = useState({ domain: "", version: "1.0.0", displayName: "" });

  async function refresh() {
    try {
      setErr("");
      const [k, d] = await Promise.all([api.getKeys(), api.listDomains()]);
      setKeys(k);
      setDomains(d);
    } catch (e) {
      setErr(e.message);
    }
  }

  useEffect(() => {
    refresh();
  }, []);

  async function rotate() {
    await api.rotateKeys();
    await refresh();
  }

  async function addDomain() {
    try {
      setErr("");
      await api.addDomain({
        domain: domainForm.domain,
        version: domainForm.version,
        displayName: domainForm.displayName || undefined
      });
      setDomainForm({ domain: "", version: "1.0.0", displayName: "" });
      await refresh();
    } catch (e) {
      setErr(e.message);
    }
  }

  return (
    <div>
      <h2>Keys</h2>
      {err ? <div style={{ color: "crimson" }}>{err}</div> : null}
      <div style={{ marginBottom: 12 }}>
        <button onClick={rotate}>Rotate Active Key</button>
      </div>
      {keys ? (
        <div style={{ border: "1px solid #eee", padding: 12, borderRadius: 8 }}>
          <div><b>Active Key:</b> {keys.activeKeyId || "-"}</div>
          <div style={{ marginTop: 8 }}><b>Key History</b></div>
          <ul>
            {(keys.keys || []).map((k) => (
              <li key={k.id}>{k.id} — {k.status} — {k.createdAt}</li>
            ))}
          </ul>
        </div>
      ) : null}

      <h2 style={{ marginTop: 24 }}>Domains</h2>
      <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginBottom: 12 }}>
        <input placeholder="domain (e.g. space)" value={domainForm.domain} onChange={(e) => setDomainForm({ ...domainForm, domain: e.target.value })} />
        <input placeholder="version" value={domainForm.version} onChange={(e) => setDomainForm({ ...domainForm, version: e.target.value })} />
        <input placeholder="display name (optional)" value={domainForm.displayName} onChange={(e) => setDomainForm({ ...domainForm, displayName: e.target.value })} />
        <button onClick={addDomain}>Create Domain</button>
      </div>

      <div style={{ marginBottom: 8 }}>
        <b>Existing domains</b> ({domains.length})
      </div>

      {domains.length === 0 ? <div>No domains created yet.</div> : null}

      <table width="100%" cellPadding="6" style={{ borderCollapse: "collapse" }}>
        <thead><tr><th align="left">ID</th><th align="left">Domain</th><th align="left">Display</th><th align="left">Version</th><th /></tr></thead>
        <tbody>
          {domains.map((d) => (
            <tr key={d.id} style={{ borderTop: "1px solid #eee" }}>
              <td>{d.id}</td><td>{d.domain}</td><td>{d.displayName}</td><td>{d.version}</td>
              <td align="right"><button onClick={() => api.deleteDomain(d.id).then(refresh)}>Delete</button></td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

import React, { useEffect, useState } from "react";
import { api } from "../api.js";

export default function KeysDomainsPage() {
  const [keys, setKeys] = useState(null);
  const [domains, setDomains] = useState([]);
  const [err, setErr] = useState("");

  const [domainForm, setDomainForm] = useState({
    domain: "",
    version: "1.0.0",
    displayName: "",
    domainMode: "shared",
    smartContracts: [],
    nextContractId: "",
    nextContractVersion: "1.0.0",
    nextContractDisplayName: ""
  });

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

  useEffect(() => { refresh(); }, []);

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
        displayName: domainForm.displayName || undefined,
        domainMode: domainForm.domainMode || undefined,
        smartContracts:
          domainForm.domainMode === "custom" || domainForm.domainMode === "private"
            ? domainForm.smartContracts
            : []
      });
      setDomainForm({
        domain: "",
        version: "1.0.0",
        displayName: "",
        domainMode: "shared",
        smartContracts: [],
        nextContractId: "",
        nextContractVersion: "1.0.0",
        nextContractDisplayName: ""
      });
      await refresh();
    } catch (e) {
      setErr(e.message);
    }
  }

  function addSmartContract() {
    const contractId = String(domainForm.nextContractId || "").trim();
    const version = String(domainForm.nextContractVersion || "").trim();
    const displayName = String(domainForm.nextContractDisplayName || "").trim();
    if (!contractId) {
      setErr("contractId is required");
      return;
    }
    if (!version) {
      setErr("contract version is required");
      return;
    }
    setErr("");
    setDomainForm((f) => {
      const exists = (f.smartContracts || []).some((c) => c.contractId === contractId);
      const next = exists
        ? (f.smartContracts || []).map((c) => (c.contractId === contractId ? { ...c, version, metadata: displayName ? { displayName } : (c.metadata || undefined) } : c))
        : [
            ...(f.smartContracts || []),
            { contractId, version, metadata: displayName ? { displayName } : undefined }
          ];
      return {
        ...f,
        smartContracts: next,
        nextContractId: "",
        nextContractVersion: "1.0.0",
        nextContractDisplayName: ""
      };
    });
  }

  function removeSmartContract(contractId) {
    setDomainForm((f) => ({
      ...f,
      smartContracts: (f.smartContracts || []).filter((c) => c.contractId !== contractId)
    }));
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
      <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginBottom: 12, alignItems: "center" }}>
        <input placeholder="domain (e.g. space)" value={domainForm.domain} onChange={(e) => setDomainForm({ ...domainForm, domain: e.target.value })} />
        <input placeholder="version" value={domainForm.version} onChange={(e) => setDomainForm({ ...domainForm, version: e.target.value })} />
        <input placeholder="display name (optional)" value={domainForm.displayName} onChange={(e) => setDomainForm({ ...domainForm, displayName: e.target.value })} />
        <select value={domainForm.domainMode} onChange={(e) => setDomainForm({ ...domainForm, domainMode: e.target.value })}>
          <option value="shared">shared</option>
          <option value="custom">custom</option>
          <option value="private">private</option>
        </select>
        <button onClick={addDomain}>Create Domain</button>
      </div>

      {domainForm.domainMode === "custom" || domainForm.domainMode === "private" ? (
        <div style={{ border: "1px solid #eee", padding: 12, borderRadius: 8, marginBottom: 12 }}>
          <div style={{ fontWeight: 600, marginBottom: 8 }}>
            Smart contracts ({domainForm.smartContracts.length})
          </div>
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center", marginBottom: 10 }}>
            <input
              placeholder="contractId (e.g. banking.<uuid>.kyc)"
              value={domainForm.nextContractId}
              onChange={(e) => setDomainForm({ ...domainForm, nextContractId: e.target.value })}
              style={{ minWidth: 380 }}
            />
            <input
              placeholder="version"
              value={domainForm.nextContractVersion}
              onChange={(e) => setDomainForm({ ...domainForm, nextContractVersion: e.target.value })}
              style={{ width: 120 }}
            />
            <input
              placeholder="display name (optional)"
              value={domainForm.nextContractDisplayName}
              onChange={(e) => setDomainForm({ ...domainForm, nextContractDisplayName: e.target.value })}
              style={{ minWidth: 220 }}
            />
            <button onClick={addSmartContract} disabled={!domainForm.nextContractId.trim()}>
              Add
            </button>
          </div>
          {domainForm.smartContracts.length ? (
            <table width="100%" cellPadding="6" style={{ borderCollapse: "collapse" }}>
              <thead>
                <tr>
                  <th align="left">Contract ID</th>
                  <th align="left">Version</th>
                  <th align="left">Display</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {domainForm.smartContracts.map((c) => (
                  <tr key={c.contractId} style={{ borderTop: "1px solid #eee" }}>
                    <td>{c.contractId}</td>
                    <td>{c.version}</td>
                    <td>{c?.metadata?.displayName || "-"}</td>
                    <td align="right">
                      <button onClick={() => removeSmartContract(c.contractId)}>Remove</button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : (
            <div style={{ color: "#555" }}>Add one or more contract IDs. The manifest will be auto-generated.</div>
          )}
        </div>
      ) : null}

      <div style={{ marginBottom: 8 }}>
        <b>Existing domains</b> ({domains.length})
      </div>

      {domains.length === 0 ? <div>No domains created yet.</div> : null}

      <table width="100%" cellPadding="6" style={{ borderCollapse: "collapse" }}>
        <thead><tr><th align="left">ID</th><th align="left">Domain</th><th align="left">Display</th><th align="left">Version</th><th align="left">Mode</th><th align="left">Contracts</th><th /></tr></thead>
        <tbody>
          {domains.map((d) => (
            <tr key={d.id} style={{ borderTop: "1px solid #eee" }}>
              <td>{d.id}</td><td>{d.domain}</td><td>{d.displayName}</td><td>{d.version}</td>
              <td>{d.domainMode || "shared"}</td>
              <td>{Array.isArray(d.smartContracts) ? d.smartContracts.length : (Array.isArray(d.manifest?.contracts) ? d.manifest.contracts.length : 0)}</td>
              <td align="right"><button onClick={() => api.deleteDomain(d.id).then(refresh)}>Delete</button></td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

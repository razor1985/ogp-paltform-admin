import React, { useEffect, useMemo, useState } from "react";
import { api } from "../api.js";

function safeJsonParse(text) {
  if (!text.trim()) return { ok: true, value: null };
  try {
    return { ok: true, value: JSON.parse(text) };
  } catch (e) {
    return { ok: false, error: e.message };
  }
}

export default function ApprovalsPage() {
  const [err, setErr] = useState("");
  const [proposals, setProposals] = useState([]);
  const [releases, setReleases] = useState([]);

  const [approvalSmartContractsVersion, setApprovalSmartContractsVersion] = useState("");

  const [form, setForm] = useState({
    customerId: "",
    domain: "",
    manifestText: "{\n  \"domain\": \"example\",\n  \"version\": \"1.0.0\",\n  \"contracts\": []\n}\n",
    contractsText: "[]",
    notes: ""
  });

  const manifestParsed = useMemo(() => safeJsonParse(form.manifestText), [form.manifestText]);
  const contractsParsed = useMemo(() => safeJsonParse(form.contractsText), [form.contractsText]);

  async function refresh() {
    try {
      setErr("");
      const [p, r] = await Promise.all([api.listDomainProposals(), api.listDomainReleases()]);
      setProposals(p);
      setReleases(r);
    } catch (e) {
      setErr(e.message);
    }
  }

  useEffect(() => {
    refresh();
  }, []);

  async function submit() {
    if (!manifestParsed.ok) return setErr(`manifest JSON invalid: ${manifestParsed.error}`);
    if (!contractsParsed.ok) return setErr(`contracts JSON invalid: ${contractsParsed.error}`);
    await api.submitDomainProposal({
      customerId: form.customerId,
      domain: form.domain,
      manifest: manifestParsed.value,
      contracts: contractsParsed.value,
      notes: form.notes || null
    });
    setForm({ ...form, customerId: "", domain: "", notes: "" });
    await refresh();
  }

  async function approve(proposalId) {
    await api.approveDomainProposal(proposalId, {
      approvedBy: "admin",
      activation: "inactive",
      ogpSmartContractsVersion: approvalSmartContractsVersion
    });
    await refresh();
  }

  async function reject(proposalId) {
    const reason = window.prompt("Reject reason? (optional)") || "";
    await api.rejectDomainProposal(proposalId, { rejectedBy: "admin", reason: reason || null });
    await refresh();
  }

  async function activateRelease(releaseId) {
    await api.activateDomainRelease(releaseId);
    await refresh();
  }

  return (
    <div>
      <h2>Approvals (Model A)</h2>
      {err ? <div style={{ color: "crimson", marginBottom: 12 }}>{err}</div> : null}

      <div style={{ border: "1px solid #eee", borderRadius: 8, padding: 12, marginBottom: 18 }}>
        <div style={{ fontWeight: 600, marginBottom: 8 }}>Submit Domain Proposal</div>
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginBottom: 8 }}>
          <input
            placeholder="customerId"
            value={form.customerId}
            onChange={(e) => setForm({ ...form, customerId: e.target.value })}
          />
          <input
            placeholder="domain (e.g. customerX.space)"
            value={form.domain}
            onChange={(e) => setForm({ ...form, domain: e.target.value })}
          />
          <input
            placeholder="notes (optional)"
            value={form.notes}
            onChange={(e) => setForm({ ...form, notes: e.target.value })}
            style={{ flex: "1 1 280px" }}
          />
        </div>

        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(360px, 1fr))", gap: 12 }}>
          <div>
            <div style={{ fontSize: 12, marginBottom: 6 }}>manifest.json</div>
            <textarea
              value={form.manifestText}
              onChange={(e) => setForm({ ...form, manifestText: e.target.value })}
              rows={10}
              style={{ width: "100%", fontFamily: "ui-monospace, SFMono-Regular, Menlo, monospace", fontSize: 12 }}
            />
            {!manifestParsed.ok ? <div style={{ color: "crimson" }}>{manifestParsed.error}</div> : null}
          </div>
          <div>
            <div style={{ fontSize: 12, marginBottom: 6 }}>contracts (JSON)</div>
            <textarea
              value={form.contractsText}
              onChange={(e) => setForm({ ...form, contractsText: e.target.value })}
              rows={10}
              style={{ width: "100%", fontFamily: "ui-monospace, SFMono-Regular, Menlo, monospace", fontSize: 12 }}
            />
            {!contractsParsed.ok ? <div style={{ color: "crimson" }}>{contractsParsed.error}</div> : null}
          </div>
        </div>

        <div style={{ marginTop: 10 }}>
          <button onClick={submit} disabled={!form.customerId || !form.domain || !manifestParsed.ok || !contractsParsed.ok}>
            Submit Proposal
          </button>
          <button onClick={refresh} style={{ marginLeft: 8 }}>Refresh</button>
        </div>
      </div>

      <h3 style={{ marginTop: 0 }}>Proposals</h3>

      <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center", marginBottom: 10 }}>
        <div style={{ fontSize: 12, color: "#444" }}>Approval ties to:</div>
        <input
          placeholder="ogp-smartContracts version (e.g. 1.2.3)"
          value={approvalSmartContractsVersion}
          onChange={(e) => setApprovalSmartContractsVersion(e.target.value)}
        />
        <div style={{ fontSize: 12, color: "#666" }}>
          Required to approve (ensures all regions deploy the same contract bundle).
        </div>
      </div>

      <table width="100%" cellPadding="6" style={{ borderCollapse: "collapse" }}>
        <thead>
          <tr>
            <th align="left">ID</th>
            <th align="left">Customer</th>
            <th align="left">Domain</th>
            <th align="left">Status</th>
            <th align="left">Updated</th>
            <th align="right">Actions</th>
          </tr>
        </thead>
        <tbody>
          {proposals.map((p) => (
            <tr key={p.id} style={{ borderTop: "1px solid #eee" }}>
              <td>{p.id}</td>
              <td>{p.customerId}</td>
              <td>{p.domain}</td>
              <td>{p.status}</td>
              <td>{p.updatedAt || p.createdAt}</td>
              <td align="right" style={{ display: "flex", gap: 8, justifyContent: "flex-end" }}>
                <button
                  onClick={() => approve(p.id)}
                  disabled={p.status !== "submitted" || !approvalSmartContractsVersion}
                >
                  Approve
                </button>
                <button onClick={() => reject(p.id)} disabled={p.status !== "submitted"}>Reject</button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>

      <h3 style={{ marginTop: 18 }}>Releases</h3>
      <table width="100%" cellPadding="6" style={{ borderCollapse: "collapse" }}>
        <thead>
          <tr>
            <th align="left">ID</th>
            <th align="left">Proposal</th>
            <th align="left">Customer</th>
            <th align="left">Domain</th>
            <th align="left">ogp-smartContracts</th>
            <th align="left">Status</th>
            <th align="left">Created</th>
            <th align="right">Actions</th>
          </tr>
        </thead>
        <tbody>
          {releases.map((r) => (
            <tr key={r.id} style={{ borderTop: "1px solid #eee" }}>
              <td>{r.id}</td>
              <td>{r.proposalId}</td>
              <td>{r.customerId}</td>
              <td>{r.domain}</td>
              <td>{r.ogpSmartContractsVersion || "-"}</td>
              <td>{r.status}</td>
              <td>{r.createdAt}</td>
              <td align="right">
                <button onClick={() => activateRelease(r.id)} disabled={r.status === "active"}>
                  Activate
                </button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>

      <div style={{ marginTop: 10, fontSize: 12, color: "#444" }}>
        Note: Approval here records governance state. The actual code change still maps to publishing a new
        version of ogp-smartContracts + updating manifests, then activating across regions.
      </div>
    </div>
  );
}

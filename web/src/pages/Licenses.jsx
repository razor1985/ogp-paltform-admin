import React, { useEffect, useMemo, useState } from "react";
import { api } from "../api.js";

function safeParseJson(s) {
  if (!s || !String(s).trim()) return null;
  return JSON.parse(String(s));
}

function toIsoOrNull(v) {
  if (!v || !String(v).trim()) return null;
  const d = new Date(v);
  if (Number.isNaN(d.getTime())) throw new Error("Invalid date/time");
  return d.toISOString();
}

export default function LicensesPage() {
  const [err, setErr] = useState("");
  const [licenses, setLicenses] = useState([]);
  const [customers, setCustomers] = useState([]);
  const [assignments, setAssignments] = useState([]);

  function formatCustomerLabel(c) {
    if (!c) return "";
    const name = String(c.displayName || c.name || "").trim();
    const id = String(c.id || "").trim();
    if (!name && id) return id;
    if (name && id && name !== id) return `${name} (${id})`;
    return name || id;
  }

  const [newLicense, setNewLicense] = useState({
    name: "",
    status: "active",
    ledgerMode: "",
    dbMode: "",
    domainMode: "",
    featuresJson: "",
    usageJson: ""
  });

  const [newAssignment, setNewAssignment] = useState({
    customerId: "",
    licenseId: "",
    status: "active",
    validFrom: "",
    validTo: "",
    notes: ""
  });

  const [tokenForm, setTokenForm] = useState({
    customerId: "",
    ttl: 3600,
    metrics: true,
    logs: true,
    tx: true,
    txAudit: false,
    txSubmit: false
  });
  const [mintedToken, setMintedToken] = useState("");
  const [tokenAudit, setTokenAudit] = useState([]);

  const [exportForm, setExportForm] = useState({ customerId: "", format: "docker-compose" });
  const [exportBundle, setExportBundle] = useState(null);

  const customerById = useMemo(() => {
    const map = new Map();
    for (const c of customers) map.set(c.id, c);
    return map;
  }, [customers]);

  const licenseById = useMemo(() => {
    const map = new Map();
    for (const l of licenses) map.set(l.id, l);
    return map;
  }, [licenses]);

  async function refresh() {
    try {
      setErr("");
      const [ls, cs, as] = await Promise.all([
        api.listLicenses(),
        api.listCustomers(),
        api.listCustomerLicenses()
      ]);
      setLicenses(ls);
      setCustomers(cs);
      setAssignments(as);

      setNewAssignment((a) => ({
        ...a,
        customerId: a.customerId || (cs[0]?.id || ""),
        licenseId: a.licenseId || (ls[0]?.id || "")
      }));

      setTokenForm((t) => ({
        ...t,
        customerId: t.customerId || (cs[0]?.id || "")
      }));

      setExportForm((x) => ({
        ...x,
        customerId: x.customerId || (cs[0]?.id || "")
      }));

      const cid = (cs[0]?.id || "");
      if (cid) {
        try {
          setTokenAudit(await api.listCustomerAccessTokenAudit(cid, 50));
        } catch {
          // ignore (audit may be disabled in file-store mode)
        }
      }
    } catch (e) {
      setErr(e.message);
    }
  }

  useEffect(() => {
    refresh();
  }, []);

  async function createLicense() {
    try {
      setErr("");
      const payload = {
        name: newLicense.name,
        status: newLicense.status,
        ledgerMode: newLicense.ledgerMode || null,
        dbMode: newLicense.dbMode || null,
        domainMode: newLicense.domainMode || null,
        features: safeParseJson(newLicense.featuresJson),
        usage: safeParseJson(newLicense.usageJson)
      };
      await api.addLicense(payload);
      setNewLicense({
        name: "",
        status: "active",
        ledgerMode: "",
        dbMode: "",
        domainMode: "",
        featuresJson: "",
        usageJson: ""
      });
      await refresh();
    } catch (e) {
      setErr(e.message);
    }
  }

  async function assignLicense() {
    try {
      setErr("");
      await api.assignCustomerLicense({
        customerId: newAssignment.customerId,
        licenseId: newAssignment.licenseId,
        status: newAssignment.status,
        validFrom: toIsoOrNull(newAssignment.validFrom),
        validTo: toIsoOrNull(newAssignment.validTo),
        notes: newAssignment.notes || null
      });
      setNewAssignment((a) => ({ ...a, validFrom: "", validTo: "", notes: "" }));
      await refresh();
    } catch (e) {
      setErr(e.message);
    }
  }

  async function setAssignmentActive(assignmentId) {
    try {
      setErr("");
      await api.updateCustomerLicense(assignmentId, { status: "active" });
      await refresh();
    } catch (e) {
      setErr(e.message);
    }
  }

  async function removeAssignment(assignmentId) {
    try {
      setErr("");
      await api.deleteCustomerLicense(assignmentId);
      await refresh();
    } catch (e) {
      setErr(e.message);
    }
  }

  async function removeLicense(licenseId) {
    try {
      setErr("");
      await api.deleteLicense(licenseId);
      await refresh();
    } catch (e) {
      setErr(e.message);
    }
  }

  async function mintToken() {
    try {
      setErr("");
      setMintedToken("");
      const scopes = [];
      if (tokenForm.metrics) scopes.push("platform:metrics_read");
      if (tokenForm.logs) scopes.push("platform:logs_read");
      if (tokenForm.tx) scopes.push("platform:tx_read");
      if (tokenForm.txAudit) scopes.push("platform:tx_audit_read");
      if (tokenForm.txSubmit) scopes.push("platform:tx_submit");
      if (!scopes.length) throw new Error("Select at least one scope");

      const r = await api.mintCustomerAccessToken({
        customerId: tokenForm.customerId,
        ttl: Number(tokenForm.ttl || 3600),
        scopes
      });
      setMintedToken(r.token || "");
      try {
        setTokenAudit(await api.listCustomerAccessTokenAudit(tokenForm.customerId, 50));
      } catch {
        // ignore
      }
    } catch (e) {
      setErr(e.message);
    }
  }

  async function refreshAudit() {
    try {
      setErr("");
      if (!tokenForm.customerId) return;
      setTokenAudit(await api.listCustomerAccessTokenAudit(tokenForm.customerId, 50));
    } catch (e) {
      setErr(e.message);
    }
  }

  async function generateExport() {
    try {
      setErr("");
      setExportBundle(null);
      if (!exportForm.customerId) throw new Error("Select a customer");
      const b = await api.getCustomerDeploymentBundle(exportForm.customerId, exportForm.format);
      setExportBundle(b);
    } catch (e) {
      setErr(e.message);
    }
  }

  return (
    <div>
      <h2>Licenses</h2>
      {err ? <div style={{ color: "crimson", marginBottom: 12 }}>{err}</div> : null}

      <h3>Mint customer access token</h3>
      <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center", marginBottom: 10 }}>
        <label style={{ display: "flex", gap: 6, alignItems: "center" }}>
          Customer
          <select value={tokenForm.customerId} onChange={(e) => setTokenForm({ ...tokenForm, customerId: e.target.value })}>
            <option value="" disabled>
              Select customer
            </option>
            {customers.length ? (
              customers.map((c) => (
                <option key={c.id} value={c.id}>
                  {formatCustomerLabel(c)}
                </option>
              ))
            ) : (
              <option value="" disabled>
                No customers
              </option>
            )}
          </select>
        </label>
        <input
          type="number"
          min={60}
          step={60}
          value={tokenForm.ttl}
          onChange={(e) => setTokenForm({ ...tokenForm, ttl: e.target.value })}
          title="ttl seconds"
          style={{ width: 140 }}
        />
        <label style={{ display: "flex", gap: 6, alignItems: "center" }}>
          <input type="checkbox" checked={tokenForm.metrics} onChange={(e) => setTokenForm({ ...tokenForm, metrics: e.target.checked })} />
          metrics
        </label>
        <label style={{ display: "flex", gap: 6, alignItems: "center" }}>
          <input type="checkbox" checked={tokenForm.logs} onChange={(e) => setTokenForm({ ...tokenForm, logs: e.target.checked })} />
          logs
        </label>
        <label style={{ display: "flex", gap: 6, alignItems: "center" }}>
          <input type="checkbox" checked={tokenForm.tx} onChange={(e) => setTokenForm({ ...tokenForm, tx: e.target.checked })} />
          transactions
        </label>
        <label style={{ display: "flex", gap: 6, alignItems: "center" }}>
          <input type="checkbox" checked={tokenForm.txAudit} onChange={(e) => setTokenForm({ ...tokenForm, txAudit: e.target.checked })} />
          tx audit
        </label>
        <label style={{ display: "flex", gap: 6, alignItems: "center" }}>
          <input type="checkbox" checked={tokenForm.txSubmit} onChange={(e) => setTokenForm({ ...tokenForm, txSubmit: e.target.checked })} />
          tx submit
        </label>
        <button onClick={mintToken} disabled={!tokenForm.customerId}>Mint token</button>
        <button onClick={refreshAudit} disabled={!tokenForm.customerId}>Refresh audit</button>
      </div>
      {mintedToken ? (
        <textarea readOnly value={mintedToken} rows={4} style={{ width: "100%", marginBottom: 14 }} />
      ) : null}

      <h3>Export deployment bundle (by license)</h3>
      <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center", marginBottom: 10 }}>
        <label style={{ display: "flex", gap: 6, alignItems: "center" }}>
          Customer
          <select value={exportForm.customerId} onChange={(e) => setExportForm({ ...exportForm, customerId: e.target.value })}>
            <option value="" disabled>
              Select customer
            </option>
            {customers.length ? (
              customers.map((c) => (
                <option key={c.id} value={c.id}>
                  {formatCustomerLabel(c)}
                </option>
              ))
            ) : (
              <option value="" disabled>
                No customers
              </option>
            )}
          </select>
        </label>
        <label style={{ display: "flex", gap: 6, alignItems: "center" }}>
          Format
          <select value={exportForm.format} onChange={(e) => setExportForm({ ...exportForm, format: e.target.value })}>
            <option value="docker-compose">docker-compose</option>
            <option value="k8s">k8s</option>
          </select>
        </label>
        <button onClick={generateExport} disabled={!exportForm.customerId}>Generate</button>
      </div>
      {exportBundle?.files?.length ? (
        <div style={{ marginBottom: 18 }}>
          <div style={{ marginBottom: 6 }}>
            Profile: <b>{exportBundle.profile}</b> | Format: <b>{exportBundle.format}</b>
          </div>
          {exportBundle.files.map((f) => (
            <div key={f.name} style={{ marginBottom: 10 }}>
              <div style={{ fontWeight: 600, marginBottom: 4 }}>{f.name}</div>
              <textarea readOnly value={f.content} rows={6} style={{ width: "100%" }} />
            </div>
          ))}
        </div>
      ) : null}

      {tokenAudit?.length ? (
        <div style={{ marginBottom: 18 }}>
          <div style={{ fontWeight: 600, marginBottom: 6 }}>Token mint audit (latest 50)</div>
          <table width="100%" cellPadding="6" style={{ borderCollapse: "collapse" }}>
            <thead>
              <tr>
                <th align="left">Action</th>
                <th align="left">Issued</th>
                <th align="left">Expires</th>
                <th align="left">JTI</th>
                <th align="left">Scopes</th>
              </tr>
            </thead>
            <tbody>
              {tokenAudit.map((a) => (
                <tr key={a.id} style={{ borderTop: "1px solid #eee" }}>
                  <td>{a?.meta?.action || "-"}</td>
                  <td>{a.issuedAt}</td>
                  <td>{a.expiresAt || "-"}</td>
                  <td>{a.jti || a.id}</td>
                  <td>{Array.isArray(a.scopes) ? a.scopes.join(", ") : JSON.stringify(a.scopes || [])}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}

      <h3>Create license</h3>
      <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 8, marginBottom: 10 }}>
        <input
          placeholder="License name"
          value={newLicense.name}
          onChange={(e) => setNewLicense({ ...newLicense, name: e.target.value })}
        />
        <select value={newLicense.status} onChange={(e) => setNewLicense({ ...newLicense, status: e.target.value })}>
          <option value="active">active</option>
          <option value="inactive">inactive</option>
        </select>

        <select value={newLicense.ledgerMode} onChange={(e) => setNewLicense({ ...newLicense, ledgerMode: e.target.value })}>
          <option value="">ledger mode (any)</option>
          <option value="shared">shared</option>
          <option value="dedicated">dedicated</option>
        </select>

        <select value={newLicense.dbMode} onChange={(e) => setNewLicense({ ...newLicense, dbMode: e.target.value })}>
          <option value="">db mode (any)</option>
          <option value="shared">shared</option>
          <option value="dedicated">dedicated</option>
        </select>

        <select value={newLicense.domainMode} onChange={(e) => setNewLicense({ ...newLicense, domainMode: e.target.value })}>
          <option value="">domain mode (any)</option>
          <option value="shared">shared</option>
          <option value="custom">custom</option>
          <option value="private">private</option>
        </select>

        <div />

        <textarea
          placeholder='features JSON (optional) e.g. {"apiConsole": true, "tokenAuthority": true}'
          value={newLicense.featuresJson}
          onChange={(e) => setNewLicense({ ...newLicense, featuresJson: e.target.value })}
          rows={4}
          style={{ width: "100%" }}
        />
        <textarea
          placeholder='usage JSON (optional) e.g. {"txPerDay": 10000, "metrics": {"retentionDays": 30}}'
          value={newLicense.usageJson}
          onChange={(e) => setNewLicense({ ...newLicense, usageJson: e.target.value })}
          rows={4}
          style={{ width: "100%" }}
        />
      </div>
      <button onClick={createLicense} disabled={!newLicense.name.trim()}>Create license</button>

      <h3 style={{ marginTop: 24 }}>Existing licenses</h3>
      <table width="100%" cellPadding="6" style={{ borderCollapse: "collapse" }}>
        <thead>
          <tr>
            <th align="left">ID</th>
            <th align="left">Name</th>
            <th align="left">Status</th>
            <th align="left">Ledger</th>
            <th align="left">DB</th>
            <th align="left">Domain</th>
            <th align="right">Actions</th>
          </tr>
        </thead>
        <tbody>
          {licenses.map((l) => (
            <tr key={l.id} style={{ borderTop: "1px solid #eee" }}>
              <td>{l.id}</td>
              <td>{l.name}</td>
              <td>{l.status}</td>
              <td>{l.ledgerMode || "-"}</td>
              <td>{l.dbMode || "-"}</td>
              <td>{l.domainMode || "-"}</td>
              <td align="right">
                <button onClick={() => removeLicense(l.id)}>Delete</button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>

      <h3 style={{ marginTop: 24 }}>Assign license to customer</h3>
      <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center", marginBottom: 10 }}>
        <label style={{ display: "flex", gap: 6, alignItems: "center" }}>
          Customer
          <select value={newAssignment.customerId} onChange={(e) => setNewAssignment({ ...newAssignment, customerId: e.target.value })}>
            <option value="" disabled>
              Select customer
            </option>
            {customers.length ? (
              customers.map((c) => (
                <option key={c.id} value={c.id}>
                  {formatCustomerLabel(c)}
                </option>
              ))
            ) : (
              <option value="" disabled>
                No customers
              </option>
            )}
          </select>
        </label>

        <label style={{ display: "flex", gap: 6, alignItems: "center" }}>
          License
          <select value={newAssignment.licenseId} onChange={(e) => setNewAssignment({ ...newAssignment, licenseId: e.target.value })}>
            <option value="" disabled>
              Select license
            </option>
            {licenses.length ? (
              licenses.map((l) => (
                <option key={l.id} value={l.id}>
                  {String(l.name || l.id)} ({l.id})
                </option>
              ))
            ) : (
              <option value="" disabled>
                No licenses
              </option>
            )}
          </select>
        </label>

        <select value={newAssignment.status} onChange={(e) => setNewAssignment({ ...newAssignment, status: e.target.value })}>
          <option value="active">active</option>
          <option value="inactive">inactive</option>
        </select>

        <input
          type="datetime-local"
          value={newAssignment.validFrom}
          onChange={(e) => setNewAssignment({ ...newAssignment, validFrom: e.target.value })}
          title="valid from"
        />
        <input
          type="datetime-local"
          value={newAssignment.validTo}
          onChange={(e) => setNewAssignment({ ...newAssignment, validTo: e.target.value })}
          title="valid to"
        />

        <input
          placeholder="notes (optional)"
          value={newAssignment.notes}
          onChange={(e) => setNewAssignment({ ...newAssignment, notes: e.target.value })}
        />

        <button onClick={assignLicense} disabled={!newAssignment.customerId || !newAssignment.licenseId}>Assign</button>
      </div>

      <h3 style={{ marginTop: 24 }}>Customer license assignments</h3>
      <table width="100%" cellPadding="6" style={{ borderCollapse: "collapse" }}>
        <thead>
          <tr>
            <th align="left">Customer</th>
            <th align="left">License</th>
            <th align="left">Status</th>
            <th align="left">Valid from</th>
            <th align="left">Valid to</th>
            <th align="right">Actions</th>
          </tr>
        </thead>
        <tbody>
          {assignments.map((a) => {
            const c = customerById.get(a.customerId);
            const l = licenseById.get(a.licenseId);
            return (
              <tr key={a.id} style={{ borderTop: "1px solid #eee" }}>
                <td>{c ? `${c.name} (${c.id})` : a.customerId}</td>
                <td>{l ? `${l.name} (${l.id})` : a.licenseId}</td>
                <td>{a.status}</td>
                <td>{a.validFrom || "-"}</td>
                <td>{a.validTo || "-"}</td>
                <td align="right" style={{ display: "flex", gap: 8, justifyContent: "flex-end" }}>
                  <button onClick={() => setAssignmentActive(a.id)} disabled={a.status === "active"}>Set active</button>
                  <button onClick={() => removeAssignment(a.id)}>Remove</button>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

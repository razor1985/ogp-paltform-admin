import React, { useEffect, useState } from "react";
import { api } from "../api.js";

export default function CustomersPage() {
  const [customers, setCustomers] = useState([]);
  const [err, setErr] = useState("");
  const [form, setForm] = useState({ name: "", customerId: "" });

  async function refresh() {
    try {
      setErr("");
      setCustomers(await api.listCustomers());
    } catch (e) {
      setErr(e.message);
    }
  }

  useEffect(() => {
    refresh();
  }, []);

  async function onboard() {
    await api.addCustomer({ name: form.name, customerId: form.customerId || undefined });
    setForm({ name: "", customerId: "" });
    await refresh();
  }

  return (
    <div>
      <h2>Customers</h2>
      {err ? <div style={{ color: "crimson" }}>{err}</div> : null}

      <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginBottom: 12 }}>
        <input placeholder="customer name" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />
        <input placeholder="customerId (optional)" value={form.customerId} onChange={(e) => setForm({ ...form, customerId: e.target.value })} />
        <button onClick={onboard}>Onboard</button>
      </div>

      <table width="100%" cellPadding="6" style={{ borderCollapse: "collapse" }}>
        <thead><tr><th align="left">ID</th><th align="left">Name</th><th align="left">Status</th><th align="right">Actions</th></tr></thead>
        <tbody>
          {customers.map((c) => (
            <tr key={c.id} style={{ borderTop: "1px solid #eee" }}>
              <td>{c.id}</td><td>{c.name}</td><td>{c.status}</td>
              <td align="right" style={{ display: "flex", gap: 8, justifyContent: "flex-end" }}>
                <button onClick={() => api.suspendCustomer(c.id).then(refresh)} disabled={c.status === "suspended"}>Suspend</button>
                <button onClick={() => api.offboardCustomer(c.id).then(refresh)}>Offboard</button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

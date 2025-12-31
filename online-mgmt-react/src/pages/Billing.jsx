import React, { useEffect, useState } from "react";
import { api } from "../api.js";

export default function BillingPage() {
  const [billing, setBilling] = useState(null);
  const [err, setErr] = useState("");

  async function refresh() {
    try {
      setErr("");
      setBilling(await api.getBilling());
    } catch (e) {
      setErr(e.message);
    }
  }

  useEffect(() => {
    refresh();
  }, []);

  return (
    <div>
      <h2>Billing Metrics</h2>
      {err ? <div style={{ color: "crimson" }}>{err}</div> : null}
      <button onClick={refresh} style={{ marginBottom: 12 }}>Refresh</button>
      {billing ? (
        <div style={{ border: "1px solid #eee", borderRadius: 8, padding: 12 }}>
          <div><b>Currency:</b> {billing.currency}</div>
          <div style={{ marginTop: 12 }}><b>Usage</b></div>
          <pre style={{ whiteSpace: "pre-wrap" }}>{JSON.stringify(billing.usage || [], null, 2)}</pre>
          <div style={{ marginTop: 12 }}><b>Invoices</b></div>
          <pre style={{ whiteSpace: "pre-wrap" }}>{JSON.stringify(billing.invoices || [], null, 2)}</pre>
        </div>
      ) : null}
    </div>
  );
}

import React, { useEffect, useState } from "react";
import { api } from "../api.js";

export default function DbDataPage() {
  const [db, setDb] = useState(null);
  const [err, setErr] = useState("");

  async function refresh() {
    try {
      setErr("");
      setDb(await api.getDb());
    } catch (e) {
      setErr(e.message);
    }
  }

  useEffect(() => {
    refresh();
  }, []);

  return (
    <div>
      <h2>DB Data</h2>
      {err ? <div style={{ color: "crimson" }}>{err}</div> : null}
      <button onClick={refresh} style={{ marginBottom: 12 }}>Refresh</button>
      <pre style={{ whiteSpace: "pre-wrap", border: "1px solid #eee", borderRadius: 8, padding: 12, maxHeight: 520, overflow: "auto" }}>
        {db ? JSON.stringify(db, null, 2) : "Loading..."}
      </pre>
    </div>
  );
}

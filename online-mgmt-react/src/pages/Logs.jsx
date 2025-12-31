import React, { useEffect, useState } from "react";
import { api } from "../api.js";

export default function LogsPage() {
  const [logs, setLogs] = useState([]);
  const [err, setErr] = useState("");

  async function refresh() {
    try {
      setErr("");
      setLogs(await api.getLogs(300));
    } catch (e) {
      setErr(e.message);
    }
  }

  useEffect(() => {
    refresh();
  }, []);

  return (
    <div>
      <h2>Logs</h2>
      {err ? <div style={{ color: "crimson" }}>{err}</div> : null}
      <button onClick={refresh} style={{ marginBottom: 12 }}>Refresh</button>
      <div style={{ fontFamily: "ui-monospace, SFMono-Regular, Menlo, monospace", fontSize: 12, border: "1px solid #eee", borderRadius: 8, padding: 12, maxHeight: 500, overflow: "auto" }}>
        {logs.map((l, i) => (
          <div key={i}>
            [{l.ts}] {String(l.level).toUpperCase()} {l.msg}
          </div>
        ))}
      </div>
    </div>
  );
}

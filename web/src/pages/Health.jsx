import React, { useEffect, useState } from "react";
import { api } from "../api.js";

export default function HealthPage() {
  const [health, setHealth] = useState(null);
  const [err, setErr] = useState("");

  async function refresh() {
    try {
      setErr("");
      setHealth(await api.getHealthMetrics());
    } catch (e) {
      setErr(e.message);
    }
  }

  useEffect(() => { refresh(); }, []);

  return (
    <div>
      <h2>Health Metrics</h2>
      {err ? <div style={{ color: "crimson" }}>{err}</div> : null}
      <button onClick={refresh} style={{ marginBottom: 12 }}>Refresh</button>
      {health ? (
        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(260px, 1fr))", gap: 12 }}>
          <div style={{ border: "1px solid #eee", borderRadius: 8, padding: 12 }}>
            <div><b>Nodes</b></div>
            <div>Total: {health.nodes.total}</div>
            <div>Active: {health.nodes.active}</div>
            <div>Suspended: {health.nodes.suspended}</div>
          </div>
          <div style={{ border: "1px solid #eee", borderRadius: 8, padding: 12 }}>
            <div><b>Services</b></div>
            <div>Total: {health.services.total}</div>
            <div>Running: {health.services.running}</div>
            <div>Stopped: {health.services.stopped}</div>
          </div>
        </div>
      ) : null}
    </div>
  );
}

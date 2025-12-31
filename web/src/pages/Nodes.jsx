import React, { useEffect, useState } from "react";
import { api } from "../api.js";

function Row({ children }) {
  return <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginBottom: 8 }}>{children}</div>;
}

export default function NodesPage() {
  const [nodes, setNodes] = useState([]);
  const [services, setServices] = useState([]);
  const [err, setErr] = useState("");

  const [newNode, setNewNode] = useState({ name: "", host: "", region: "" });
  const [newService, setNewService] = useState({ name: "", type: "", nodeId: "" });

  const serviceTypes = [
    "prometheus",
    "ogp-token-authority",
    "ogp-domain-registry",
    "ogp-domain-loader",
    "ogp-ledger",
    "ogp-ledgerdb",
    "ogp-fabricController",
    "ogp-smartContracts",
    "ogp-appbridge",
    "ogp-services-node",
    "db",
    "db-data",
    "postgres",
    "mongo"
  ];

  async function refresh() {
    try {
      setErr("");
      const [n, s] = await Promise.all([api.listNodes(), api.listServices()]);
      setNodes(n);
      setServices(s);
    } catch (e) {
      setErr(e.message);
    }
  }

  useEffect(() => { refresh(); }, []);

  async function addNode() {
    await api.addNode({ ...newNode, region: newNode.region || null });
    setNewNode({ name: "", host: "", region: "" });
    await refresh();
  }

  async function addService() {
    await api.addService({ ...newService, nodeId: newService.nodeId || null });
    setNewService({ name: "", type: "", nodeId: "" });
    await refresh();
  }

  return (
    <div>
      <h2>Nodes</h2>
      {err ? <div style={{ color: "crimson" }}>{err}</div> : null}

      <Row>
        <input placeholder="name" value={newNode.name} onChange={(e) => setNewNode({ ...newNode, name: e.target.value })} />
        <input placeholder="host" value={newNode.host} onChange={(e) => setNewNode({ ...newNode, host: e.target.value })} />
        <input placeholder="region (optional)" value={newNode.region} onChange={(e) => setNewNode({ ...newNode, region: e.target.value })} />
        <button onClick={addNode}>Add Node</button>
      </Row>

      <table width="100%" cellPadding="6" style={{ borderCollapse: "collapse" }}>
        <thead><tr><th align="left">ID</th><th align="left">Name</th><th align="left">Host</th><th align="left">Region</th><th align="left">Status</th><th /></tr></thead>
        <tbody>
          {nodes.map((n) => (
            <tr key={n.id} style={{ borderTop: "1px solid #eee" }}>
              <td>{n.id}</td><td>{n.name}</td><td>{n.host}</td><td>{n.region || "-"}</td><td>{n.status}</td>
              <td align="right"><button onClick={() => api.deleteNode(n.id).then(refresh)}>Remove</button></td>
            </tr>
          ))}
        </tbody>
      </table>

      <h2 style={{ marginTop: 24 }}>Services</h2>
      <Row>
        <input placeholder="name" value={newService.name} onChange={(e) => setNewService({ ...newService, name: e.target.value })} />
        <select value={newService.type} onChange={(e) => setNewService({ ...newService, type: e.target.value })}>
          <option value="" disabled>Select service type</option>
          {serviceTypes.map((t) => (
            <option key={t} value={t}>{t}</option>
          ))}
        </select>
        <input placeholder="nodeId (optional)" value={newService.nodeId} onChange={(e) => setNewService({ ...newService, nodeId: e.target.value })} />
        <button onClick={addService}>Add Service</button>
      </Row>

      <table width="100%" cellPadding="6" style={{ borderCollapse: "collapse" }}>
        <thead><tr><th align="left">ID</th><th align="left">Name</th><th align="left">Type</th><th align="left">Node</th><th align="left">Status</th><th /></tr></thead>
        <tbody>
          {services.map((s) => (
            <tr key={s.id} style={{ borderTop: "1px solid #eee" }}>
              <td>{s.id}</td><td>{s.name}</td><td>{s.type}</td><td>{s.nodeId || "-"}</td><td>{s.status}</td>
              <td align="right"><button onClick={() => api.deleteService(s.id).then(refresh)}>Remove</button></td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

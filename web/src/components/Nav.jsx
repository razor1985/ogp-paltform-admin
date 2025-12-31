import React from "react";
import { NavLink } from "react-router-dom";

const linkStyle = ({ isActive }) => ({
  padding: "8px 10px",
  textDecoration: "none",
  borderRadius: 6,
  color: isActive ? "white" : "#111",
  background: isActive ? "#111" : "transparent"
});

export default function Nav() {
  return (
    <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginBottom: 16 }}>
      <NavLink to="/nodes" style={linkStyle}>Nodes & Services</NavLink>
      <NavLink to="/customers" style={linkStyle}>Customers</NavLink>
      <NavLink to="/keys-domains" style={linkStyle}>Keys & Domains</NavLink>
      <NavLink to="/approvals" style={linkStyle}>Approvals</NavLink>
      <NavLink to="/licenses" style={linkStyle}>Licenses</NavLink>
      <NavLink to="/logs" style={linkStyle}>Logs</NavLink>
      <NavLink to="/health" style={linkStyle}>Health Metrics</NavLink>
      <NavLink to="/billing" style={linkStyle}>Billing Metrics</NavLink>
      <NavLink to="/token-authority" style={linkStyle}>Token Authority</NavLink>
      <NavLink to="/api-console" style={linkStyle}>API Console</NavLink>
      <NavLink to="/db" style={linkStyle}>DB Data</NavLink>
    </div>
  );
}

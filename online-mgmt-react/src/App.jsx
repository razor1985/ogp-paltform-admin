import React from "react";
import { Navigate, Route, Routes } from "react-router-dom";
import Nav from "./components/Nav.jsx";

import NodesPage from "./pages/Nodes.jsx";
import CustomersPage from "./pages/Customers.jsx";
import KeysDomainsPage from "./pages/KeysDomains.jsx";
import LogsPage from "./pages/Logs.jsx";
import HealthPage from "./pages/Health.jsx";
import BillingPage from "./pages/Billing.jsx";
import DbDataPage from "./pages/DbData.jsx";

export default function App() {
  return (
    <div style={{ fontFamily: "system-ui", padding: 16, maxWidth: 1100, margin: "0 auto" }}>
      <h1 style={{ marginTop: 0 }}>OGP Online Management</h1>
      <Nav />
      <Routes>
        <Route path="/" element={<Navigate to="/nodes" replace />} />
        <Route path="/nodes" element={<NodesPage />} />
        <Route path="/customers" element={<CustomersPage />} />
        <Route path="/keys-domains" element={<KeysDomainsPage />} />
        <Route path="/logs" element={<LogsPage />} />
        <Route path="/health" element={<HealthPage />} />
        <Route path="/billing" element={<BillingPage />} />
        <Route path="/db" element={<DbDataPage />} />
      </Routes>
    </div>
  );
}

import React from "react";
import { Navigate, Route, Routes } from "react-router-dom";
import Nav from "./components/Nav.jsx";
import { api } from "./api.js";

import NodesPage from "./pages/Nodes.jsx";
import CustomersPage from "./pages/Customers.jsx";
import KeysDomainsPage from "./pages/KeysDomains.jsx";
import LogsPage from "./pages/Logs.jsx";
import HealthPage from "./pages/Health.jsx";
import BillingPage from "./pages/Billing.jsx";
import DbDataPage from "./pages/DbData.jsx";
import ApprovalsPage from "./pages/Approvals.jsx";
import TokenAuthorityPage from "./pages/TokenAuthority.jsx";
import ApiConsolePage from "./pages/ApiConsole.jsx";
import LicensesPage from "./pages/Licenses.jsx";
import LoginPage from "./pages/Login.jsx";

export default function App() {
  const [auth, setAuth] = React.useState({ loading: true, user: null, enabled: true });

  async function refreshAuth() {
    try {
      const me = await api.authMe();
      setAuth({ loading: false, user: me?.authenticated ? me : null, enabled: me?.enabled !== false });
    } catch {
      setAuth({ loading: false, user: null, enabled: true });
    }
  }

  React.useEffect(() => {
    refreshAuth();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function logout() {
    try {
      await api.logout();
    } catch {
      // ignore
    }
    await refreshAuth();
  }

  if (auth.loading) {
    return <div style={{ fontFamily: "system-ui", padding: 16 }}>Loading…</div>;
  }

  if (auth.enabled && !auth.user) {
    return <LoginPage onLoggedIn={refreshAuth} />;
  }

  return (
    <div style={{ fontFamily: "system-ui", padding: 16, maxWidth: 1100, margin: "0 auto" }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
        <h1 style={{ marginTop: 0, marginBottom: 0 }}>OGP Platform Admin</h1>
        {auth.user ? (
          <button onClick={logout}>Logout</button>
        ) : null}
      </div>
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
        <Route path="/approvals" element={<ApprovalsPage />} />
        <Route path="/licenses" element={<LicensesPage />} />
        <Route path="/token-authority" element={<TokenAuthorityPage />} />
        <Route path="/api-console" element={<ApiConsolePage />} />
      </Routes>
    </div>
  );
}

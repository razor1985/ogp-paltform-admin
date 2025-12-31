import React from "react";
import { api } from "../api.js";

export default function LoginPage({ onLoggedIn }) {
  const [username, setUsername] = React.useState("admin");
  const [password, setPassword] = React.useState("admin123");
  const [error, setError] = React.useState("");
  const [loading, setLoading] = React.useState(false);

  async function submit(e) {
    e?.preventDefault?.();
    try {
      setError("");
      setLoading(true);
      await api.login({ username, password });
      onLoggedIn?.();
    } catch (err) {
      setError(err.message || String(err));
    } finally {
      setLoading(false);
    }
  }

  return (
    <div style={{ maxWidth: 420, margin: "60px auto", border: "1px solid #eee", borderRadius: 10, padding: 16 }}>
      <h2 style={{ marginTop: 0 }}>Admin Login</h2>
      {error ? <div style={{ color: "crimson", marginBottom: 10 }}>{error}</div> : null}
      <form onSubmit={submit}>
        <div style={{ display: "grid", gap: 10 }}>
          <label>
            Username
            <input value={username} onChange={(e) => setUsername(e.target.value)} style={{ width: "100%" }} />
          </label>
          <label>
            Password
            <input type="password" value={password} onChange={(e) => setPassword(e.target.value)} style={{ width: "100%" }} />
          </label>
          <button type="submit" disabled={loading}>
            {loading ? "Signing in…" : "Sign in"}
          </button>
        </div>
      </form>
      <div style={{ marginTop: 10, color: "#555", fontSize: 13 }}>
        Default: <b>admin</b> / <b>admin123</b>
      </div>
    </div>
  );
}

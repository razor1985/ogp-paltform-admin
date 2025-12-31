import React, { useEffect, useState } from "react";
import { api } from "../api.js";

export default function LogsPage() {
  const [logs, setLogs] = useState([]);
  const [err, setErr] = useState("");
  const [sources, setSources] = useState(["platform-admin"]);
  const [levels, setLevels] = useState([]);
  const [categories, setCategories] = useState([]);
  const [limit, setLimit] = useState(300);

  const [nodes, setNodes] = useState([]);
  const [upstreams, setUpstreams] = useState([]);

  const [settings, setSettings] = useState({ retentionDays: 30, maxEntries: 200000, captureCustomerTraffic: true });
  const [saving, setSaving] = useState(false);

  async function refresh() {
    try {
      setErr("");
      setLogs(
        await api.getLogs({
          limit,
          sources: sources.length ? sources : undefined,
          levels: levels.length ? levels : undefined,
          categories: categories.length ? categories : undefined
        })
      );
    } catch (e) {
      setErr(e.message);
    }
  }

  function toggleInList(list, value) {
    const v = String(value);
    return list.includes(v) ? list.filter((x) => x !== v) : [...list, v];
  }

  function selectAllPackages() {
    const all = ["platform-admin", ...upstreams.map((u) => u.key), ...nodes.map((n) => `node:${n.id}`)];
    setSources(Array.from(new Set(all)));
  }

  function selectFabricController() {
    // Treat fabric controller as both fabric + fabricMetrics upstreams (if configured)
    // plus the explicit fabricController shipper source.
    const keys = ["fabricController", "fabric", "fabricMetrics"];
    const next = [...sources];
    for (const k of keys) if (!next.includes(k)) next.push(k);
    setSources(next);
  }

  function selectAllNodes() {
    const nodeSources = nodes.map((n) => `node:${n.id}`);
    setSources(Array.from(new Set([...(sources || []), ...nodeSources])));
  }

  async function loadMeta() {
    try {
      const [n, u, s] = await Promise.all([api.listNodes(), api.listUpstreams(), api.getLogSettings()]);
      setNodes(Array.isArray(n) ? n : []);
      setUpstreams(Array.isArray(u) ? u : []);
      if (s && typeof s === "object") setSettings(s);
    } catch (e) {
      // non-fatal
      setErr(e.message);
    }
  }

  async function saveSettings() {
    try {
      setErr("");
      setSaving(true);
      const next = await api.updateLogSettings(settings);
      if (next && typeof next === "object") setSettings(next);
    } catch (e) {
      setErr(e.message);
    } finally {
      setSaving(false);
    }
  }

  useEffect(() => {
    loadMeta();
    refresh();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <div>
      <h2>Logs</h2>
      {err ? <div style={{ color: "crimson" }}>{err}</div> : null}

      <div style={{ display: "grid", gap: 10, marginBottom: 12 }}>
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
          <button onClick={refresh}>Refresh</button>
          <button onClick={selectAllPackages}>Select all packages</button>
          <button onClick={selectAllNodes}>Select all nodes</button>
          <button onClick={selectFabricController}>FabricController</button>
          <label style={{ display: "inline-flex", gap: 6, alignItems: "center" }}>
            Limit
            <input
              type="number"
              value={limit}
              min={1}
              max={5000}
              onChange={(e) => setLimit(Number(e.target.value) || 300)}
              style={{ width: 90 }}
            />
          </label>
        </div>

        <div style={{ border: "1px solid #eee", borderRadius: 8, padding: 10 }}>
          <div style={{ fontWeight: 600, marginBottom: 8 }}>Filters</div>

          <div style={{ display: "grid", gridTemplateColumns: "repeat(3, minmax(0, 1fr))", gap: 10 }}>
            <div>
              <div style={{ fontWeight: 600, marginBottom: 6 }}>Sources</div>
              <label style={{ display: "block" }}>
                <input
                  type="checkbox"
                  checked={sources.includes("platform-admin")}
                  onChange={() => setSources(toggleInList(sources, "platform-admin"))}
                />{" "}
                platform-admin
              </label>
              {upstreams.map((u) => (
                <label key={u.key} style={{ display: "block", opacity: u.enabled ? 1 : 0.55 }}>
                  <input
                    type="checkbox"
                    checked={sources.includes(u.key)}
                    onChange={() => setSources(toggleInList(sources, u.key))}
                  />{" "}
                  {u.label} ({u.key})
                </label>
              ))}
              {nodes.map((n) => (
                <label key={n.id} style={{ display: "block" }}>
                  <input
                    type="checkbox"
                    checked={sources.includes(`node:${n.id}`)}
                    onChange={() => setSources(toggleInList(sources, `node:${n.id}`))}
                  />{" "}
                  Node: {n.name || n.id}
                </label>
              ))}
            </div>

            <div>
              <div style={{ fontWeight: 600, marginBottom: 6 }}>Levels</div>
              {[
                "info",
                "warn",
                "error"
              ].map((l) => (
                <label key={l} style={{ display: "block" }}>
                  <input type="checkbox" checked={levels.includes(l)} onChange={() => setLevels(toggleInList(levels, l))} />{" "}
                  {l}
                </label>
              ))}
              <div style={{ marginTop: 6, fontSize: 12, color: "#666" }}>
                If none selected, shows all.
              </div>
            </div>

            <div>
              <div style={{ fontWeight: 600, marginBottom: 6 }}>Categories</div>
              {["audit", "tx", "customer_traffic"].map((c) => (
                <label key={c} style={{ display: "block" }}>
                  <input type="checkbox" checked={categories.includes(c)} onChange={() => setCategories(toggleInList(categories, c))} />{" "}
                  {c}
                </label>
              ))}
              <div style={{ marginTop: 6, fontSize: 12, color: "#666" }}>
                If none selected, shows all.
              </div>
            </div>
          </div>
        </div>

        <div style={{ border: "1px solid #eee", borderRadius: 8, padding: 10 }}>
          <div style={{ fontWeight: 600, marginBottom: 8 }}>Retention & Rotation</div>
          <div style={{ display: "flex", gap: 10, flexWrap: "wrap", alignItems: "center" }}>
            <label style={{ display: "inline-flex", gap: 6, alignItems: "center" }}>
              Retention days
              <input
                type="number"
                min={1}
                max={365}
                value={settings.retentionDays}
                onChange={(e) => setSettings({ ...settings, retentionDays: Number(e.target.value) || 30 })}
                style={{ width: 90 }}
              />
            </label>
            <label style={{ display: "inline-flex", gap: 6, alignItems: "center" }}>
              Max entries
              <input
                type="number"
                min={1000}
                max={2000000}
                value={settings.maxEntries}
                onChange={(e) => setSettings({ ...settings, maxEntries: Number(e.target.value) || 200000 })}
                style={{ width: 140 }}
              />
            </label>
            <label style={{ display: "inline-flex", gap: 6, alignItems: "center" }}>
              <input
                type="checkbox"
                checked={!!settings.captureCustomerTraffic}
                onChange={(e) => setSettings({ ...settings, captureCustomerTraffic: e.target.checked })}
              />
              Capture customer traffic logs
            </label>
            <button onClick={saveSettings} disabled={saving}>
              {saving ? "Saving…" : "Save settings"}
            </button>
          </div>
        </div>
      </div>

      <div style={{ fontFamily: "ui-monospace, SFMono-Regular, Menlo, monospace", fontSize: 12, border: "1px solid #eee", borderRadius: 8, padding: 12, maxHeight: 500, overflow: "auto" }}>
        {logs.map((l, i) => (
          <div key={i}>
            [{l.ts}] {String(l.level).toUpperCase()} [{l.source || "platform-admin"}/{l.category || "audit"}] {l.msg}
          </div>
        ))}
      </div>
    </div>
  );
}

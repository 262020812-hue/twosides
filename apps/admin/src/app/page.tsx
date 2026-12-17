"use client";

import { useEffect, useRef, useState } from "react";

const API_BASE = process.env.NEXT_PUBLIC_API_BASE || "http://localhost:4000";

interface Stats {
  activeUsers: number;
  pendingReports: number;
  activeConversations: number;
  maleQueue: number;
  femaleQueue: number;
}

interface Report {
  id: string;
  createdAt: string;
  status: string;
  category: string;
  description: string | null;
  reporter: { id: string; gender: string };
  targetUser: { id: string; gender: string; reportCount: number };
}

type View = "login" | "dashboard";

export default function AdminDashboard() {
  const [view, setView] = useState<View>("login");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [stats, setStats] = useState<Stats | null>(null);
  const [reports, setReports] = useState<Report[]>([]);
  const [events, setEvents] = useState<any[]>([]);
  const [actions, setActions] = useState<any[]>([]);
  const [me, setMe] = useState<{ email: string; role: string } | null>(null);
  const [banUserId, setBanUserId] = useState("");
  const [banReason, setBanReason] = useState("");
  const [msg, setMsg] = useState<string | null>(null);
  const pollRef = useRef<ReturnType<typeof setInterval> | null>(null);

  const authedFetch = async (path: string, init?: RequestInit) => {
    const res = await fetch(`${API_BASE}${path}`, {
      credentials: "include",
      headers: { "Content-Type": "application/json", ...(init?.headers ?? {}) },
      ...init,
    });
    return res;
  };

  const loadAll = async () => {
    const [s, r, e, a, m] = await Promise.all([
      authedFetch("/api/admin/stats"),
      authedFetch("/api/admin/reports"),
      authedFetch("/api/admin/security-events"),
      authedFetch("/api/admin/moderation"),
      authedFetch("/api/admin/me"),
    ]);
    if (s.ok) setStats(((await s.json()).data ?? null) as Stats);
    if (r.ok) setReports((((await r.json()).data ?? []) as Report[]));
    if (e.ok) setEvents((((await e.json()).data ?? []) as any[]));
    if (a.ok) setActions((((await a.json()).data ?? []) as any[]));
    if (m.ok) setMe(((await m.json()).data ?? null) as any);
  };

  useEffect(() => {
    // Restore session if admin cookie still valid
    authedFetch("/api/admin/me").then(async (r) => {
      if (r.ok) {
        setView("dashboard");
        await loadAll();
      }
    }).catch(() => undefined);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (view === "dashboard") {
      pollRef.current = setInterval(() => { loadAll().catch(() => undefined); }, 5000);
    }
    return () => { if (pollRef.current) clearInterval(pollRef.current); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [view]);

  const login = async (ev: React.FormEvent) => {
    ev.preventDefault();
    setError(null);
    setLoading(true);
    try {
      const res = await fetch(`${API_BASE}/api/admin/login`, {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email, password }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body.error || "Login failed");
      setView("dashboard");
      await loadAll();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Login failed");
    } finally {
      setLoading(false);
    }
  };

  const logout = async () => {
    await authedFetch("/api/admin/logout", { method: "POST" }).catch(() => undefined);
    setView("login");
    setMe(null);
    setStats(null);
    setReports([]);
  };

  const setReportStatus = async (id: string, status: "REVIEWED" | "RESOLVED" | "DISMISSED") => {
    const res = await authedFetch(`/api/admin/reports/${id}`, {
      method: "PATCH",
      body: JSON.stringify({ status }),
    }).catch(() => null);
    if (res?.ok) await loadAll();
  };

  const applyBan = async () => {
    setMsg(null);
    if (!/^[0-9a-f-]{36}$/i.test(banUserId.trim())) {
      setMsg("Enter a valid user UUID.");
      return;
    }
    const res = await authedFetch("/api/admin/bans", {
      method: "POST",
      body: JSON.stringify({ userId: banUserId.trim(), type: "TEMPORARY", durationHours: 24, reason: banReason || "Admin action" }),
    }).catch(() => null);
    setMsg(res?.ok ? "User banned for 24 hours." : "Ban failed (check user id / permissions).");
    if (res?.ok) await loadAll();
  };

  const unban = async (userId: string) => {
    const res = await authedFetch(`/api/admin/bans/${userId}`, { method: "DELETE" }).catch(() => null);
    setMsg(res?.ok ? "Ban lifted." : "Unban failed.");
    if (res?.ok) await loadAll();
  };

  if (view === "login") {
    return (
      <div className="min-h-screen flex items-center justify-center bg-gray-50 p-4">
        <form onSubmit={login} className="bg-white rounded-2xl shadow p-8 w-full max-w-sm">
          <h1 className="text-2xl font-bold text-gray-900 mb-1">TwoSides Admin</h1>
          <p className="text-sm text-gray-500 mb-6">Moderation & operations. Admin-only.</p>
          {error && <div className="mb-4 p-3 bg-red-50 border border-red-200 text-red-700 rounded-lg text-sm">{error}</div>}
          <label className="block text-sm font-medium text-gray-700 mb-1">Email</label>
          <input type="email" required value={email} onChange={(e) => setEmail(e.target.value)} className="w-full px-3 py-2 border border-gray-300 rounded-lg mb-4 focus:outline-none focus:ring-2 focus:ring-indigo-500" placeholder="admin@twosides.example" />
          <label className="block text-sm font-medium text-gray-700 mb-1">Password</label>
          <input type="password" required value={password} onChange={(e) => setPassword(e.target.value)} className="w-full px-3 py-2 border border-gray-300 rounded-lg mb-6 focus:outline-none focus:ring-2 focus:ring-indigo-500" />
          <button type="submit" disabled={loading} className="w-full bg-indigo-600 text-white py-2.5 rounded-lg hover:bg-indigo-700 disabled:opacity-50 font-medium">
            {loading ? "Signing in…" : "Sign in"}
          </button>
        </form>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-gray-50 p-6">
      <div className="max-w-6xl mx-auto">
        <div className="flex items-center justify-between mb-6">
          <div>
            <h1 className="text-3xl font-bold text-gray-900">TwoSides Admin Dashboard</h1>
            {me && <p className="text-sm text-gray-500">{me.email} · {me.role}</p>}
          </div>
          <button onClick={logout} className="px-4 py-2 rounded-lg border border-gray-300 bg-white hover:bg-gray-100 text-sm">Logout</button>
        </div>

        {msg && <div className="mb-4 p-3 bg-indigo-50 border border-indigo-200 text-indigo-800 rounded-lg text-sm">{msg}</div>}

        <div className="grid grid-cols-2 md:grid-cols-5 gap-4 mb-8">
          {[
            ["Active users", stats?.activeUsers],
            ["Male queue", stats?.maleQueue],
            ["Female queue", stats?.femaleQueue],
            ["Active conversations", stats?.activeConversations],
            ["Pending reports", stats?.pendingReports],
          ].map(([label, val]) => (
            <div key={label as string} className="bg-white p-5 rounded-xl shadow-sm border border-gray-100">
              <p className="text-xs text-gray-500 uppercase tracking-wide">{label}</p>
              <p className={`text-2xl font-bold ${label === "Pending reports" ? "text-red-600" : ""}`}>{val ?? "—"}</p>
            </div>
          ))}
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
          <div className="lg:col-span-2 bg-white rounded-xl shadow-sm border border-gray-100">
            <div className="px-6 py-4 border-b border-gray-200 flex items-center justify-between">
              <h2 className="text-lg font-semibold">Reports</h2>
              <span className="text-xs text-gray-400">auto-refresh 5s</span>
            </div>
            <div className="p-4 space-y-3 max-h-[520px] overflow-y-auto">
              {reports.length === 0 ? (
                <p className="text-gray-500 text-sm">No reports.</p>
              ) : reports.map((r) => (
                <div key={r.id} className="p-4 bg-gray-50 rounded-lg border border-gray-100">
                  <div className="flex items-start justify-between gap-3">
                    <div>
                      <p className="font-medium text-gray-900">{r.category} <span className="text-xs text-gray-500">· {r.status}</span></p>
                      <p className="text-sm text-gray-600">{r.description || "(no description)"}</p>
                      <p className="text-xs text-gray-400 mt-1">
                        Reporter {r.reporter.gender} → Target {r.targetUser.gender} (reports: {r.targetUser.reportCount}) · {new Date(r.createdAt).toLocaleString()}
                      </p>
                      <p className="text-[11px] text-gray-300 break-all">target: {r.targetUser.id}</p>
                    </div>
                    <div className="flex flex-col gap-1 shrink-0">
                      <button onClick={() => setReportStatus(r.id, "RESOLVED")} className="text-xs px-2.5 py-1 rounded bg-emerald-600 text-white hover:bg-emerald-700">Resolve</button>
                      <button onClick={() => setReportStatus(r.id, "DISMISSED")} className="text-xs px-2.5 py-1 rounded border border-gray-300 hover:bg-gray-100">Dismiss</button>
                      <button onClick={() => unban(r.targetUser.id)} className="text-xs px-2.5 py-1 rounded border border-gray-300 hover:bg-gray-100">Unban user</button>
                    </div>
                  </div>
                </div>
              ))}
            </div>
          </div>

          <div className="space-y-6">
            <div className="bg-white rounded-xl shadow-sm border border-gray-100 p-5">
              <h3 className="font-semibold mb-3">Ban user (24h)</h3>
              <input value={banUserId} onChange={(e) => setBanUserId(e.target.value)} placeholder="User UUID" className="w-full px-3 py-2 border border-gray-300 rounded-lg mb-2 text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500" />
              <input value={banReason} onChange={(e) => setBanReason(e.target.value)} placeholder="Reason (optional)" className="w-full px-3 py-2 border border-gray-300 rounded-lg mb-3 text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500" />
              <button onClick={applyBan} className="w-full bg-red-600 text-white py-2 rounded-lg hover:bg-red-700 text-sm font-medium">Apply temporary ban</button>
            </div>

            <div className="bg-white rounded-xl shadow-sm border border-gray-100 p-5">
              <h3 className="font-semibold mb-3">Security events</h3>
              <div className="space-y-2 max-h-56 overflow-y-auto text-xs">
                {events.length === 0 ? <p className="text-gray-400">None logged.</p> : events.slice(0, 30).map((e: any) => (
                  <div key={e.id} className="border-b border-gray-50 pb-1.5">
                    <span className="font-medium">{e.type}</span> <span className="text-gray-400">{new Date(e.createdAt).toLocaleString()}</span>
                    {e.ipAddress && <div className="text-gray-400">{e.ipAddress}</div>}
                  </div>
                ))}
              </div>
            </div>

            <div className="bg-white rounded-xl shadow-sm border border-gray-100 p-5">
              <h3 className="font-semibold mb-3">Moderation history</h3>
              <div className="space-y-2 max-h-56 overflow-y-auto text-xs">
                {actions.length === 0 ? <p className="text-gray-400">No actions yet.</p> : actions.slice(0, 30).map((a: any) => (
                  <div key={a.id} className="border-b border-gray-50 pb-1.5">
                    <span className="font-medium">{a.type}</span> <span className="text-gray-400">{new Date(a.createdAt).toLocaleString()}</span>
                    {a.description && <div className="text-gray-500">{a.description}</div>}
                  </div>
                ))}
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

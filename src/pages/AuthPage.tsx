import { useState } from "react";
import { KeyRound, ShieldCheck, Ticket, UserPlus } from "lucide-react";
import type { AuthUser, BootstrapStatus } from "../types/luckyDraw";
import { apiFetch, setMemoryToken } from "../services/api";

interface Props {
  bootstrap: BootstrapStatus;
  onAuthenticated: (user: AuthUser) => void;
  onRefreshBootstrap: () => Promise<void>;
}

type AuthTab = "login" | "register" | "recover" | "claim_admin";

export function AuthPage({ bootstrap, onAuthenticated, onRefreshBootstrap }: Props) {
  const [tab, setTab] = useState<AuthTab>(
    bootstrap.needsSuperAdminSetup ? "claim_admin" : "login"
  );
  const [identifier, setIdentifier] = useState("");
  const [password, setPassword] = useState("");
  const [fullName, setFullName] = useState(bootstrap.needsSuperAdminSetup ? "Zewdneh" : "");
  const [phone, setPhone] = useState(bootstrap.needsSuperAdminSetup ? "0988286610" : "");
  const [email, setEmail] = useState("");
  const [department, setDepartment] = useState("");
  const [bootstrapKey, setBootstrapKey] = useState("");
  const [recoveryCode, setRecoveryCode] = useState("");
  const [recoveryStep, setRecoveryStep] = useState<"request" | "confirm">("request");
  const [newPassword, setNewPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const res = await apiFetch<{ token: string; user: AuthUser }>("/api/auth/login", {
        method: "POST",
        body: JSON.stringify({ identifier, password }),
      });
      setMemoryToken(res.token);
      onAuthenticated(res.user);
    } catch (err: any) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  };

  const handleClaimAdmin = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const res = await apiFetch<{ token: string; user: AuthUser }>("/api/auth/claim-super-admin", {
        method: "POST",
        body: JSON.stringify({ fullName, email, phone, password, bootstrapKey }),
      });
      setMemoryToken(res.token);
      await onRefreshBootstrap();
      onAuthenticated(res.user);
    } catch (err: any) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  };

  const handleRegister = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const res = await apiFetch<{ token: string; user: AuthUser }>("/api/auth/register", {
        method: "POST",
        body: JSON.stringify({ fullName, email, phone, department, password }),
      });
      setMemoryToken(res.token);
      onAuthenticated(res.user);
    } catch (err: any) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  };

  const handleRecoveryRequest = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const res = await apiFetch<{ message: string }>("/api/auth/password-recovery/request", {
        method: "POST",
        body: JSON.stringify({ identifier }),
      });
      setNotice(res.message);
      setRecoveryStep("confirm");
    } catch (err: any) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  };

  const handleRecoveryConfirm = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const res = await apiFetch<{ message: string }>("/api/auth/password-recovery/confirm", {
        method: "POST",
        body: JSON.stringify({ identifier, code: recoveryCode, newPassword }),
      });
      setNotice(res.message);
      setRecoveryStep("request");
      setTab("login");
    } catch (err: any) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="min-h-screen bg-[#070D1A] text-slate-100 flex flex-col justify-center px-4 py-10">
      <div className="mx-auto w-full max-w-5xl grid gap-8 lg:grid-cols-12 items-stretch">
        {/* Left Brand Panel */}
        <div className="lg:col-span-5 rounded-2xl border border-slate-800 bg-[#0B1325] p-8 flex flex-col justify-between">
          <div>
            <div className="flex items-center gap-3">
              <div className="flex h-11 w-11 items-center justify-center rounded-xl bg-amber-400/15 border border-amber-400/30 text-amber-300">
                <Ticket className="h-6 w-6" />
              </div>
              <div>
                <h1 className="font-display text-xl font-extrabold text-white tracking-tight">
                  Digaf Staff Lucky Draw
                </h1>
                <p className="text-xs text-slate-400">Standalone Reward &amp; Draw Platform</p>
              </div>
            </div>

            <h2 className="mt-8 font-display text-3xl font-bold text-white leading-tight [text-wrap:balance]">
              Transparent draws backed by verified payments.
            </h2>
            <p className="mt-4 text-sm leading-relaxed text-slate-300">
              Independent staff authentication, Telebirr payment verification via Verify.et,
              backend-calculated prize pools, and cryptographically fair live draws.
            </p>
          </div>

          <div className="mt-8 space-y-3 border-t border-slate-800 pt-6 text-xs text-slate-300">
            <div className="flex items-center justify-between">
              <span className="text-slate-400">Telebirr Recipient</span>
              <span className="font-semibold text-white">Zewdneh · 0988286610</span>
            </div>
            <div className="flex items-center justify-between">
              <span className="text-slate-400">Standard Entry</span>
              <span className="font-mono font-semibold text-amber-300">20.00 ETB</span>
            </div>
            <div className="flex items-center justify-between">
              <span className="text-slate-400">Database Isolation</span>
              <span className="font-mono text-slate-200">lucky_draw.* schema</span>
            </div>
          </div>
        </div>

        {/* Right Auth Panel */}
        <div className="lg:col-span-7 rounded-2xl border border-slate-800 bg-[#0B1325] p-8">
          {!bootstrap.dbConfigured && (
            <div className="mb-6 rounded-xl border border-amber-500/40 bg-amber-500/10 p-4 text-xs text-amber-200">
              <p className="font-semibold">Neon DATABASE_URL not configured yet</p>
              <p className="mt-1 text-amber-200/80">
                Add <span className="font-mono">DATABASE_URL</span> in Vercel Environment Variables to initialize the isolated <span className="font-mono">lucky_draw</span> schema.
              </p>
            </div>
          )}

          {bootstrap.dbError && (
            <div className="mb-6 rounded-xl border border-rose-500/40 bg-rose-500/10 p-4 text-xs text-rose-200">
              Database status: {bootstrap.dbError}
            </div>
          )}

          <div className="flex flex-wrap gap-2 border-b border-slate-800 pb-4">
            {bootstrap.needsSuperAdminSetup && (
              <button
                onClick={() => { setTab("claim_admin"); setError(null); }}
                className={`rounded-lg px-3.5 py-2 text-xs font-semibold transition whitespace-nowrap ${
                  tab === "claim_admin" ? "bg-amber-400 text-[#070D1A]" : "bg-[#111D36] text-slate-300 hover:text-white"
                }`}
              >
                Setup Super Admin
              </button>
            )}
            <button
              onClick={() => { setTab("login"); setError(null); }}
              className={`rounded-lg px-3.5 py-2 text-xs font-semibold transition whitespace-nowrap ${
                tab === "login" ? "bg-amber-400 text-[#070D1A]" : "bg-[#111D36] text-slate-300 hover:text-white"
              }`}
            >
              Sign In
            </button>
            {bootstrap.allowStaffSelfSignup && (
              <button
                onClick={() => { setTab("register"); setError(null); }}
                className={`rounded-lg px-3.5 py-2 text-xs font-semibold transition whitespace-nowrap ${
                  tab === "register" ? "bg-amber-400 text-[#070D1A]" : "bg-[#111D36] text-slate-300 hover:text-white"
                }`}
              >
                Staff Sign Up
              </button>
            )}
            <button
              onClick={() => { setTab("recover"); setError(null); }}
              className={`rounded-lg px-3.5 py-2 text-xs font-semibold transition whitespace-nowrap ${
                tab === "recover" ? "bg-amber-400 text-[#070D1A]" : "bg-[#111D36] text-slate-300 hover:text-white"
              }`}
            >
              Password Recovery
            </button>
          </div>

          {error && (
            <div className="mt-5 rounded-xl border border-rose-500/40 bg-rose-500/10 px-4 py-3 text-sm text-rose-200">
              {error}
            </div>
          )}
          {notice && (
            <div className="mt-5 rounded-xl border border-emerald-500/40 bg-emerald-500/10 px-4 py-3 text-sm text-emerald-200">
              {notice}
            </div>
          )}

          {tab === "claim_admin" && (
            <form onSubmit={handleClaimAdmin} className="mt-6 space-y-4">
              <div className="flex items-center gap-2 text-amber-300 text-sm font-semibold">
                <ShieldCheck className="h-4 w-4" />
                <span>Claim Sole Super Admin Account (Zewdneh)</span>
              </div>
              <div className="grid gap-4 sm:grid-cols-2">
                <div>
                  <label className="block text-xs font-medium text-slate-300 mb-1.5">Full Name</label>
                  <input
                    type="text"
                    required
                    value={fullName}
                    onChange={(e) => setFullName(e.target.value)}
                    className="w-full rounded-lg border border-slate-700 bg-[#070D1A] px-3.5 py-2.5 text-sm text-white focus:border-amber-400 focus:outline-none"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-300 mb-1.5">Phone Number</label>
                  <input
                    type="text"
                    required
                    value={phone}
                    onChange={(e) => setPhone(e.target.value)}
                    placeholder="0988286610"
                    className="w-full rounded-lg border border-slate-700 bg-[#070D1A] px-3.5 py-2.5 text-sm font-mono text-white focus:border-amber-400 focus:outline-none"
                  />
                </div>
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-300 mb-1.5">Email (Optional)</label>
                <input
                  type="email"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="zewdneh@company.com"
                  className="w-full rounded-lg border border-slate-700 bg-[#070D1A] px-3.5 py-2.5 text-sm text-white focus:border-amber-400 focus:outline-none"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-300 mb-1.5">Strong Password (min 8 chars)</label>
                <input
                  type="password"
                  required
                  minLength={8}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  className="w-full rounded-lg border border-slate-700 bg-[#070D1A] px-3.5 py-2.5 text-sm text-white focus:border-amber-400 focus:outline-none"
                />
              </div>
              {bootstrap.bootstrapKeyRequired && (
                <div>
                  <label className="block text-xs font-medium text-slate-300 mb-1.5">Super Admin Bootstrap Key</label>
                  <input
                    type="password"
                    required
                    value={bootstrapKey}
                    onChange={(e) => setBootstrapKey(e.target.value)}
                    className="w-full rounded-lg border border-slate-700 bg-[#070D1A] px-3.5 py-2.5 text-sm font-mono text-white focus:border-amber-400 focus:outline-none"
                  />
                </div>
              )}
              <button
                type="submit"
                disabled={busy || !bootstrap.dbConfigured}
                className="w-full rounded-xl bg-amber-400 py-3 text-sm font-bold text-[#070D1A] transition hover:bg-amber-300 disabled:opacity-50"
              >
                {busy ? "Initializing Super Admin..." : "Create Super Admin Account"}
              </button>
            </form>
          )}

          {tab === "login" && (
            <form onSubmit={handleLogin} className="mt-6 space-y-4">
              <div>
                <label className="block text-xs font-medium text-slate-300 mb-1.5">Phone Number or Email</label>
                <input
                  type="text"
                  required
                  value={identifier}
                  onChange={(e) => setIdentifier(e.target.value)}
                  placeholder="09xxxxxxxx or email"
                  className="w-full rounded-lg border border-slate-700 bg-[#070D1A] px-3.5 py-2.5 text-sm text-white focus:border-amber-400 focus:outline-none"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-300 mb-1.5">Password</label>
                <input
                  type="password"
                  required
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  className="w-full rounded-lg border border-slate-700 bg-[#070D1A] px-3.5 py-2.5 text-sm text-white focus:border-amber-400 focus:outline-none"
                />
              </div>
              <button
                type="submit"
                disabled={busy}
                className="w-full rounded-xl bg-amber-400 py-3 text-sm font-bold text-[#070D1A] transition hover:bg-amber-300 disabled:opacity-50"
              >
                {busy ? "Signing In..." : "Sign In"}
              </button>
            </form>
          )}

          {tab === "register" && (
            <form onSubmit={handleRegister} className="mt-6 space-y-4">
              <div className="flex items-center gap-2 text-amber-300 text-sm font-semibold">
                <UserPlus className="h-4 w-4" />
                <span>Create Staff Account</span>
              </div>
              <div className="grid gap-4 sm:grid-cols-2">
                <div>
                  <label className="block text-xs font-medium text-slate-300 mb-1.5">Full Name</label>
                  <input
                    type="text"
                    required
                    value={fullName}
                    onChange={(e) => setFullName(e.target.value)}
                    className="w-full rounded-lg border border-slate-700 bg-[#070D1A] px-3.5 py-2.5 text-sm text-white focus:border-amber-400 focus:outline-none"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-300 mb-1.5">Phone Number</label>
                  <input
                    type="text"
                    required
                    value={phone}
                    onChange={(e) => setPhone(e.target.value)}
                    placeholder="09xxxxxxxx"
                    className="w-full rounded-lg border border-slate-700 bg-[#070D1A] px-3.5 py-2.5 text-sm font-mono text-white focus:border-amber-400 focus:outline-none"
                  />
                </div>
              </div>
              <div className="grid gap-4 sm:grid-cols-2">
                <div>
                  <label className="block text-xs font-medium text-slate-300 mb-1.5">Department</label>
                  <input
                    type="text"
                    value={department}
                    onChange={(e) => setDepartment(e.target.value)}
                    placeholder="Operations / Sales"
                    className="w-full rounded-lg border border-slate-700 bg-[#070D1A] px-3.5 py-2.5 text-sm text-white focus:border-amber-400 focus:outline-none"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-300 mb-1.5">Email (Optional)</label>
                  <input
                    type="email"
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    className="w-full rounded-lg border border-slate-700 bg-[#070D1A] px-3.5 py-2.5 text-sm text-white focus:border-amber-400 focus:outline-none"
                  />
                </div>
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-300 mb-1.5">Password (min 8 chars)</label>
                <input
                  type="password"
                  required
                  minLength={8}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  className="w-full rounded-lg border border-slate-700 bg-[#070D1A] px-3.5 py-2.5 text-sm text-white focus:border-amber-400 focus:outline-none"
                />
              </div>
              <button
                type="submit"
                disabled={busy}
                className="w-full rounded-xl bg-amber-400 py-3 text-sm font-bold text-[#070D1A] transition hover:bg-amber-300 disabled:opacity-50"
              >
                {busy ? "Creating Account..." : "Register Staff Account"}
              </button>
            </form>
          )}

          {tab === "recover" && (
            <div className="mt-6 space-y-4">
              <div className="flex items-center gap-2 text-amber-300 text-sm font-semibold">
                <KeyRound className="h-4 w-4" />
                <span>Password Recovery (Telegram Alert Verification)</span>
              </div>
              {recoveryStep === "request" ? (
                <form onSubmit={handleRecoveryRequest} className="space-y-4">
                  <p className="text-xs text-slate-400">
                    Submitting your account sends a time-limited 6-digit recovery code to Super Admin Zewdneh&apos;s Telegram alert channel.
                  </p>
                  <div>
                    <label className="block text-xs font-medium text-slate-300 mb-1.5">Phone Number or Email</label>
                    <input
                      type="text"
                      required
                      value={identifier}
                      onChange={(e) => setIdentifier(e.target.value)}
                      className="w-full rounded-lg border border-slate-700 bg-[#070D1A] px-3.5 py-2.5 text-sm text-white focus:border-amber-400 focus:outline-none"
                    />
                  </div>
                  <button
                    type="submit"
                    disabled={busy}
                    className="w-full rounded-xl bg-amber-400 py-3 text-sm font-bold text-[#070D1A] transition hover:bg-amber-300 disabled:opacity-50"
                  >
                    {busy ? "Sending Telegram Alert..." : "Request Recovery Code"}
                  </button>
                </form>
              ) : (
                <form onSubmit={handleRecoveryConfirm} className="space-y-4">
                  <div>
                    <label className="block text-xs font-medium text-slate-300 mb-1.5">6-Digit Telegram Code</label>
                    <input
                      type="text"
                      required
                      value={recoveryCode}
                      onChange={(e) => setRecoveryCode(e.target.value)}
                      placeholder="123456"
                      className="w-full rounded-lg border border-slate-700 bg-[#070D1A] px-3.5 py-2.5 text-sm font-mono text-white focus:border-amber-400 focus:outline-none"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-slate-300 mb-1.5">New Password (min 8 chars)</label>
                    <input
                      type="password"
                      required
                      minLength={8}
                      value={newPassword}
                      onChange={(e) => setNewPassword(e.target.value)}
                      className="w-full rounded-lg border border-slate-700 bg-[#070D1A] px-3.5 py-2.5 text-sm text-white focus:border-amber-400 focus:outline-none"
                    />
                  </div>
                  <button
                    type="submit"
                    disabled={busy}
                    className="w-full rounded-xl bg-amber-400 py-3 text-sm font-bold text-[#070D1A] transition hover:bg-amber-300 disabled:opacity-50"
                  >
                    {busy ? "Updating Password..." : "Confirm Password Reset"}
                  </button>
                </form>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

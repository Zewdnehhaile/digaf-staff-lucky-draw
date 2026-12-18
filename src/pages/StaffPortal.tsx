import { useEffect, useState } from "react";
import { RefreshCw, Send, ShieldAlert, Ticket, Trophy, LogOut } from "lucide-react";
import type { AuthUser } from "../types/luckyDraw";
import { apiFetch } from "../services/api";

interface Props {
  user: AuthUser;
  onLogout: () => void;
}

export function StaffPortal({ user, onLogout }: Props) {
  const [section, setSection] = useState<"draws" | "history" | "winners">("draws");
  const [data, setData] = useState<any>(null);
  const [loading, setLoading] = useState(true);
  const [txInputs, setTxInputs] = useState<Record<string, string>>({});
  const [busyId, setBusyId] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{ type: "ok" | "err"; text: string } | null>(null);

  const loadOverview = async () => {
    setLoading(true);
    try {
      const res = await apiFetch("/api/staff/overview");
      setData(res);
    } catch (err: any) {
      setFeedback({ type: "err", text: err.message });
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadOverview();
  }, []);

  const submitPayment = async (eventId: string) => {
    const tx = (txInputs[eventId] || "").trim();
    if (!tx) {
      setFeedback({ type: "err", text: "Enter your Telebirr transaction number first." });
      return;
    }
    setBusyId(eventId);
    setFeedback(null);
    try {
      const res = await apiFetch<{ status: string; reason?: string }>("/api/payments/submit", {
        method: "POST",
        body: JSON.stringify({ eventId, transactionNumber: tx }),
      });
      if (res.status === "verified") {
        setFeedback({ type: "ok", text: "Telebirr payment verified via Verify.et and your lucky draw ticket is now active." });
        setTxInputs((prev) => ({ ...prev, [eventId]: "" }));
      } else {
        setFeedback({
          type: res.status === "pending" ? "ok" : "err",
          text: `Verification status: ${res.status}. ${res.reason || ""}`,
        });
      }
      await loadOverview();
    } catch (err: any) {
      setFeedback({ type: "err", text: err.message });
    } finally {
      setBusyId(null);
    }
  };

  const enterDemo = async (eventId: string) => {
    setBusyId(eventId);
    setFeedback(null);
    try {
      await apiFetch(`/api/events/${eventId}/demo-enter`, { method: "POST" });
      setFeedback({ type: "ok", text: "You are entered into the Free Demonstration Draw." });
      await loadOverview();
    } catch (err: any) {
      setFeedback({ type: "err", text: err.message });
    } finally {
      setBusyId(null);
    }
  };

  const recheckPayment = async (paymentId: string) => {
    setBusyId(paymentId);
    setFeedback(null);
    try {
      const res = await apiFetch<{ status: string; reason?: string }>(`/api/payments/${paymentId}/recheck`, {
        method: "POST",
      });
      setFeedback({
        type: res.status === "verified" ? "ok" : "err",
        text: `Verify.et recheck returned "${res.status}". ${res.reason || ""}`,
      });
      await loadOverview();
    } catch (err: any) {
      setFeedback({ type: "err", text: err.message });
    } finally {
      setBusyId(null);
    }
  };

  const telebirr = data?.telebirrConfig || {
    provider: "Telebirr",
    accountHolder: "Zewdneh",
    phoneNumber: "0988286610",
    defaultEntryPriceEtb: 20,
  };

  return (
    <div className="min-h-screen bg-[#070D1A] text-slate-100">
      {/* Top 3-zone bar */}
      <header className="border-b border-slate-800 bg-[#0B1325]">
        <div className="mx-auto flex max-w-6xl items-center justify-between gap-8 px-6 py-4">
          <span className="font-display text-lg font-extrabold text-white whitespace-nowrap shrink-0">
            Digaf Staff Lucky Draw
          </span>

          <nav className="hidden md:flex items-center gap-6 text-sm font-medium text-slate-300">
            <button
              onClick={() => setSection("draws")}
              className={`whitespace-nowrap transition ${section === "draws" ? "text-amber-300" : "hover:text-white"}`}
            >
              Active Draws
            </button>
            <button
              onClick={() => setSection("history")}
              className={`whitespace-nowrap transition ${section === "history" ? "text-amber-300" : "hover:text-white"}`}
            >
              My Payments &amp; Tickets
            </button>
            <button
              onClick={() => setSection("winners")}
              className={`whitespace-nowrap transition ${section === "winners" ? "text-amber-300" : "hover:text-white"}`}
            >
              Published Winners
            </button>
          </nav>

          <button
            onClick={onLogout}
            className="inline-flex items-center gap-2 rounded-lg border border-slate-700 bg-[#111D36] px-3.5 py-2 text-xs font-semibold text-slate-200 hover:border-amber-400/50 whitespace-nowrap shrink-0"
          >
            <LogOut className="h-3.5 w-3.5" />
            Sign Out
          </button>
        </div>

        {/* Mobile tabs */}
        <div className="flex md:hidden border-t border-slate-800 px-4 py-2 gap-3 overflow-x-auto text-xs font-semibold">
          <button onClick={() => setSection("draws")} className={section === "draws" ? "text-amber-300 whitespace-nowrap" : "text-slate-400 whitespace-nowrap"}>
            Active Draws
          </button>
          <button onClick={() => setSection("history")} className={section === "history" ? "text-amber-300 whitespace-nowrap" : "text-slate-400 whitespace-nowrap"}>
            My Payments &amp; Tickets
          </button>
          <button onClick={() => setSection("winners")} className={section === "winners" ? "text-amber-300 whitespace-nowrap" : "text-slate-400 whitespace-nowrap"}>
            Published Winners
          </button>
        </div>
      </header>

      <main className="mx-auto max-w-6xl px-6 py-8 space-y-8">
        {/* Welcome + Telebirr Instructions */}
        <div className="grid gap-6 lg:grid-cols-12">
          <div className="lg:col-span-7 rounded-2xl border border-slate-800 bg-[#0B1325] p-6">
            <p className="text-xs text-slate-400">
              {user.fullName} · {user.phone} {user.department ? `· ${user.department}` : ""}
            </p>
            <h1 className="mt-1 font-display text-2xl font-bold text-white">Staff Participation Portal</h1>
            <p className="mt-2 text-sm text-slate-300">
              Submit verified Telebirr transaction references to receive draw tickets on authorized events, or test the platform in Free Demonstration Mode.
            </p>
            {data && !data.complianceApproved && (
              <div className="mt-4 flex items-start gap-3 rounded-xl border border-amber-500/40 bg-amber-500/10 p-3.5 text-xs text-amber-200">
                <ShieldAlert className="h-4 w-4 shrink-0 mt-0.5" />
                <span>
                  Paid draws are disabled until Super Admin documents Ethiopian regulatory authorization. Free Demonstration Mode events remain available for testing.
                </span>
              </div>
            )}
          </div>

          <div className="lg:col-span-5 rounded-2xl border border-amber-400/30 bg-[#0D172B] p-6">
            <p className="text-xs font-semibold uppercase tracking-wider text-amber-300">
              Official Telebirr Payment Destination
            </p>
            <div className="mt-4 space-y-2.5 text-sm">
              <div className="flex justify-between">
                <span className="text-slate-400">Provider</span>
                <span className="font-semibold text-white">{telebirr.provider}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-400">Account Holder</span>
                <span className="font-semibold text-white">{telebirr.accountHolder}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-400">Phone Number</span>
                <span className="font-mono font-bold text-amber-300">{telebirr.phoneNumber}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-400">Standard Entry Price</span>
                <span className="font-mono font-bold text-white">{Number(telebirr.defaultEntryPriceEtb).toFixed(2)} ETB</span>
              </div>
            </div>
            <p className="mt-4 border-t border-slate-800 pt-3 text-xs text-slate-400">
              Each paid entry requires a unique, verified {Number(telebirr.defaultEntryPriceEtb)} ETB Telebirr transfer confirmed automatically via Verify.et.
            </p>
          </div>
        </div>

        {feedback && (
          <div
            className={`rounded-xl border px-4 py-3 text-sm ${
              feedback.type === "ok"
                ? "border-emerald-500/40 bg-emerald-500/10 text-emerald-200"
                : "border-rose-500/40 bg-rose-500/10 text-rose-200"
            }`}
          >
            {feedback.text}
          </div>
        )}

        {loading && !data ? (
          <div className="rounded-2xl border border-slate-800 bg-[#0B1325] p-12 text-center text-sm text-slate-400">
            Loading draw portal...
          </div>
        ) : section === "draws" ? (
          <section className="space-y-4">
            <div className="flex items-center justify-between">
              <h2 className="font-display text-lg font-bold text-white">Open &amp; Upcoming Draw Events</h2>
              <button
                onClick={loadOverview}
                className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-300 hover:text-white"
              >
                <RefreshCw className="h-3.5 w-3.5" />
                Refresh
              </button>
            </div>

            {data?.events?.length === 0 ? (
              <div className="rounded-2xl border border-slate-800 bg-[#0B1325] p-10 text-center text-sm text-slate-400">
                No active lucky draw events are open right now.
              </div>
            ) : (
              <div className="grid gap-5 md:grid-cols-2">
                {data?.events?.map((ev: any) => {
                  const isPaid = ev.mode === "paid";
                  const canEnterPaid = isPaid && ev.status === "open" && data.complianceApproved;
                  const canEnterDemo = !isPaid && ev.status === "open";
                  return (
                    <div key={ev.id} className="rounded-2xl border border-slate-800 bg-[#0B1325] p-6 flex flex-col justify-between gap-5">
                      <div>
                        <p className="text-xs text-amber-300">
                          {isPaid ? "Authorized Paid Draw" : "Free Demonstration Mode"} · Status: {ev.status} · {ev.total_entries} Entries
                        </p>
                        <h3 className="mt-1 font-display text-xl font-bold text-white">{ev.title}</h3>
                        {ev.description && <p className="mt-2 text-sm text-slate-300">{ev.description}</p>}

                        <div className="mt-4 grid grid-cols-2 gap-3 border-t border-slate-800 pt-4 text-xs">
                          <div>
                            <span className="text-slate-400">Entry Price</span>
                            <p className="font-mono font-semibold text-white">
                              {isPaid ? `${ev.entry_price_etb.toFixed(2)} ETB` : "FREE (Demo)"}
                            </p>
                          </div>
                          <div>
                            <span className="text-slate-400">Deadline</span>
                            <p className="font-mono text-slate-200">
                              {new Date(ev.participation_deadline).toLocaleDateString()}
                            </p>
                          </div>
                        </div>

                        {ev.prizes?.length > 0 && (
                          <div className="mt-4 border-t border-slate-800 pt-3 space-y-1 text-xs">
                            <p className="font-semibold text-slate-300">Configured Prizes</p>
                            {ev.prizes.map((p: any) => (
                              <div key={p.id} className="flex justify-between text-slate-400">
                                <span>#{p.rank} · {p.title} ({p.prize_type})</span>
                                <span className="font-mono text-amber-300">
                                  {p.allocation_mode === "percentage"
                                    ? `${p.percentage_share}% of Pool`
                                    : `${Number(p.fixed_amount_etb).toLocaleString()} ETB`}
                                </span>
                              </div>
                            ))}
                          </div>
                        )}
                      </div>

                      {canEnterPaid && (
                        <div className="space-y-2 border-t border-slate-800 pt-4">
                          <label className="block text-xs font-medium text-slate-300">
                            Telebirr Transaction Number ({ev.entry_price_etb} ETB to {telebirr.phoneNumber})
                          </label>
                          <div className="flex gap-2">
                            <input
                              type="text"
                              value={txInputs[ev.id] || ""}
                              onChange={(e) => setTxInputs((prev) => ({ ...prev, [ev.id]: e.target.value }))}
                              placeholder="e.g. BLH84K92X1"
                              className="flex-1 rounded-lg border border-slate-700 bg-[#070D1A] px-3 py-2 text-sm font-mono text-white focus:border-amber-400 focus:outline-none"
                            />
                            <button
                              onClick={() => submitPayment(ev.id)}
                              disabled={busyId === ev.id}
                              className="inline-flex items-center gap-1.5 rounded-lg bg-amber-400 px-4 py-2 text-xs font-bold text-[#070D1A] hover:bg-amber-300 disabled:opacity-50 whitespace-nowrap"
                            >
                              <Send className="h-3.5 w-3.5" />
                              {busyId === ev.id ? "Verifying..." : "Verify & Enter"}
                            </button>
                          </div>
                        </div>
                      )}

                      {isPaid && ev.status === "open" && !data.complianceApproved && (
                        <p className="border-t border-slate-800 pt-3 text-xs text-amber-300">
                          Paid entry locked pending regulatory compliance approval.
                        </p>
                      )}

                      {canEnterDemo && (
                        <button
                          onClick={() => enterDemo(ev.id)}
                          disabled={busyId === ev.id}
                          className="inline-flex w-full items-center justify-center gap-2 rounded-xl bg-amber-400 py-2.5 text-xs font-bold text-[#070D1A] hover:bg-amber-300 disabled:opacity-50"
                        >
                          <Ticket className="h-4 w-4" />
                          {busyId === ev.id ? "Enrolling..." : "Join Free Demonstration Draw"}
                        </button>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </section>
        ) : section === "history" ? (
          <section className="space-y-8">
            <div>
              <h2 className="mb-4 font-display text-lg font-bold text-white">My Draw Tickets</h2>
              <div className="overflow-x-auto rounded-2xl border border-slate-800 bg-[#0B1325]">
                <table className="w-full text-left text-sm">
                  <thead className="border-b border-slate-800 text-xs text-slate-400">
                    <tr>
                      <th className="px-4 py-3">Ticket Code</th>
                      <th className="px-4 py-3">Event</th>
                      <th className="px-4 py-3">Mode</th>
                      <th className="px-4 py-3">Status</th>
                      <th className="px-4 py-3">Issued</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800/70">
                    {data?.myEntries?.length === 0 ? (
                      <tr><td colSpan={5} className="px-4 py-8 text-center text-slate-400">No draw tickets yet.</td></tr>
                    ) : (
                      data?.myEntries?.map((en: any) => (
                        <tr key={en.id}>
                          <td className="px-4 py-3 font-mono font-semibold text-amber-300">{en.entry_code}</td>
                          <td className="px-4 py-3 text-white">{en.event_title}</td>
                          <td className="px-4 py-3 text-slate-300">{en.is_demo ? "Free Demo" : "Verified Paid"}</td>
                          <td className="px-4 py-3 text-slate-300">{en.event_status}</td>
                          <td className="px-4 py-3 font-mono text-xs text-slate-400">{new Date(en.created_at).toLocaleString()}</td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            </div>

            <div>
              <h2 className="mb-4 font-display text-lg font-bold text-white">My Telebirr Payment Submissions</h2>
              <div className="overflow-x-auto rounded-2xl border border-slate-800 bg-[#0B1325]">
                <table className="w-full text-left text-sm">
                  <thead className="border-b border-slate-800 text-xs text-slate-400">
                    <tr>
                      <th className="px-4 py-3">Transaction Ref</th>
                      <th className="px-4 py-3">Event</th>
                      <th className="px-4 py-3 text-right">Amount</th>
                      <th className="px-4 py-3">Status</th>
                      <th className="px-4 py-3">Details</th>
                      <th className="px-4 py-3 text-right">Action</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800/70">
                    {data?.myPayments?.length === 0 ? (
                      <tr><td colSpan={6} className="px-4 py-8 text-center text-slate-400">No Telebirr payments submitted.</td></tr>
                    ) : (
                      data?.myPayments?.map((p: any) => (
                        <tr key={p.id}>
                          <td className="px-4 py-3 font-mono text-white">{p.transaction_number}</td>
                          <td className="px-4 py-3 text-slate-300">{p.event_title}</td>
                          <td className="px-4 py-3 text-right font-mono text-slate-200">
                            {Number(p.verified_amount_etb || p.expected_amount_etb).toFixed(2)} ETB
                          </td>
                          <td className={`px-4 py-3 font-semibold ${
                            p.status === "verified" ? "text-emerald-400" :
                            p.status === "pending" ? "text-amber-300" : "text-rose-400"
                          }`}>
                            {p.status}
                          </td>
                          <td className="px-4 py-3 text-xs text-slate-400">{p.failure_reason || p.recipient_info || "—"}</td>
                          <td className="px-4 py-3 text-right">
                            {(p.status === "pending" || p.status === "not_found" || p.status === "failed") && (
                              <button
                                onClick={() => recheckPayment(p.id)}
                                disabled={busyId === p.id}
                                className="rounded-lg border border-slate-700 px-3 py-1.5 text-xs font-medium text-slate-200 hover:border-amber-400"
                              >
                                {busyId === p.id ? "Checking..." : "Recheck"}
                              </button>
                            )}
                          </td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          </section>
        ) : (
          <section>
            <h2 className="mb-4 flex items-center gap-2 font-display text-lg font-bold text-white">
              <Trophy className="h-5 w-5 text-amber-300" />
              Published Draw Winners
            </h2>
            <div className="overflow-x-auto rounded-2xl border border-slate-800 bg-[#0B1325]">
              <table className="w-full text-left text-sm">
                <thead className="border-b border-slate-800 text-xs text-slate-400">
                  <tr>
                    <th className="px-4 py-3">Event</th>
                    <th className="px-4 py-3">Rank</th>
                    <th className="px-4 py-3">Winner</th>
                    <th className="px-4 py-3">Ticket</th>
                    <th className="px-4 py-3">Prize</th>
                    <th className="px-4 py-3 text-right">Amount</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/70">
                  {data?.publishedWinners?.length === 0 ? (
                    <tr><td colSpan={6} className="px-4 py-8 text-center text-slate-400">No published draw results yet.</td></tr>
                  ) : (
                    data?.publishedWinners?.map((w: any) => (
                      <tr key={w.id}>
                        <td className="px-4 py-3 text-white">{w.event_title}</td>
                        <td className="px-4 py-3 font-mono text-amber-300">#{w.rank}</td>
                        <td className="px-4 py-3 font-semibold text-white">{w.participant_name}</td>
                        <td className="px-4 py-3 font-mono text-slate-300">{w.entry_code}</td>
                        <td className="px-4 py-3 text-slate-300">{w.prize_title} · {w.prize_type}</td>
                        <td className="px-4 py-3 text-right font-mono text-emerald-400">
                          {Number(w.awarded_amount_etb || 0).toLocaleString()} ETB
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </section>
        )}
      </main>
    </div>
  );
}

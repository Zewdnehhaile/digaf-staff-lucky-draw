import { useEffect, useState } from "react";
import {
  Activity,
  Award,
  BarChart3,
  CreditCard,
  Database,
  Download,
  FileSpreadsheet,
  LayoutDashboard,
  Lock,
  LogOut,
  Play,
  Plus,
  RefreshCw,
  Settings,
  ShieldCheck,
  Sparkles,
  Users,
} from "lucide-react";
import type { AuthUser, ExecutedDrawResult, PrizeConfig } from "../types/luckyDraw";
import { apiFetch } from "../services/api";
import { DrawPresentationModal } from "../components/DrawPresentationModal";
import { exportRowsToExcel, exportRowsToPdf } from "../utils/exportReports";

interface Props {
  user: AuthUser;
  onLogout: () => void;
}

type AdminSection =
  | "overview"
  | "events"
  | "payments"
  | "compliance"
  | "users"
  | "reports"
  | "backups";

const PRIZE_TYPE_PRESETS = [
  "Cash prize",
  "One-week transportation allowance",
  "Snacks / እርትብ",
  "Mobile package",
  "Other gift",
];

function defaultPrizes(count: number): PrizeConfig[] {
  const presets = [
    { title: "1st Place Grand Cash Prize", prizeType: "Cash prize", fixedAmountEtb: 100 },
    { title: "One-week transportation allowance", prizeType: "One-week transportation allowance", fixedAmountEtb: 50 },
    { title: "Snacks / እርትብ & Mobile Package", prizeType: "Snacks / እርትብ", fixedAmountEtb: 30 },
  ];
  return Array.from({ length: count }, (_, idx) => ({
    rank: idx + 1,
    title: presets[idx]?.title || `Winner #${idx + 1} Prize`,
    prizeType: presets[idx]?.prizeType || "Cash prize",
    allocationMode: "fixed" as const,
    fixedAmountEtb: presets[idx]?.fixedAmountEtb || 20,
    percentageShare: idx === 0 ? 50 : idx === 1 ? 30 : 20,
  }));
}

export function SuperAdminDashboard({ user, onLogout }: Props) {
  const [section, setSection] = useState<AdminSection>("overview");
  const [dashboard, setDashboard] = useState<any>(null);
  const [events, setEvents] = useState<any[]>([]);
  const [payments, setPayments] = useState<any[]>([]);
  const [compliance, setCompliance] = useState<any>(null);
  const [usersList, setUsersList] = useState<any[]>([]);
  const [reports, setReports] = useState<any>(null);
  const [auditLogs, setAuditLogs] = useState<any[]>([]);
  const [backups, setBackups] = useState<any>(null);
  const [settingsData, setSettingsData] = useState<any>(null);

  const [loading, setLoading] = useState(false);
  const [feedback, setFeedback] = useState<{ type: "ok" | "err"; text: string } | null>(null);
  const [activeDrawModal, setActiveDrawModal] = useState<ExecutedDrawResult | null>(null);

  // Create Event Form State
  const [evTitle, setEvTitle] = useState("");
  const [evDesc, setEvDesc] = useState("");
  const [evMode, setEvMode] = useState<"demo" | "paid">("demo");
  const [evStatus, setEvStatus] = useState<"draft" | "open">("open");
  const [evDeadline, setEvDeadline] = useState(
    new Date(Date.now() + 7 * 86400_000).toISOString().slice(0, 16)
  );
  const [evPrice, setEvPrice] = useState(20);
  const [evMaxWinners, setEvMaxWinners] = useState(3);
  const [evDeduction, setEvDeduction] = useState(10);
  const [evRepeat, setEvRepeat] = useState(false);
  const [evPrizes, setEvPrizes] = useState<PrizeConfig[]>(() => defaultPrizes(3));

  // Deduction inline editor state
  const [deductionDrafts, setDeductionDrafts] = useState<Record<string, { pct: string; reason: string }>>({});

  // Compliance form
  const [compAuth, setCompAuth] = useState("National Lottery Administration of Ethiopia");
  const [compPermit, setCompPermit] = useState("");
  const [compIssued, setCompIssued] = useState(new Date().toISOString().slice(0, 10));
  const [compExpiry, setCompExpiry] = useState("");
  const [compRef, setCompRef] = useState("");
  const [compNotes, setCompNotes] = useState("");
  const [compApproveNow, setCompApproveNow] = useState(true);

  // Create Staff form
  const [newStaffName, setNewStaffName] = useState("");
  const [newStaffPhone, setNewStaffPhone] = useState("");
  const [newStaffEmail, setNewStaffEmail] = useState("");
  const [newStaffDept, setNewStaffDept] = useState("");
  const [newStaffPassword, setNewStaffPassword] = useState("");

  // Reports sub-tab
  const [reportTab, setReportTab] = useState<
    "participants" | "payments" | "financials" | "winners" | "events" | "audit"
  >("participants");

  // Settings & Restore state
  const [cfgHolder, setCfgHolder] = useState("Zewdneh");
  const [cfgPhone, setCfgPhone] = useState("0988286610");
  const [cfgPrice, setCfgPrice] = useState(20);
  const [cfgSelfSignup, setCfgSelfSignup] = useState(true);
  const [cfgDemoEnabled, setCfgDemoEnabled] = useState(true);
  const [restorePhrase, setRestorePhrase] = useState("");

  const notify = (type: "ok" | "err", text: string) => setFeedback({ type, text });

  const loadSectionData = async (sec: AdminSection = section) => {
    setLoading(true);
    try {
      if (sec === "overview") {
        setDashboard(await apiFetch("/api/admin/dashboard"));
      } else if (sec === "events") {
        const [evRes, compRes] = await Promise.all([
          apiFetch("/api/admin/events"),
          apiFetch("/api/admin/compliance"),
        ]);
        setEvents(evRes.events || []);
        setCompliance(compRes);
      } else if (sec === "payments") {
        const res = await apiFetch("/api/admin/payments");
        setPayments(res.payments || []);
      } else if (sec === "compliance") {
        setCompliance(await apiFetch("/api/admin/compliance"));
      } else if (sec === "users") {
        const res = await apiFetch("/api/admin/users");
        setUsersList(res.users || []);
      } else if (sec === "reports") {
        const [repRes, audRes] = await Promise.all([
          apiFetch("/api/admin/reports"),
          apiFetch("/api/admin/audit-logs"),
        ]);
        setReports(repRes);
        setAuditLogs(audRes.logs || []);
      } else if (sec === "backups") {
        const [bRes, sRes] = await Promise.all([
          apiFetch("/api/admin/backups"),
          apiFetch("/api/admin/settings"),
        ]);
        setBackups(bRes);
        setSettingsData(sRes);
        if (sRes?.settings) {
          setCfgHolder(sRes.settings.accountHolder || "Zewdneh");
          setCfgPhone(sRes.settings.phoneNumber || "0988286610");
          setCfgPrice(Number(sRes.settings.defaultEntryPriceEtb || 20));
          setCfgSelfSignup(sRes.settings.allowStaffSelfSignup !== false);
          setCfgDemoEnabled(sRes.settings.demoModeEnabled !== false);
        }
      }
    } catch (err: any) {
      notify("err", err.message);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadSectionData(section);
  }, [section]);

  const handleMaxWinnersChange = (count: number) => {
    setEvMaxWinners(count);
    setEvPrizes((prev) => {
      const defaults = defaultPrizes(count);
      return defaults.map((d, i) => prev[i] || d);
    });
  };

  const handleCreateEvent = async (e: React.FormEvent) => {
    e.preventDefault();
    setFeedback(null);
    try {
      await apiFetch("/api/admin/events", {
        method: "POST",
        body: JSON.stringify({
          title: evTitle,
          description: evDesc,
          mode: evMode,
          status: evStatus,
          participationDeadline: new Date(evDeadline).toISOString(),
          entryPriceEtb: evPrice,
          maxWinners: evMaxWinners,
          ownerDeductionPct: evDeduction,
          allowRepeatWinners: evRepeat,
          prizes: evPrizes.slice(0, evMaxWinners),
        }),
      });
      setEvTitle("");
      setEvDesc("");
      notify("ok", "Lottery event created.");
      await loadSectionData("events");
    } catch (err: any) {
      notify("err", err.message);
    }
  };

  const updateEventStatus = async (eventId: string, status: string) => {
    try {
      await apiFetch(`/api/admin/events/${eventId}`, {
        method: "PATCH",
        body: JSON.stringify({ status }),
      });
      notify("ok", `Event status updated to "${status}".`);
      await loadSectionData("events");
    } catch (err: any) {
      notify("err", err.message);
    }
  };

  const saveDeductionPct = async (eventId: string) => {
    const draft = deductionDrafts[eventId];
    if (!draft) return;
    try {
      await apiFetch(`/api/admin/events/${eventId}`, {
        method: "PATCH",
        body: JSON.stringify({
          ownerDeductionPct: Number(draft.pct),
          deductionChangeReason: draft.reason || "Super Admin pre-draw adjustment",
        }),
      });
      notify("ok", "Owner deduction percentage updated and logged to financial audit history.");
      await loadSectionData("events");
    } catch (err: any) {
      notify("err", err.message);
    }
  };

  const seedDemoParticipants = async (eventId: string) => {
    try {
      const res = await apiFetch<{ count: number }>(`/api/admin/events/${eventId}/seed-demo-participants`, {
        method: "POST",
      });
      notify("ok", `Added ${res.count} demonstration participants to this draw.`);
      await loadSectionData("events");
    } catch (err: any) {
      notify("err", err.message);
    }
  };

  const executeDraw = async (eventId: string, presentationMode: "wheel" | "rolling") => {
    setFeedback(null);
    try {
      const res = await apiFetch<{ draw: ExecutedDrawResult }>(`/api/admin/events/${eventId}/draw`, {
        method: "POST",
        body: JSON.stringify({ presentationMode }),
      });
      setActiveDrawModal(res.draw);
      await loadSectionData("events");
    } catch (err: any) {
      notify("err", err.message);
    }
  };

  const replayDrawStage = async (eventId: string, presentationMode: "wheel" | "rolling") => {
    try {
      const res = await apiFetch<any>(`/api/admin/events/${eventId}/draw-stage`);
      if (!res.execution || !res.winners?.length) {
        notify("err", "No executed draw results found for this event.");
        return;
      }
      setActiveDrawModal({
        drawExecutionId: res.execution.id,
        eventId: res.event.id,
        eventTitle: res.event.title,
        mode: res.event.mode,
        presentationMode,
        csprngCommitHash: res.execution.csprng_commit_hash,
        participants: res.participants,
        winners: res.winners,
        financialSummary: {
          totalEntries: Number(res.execution.total_entries),
          grossAmountEtb: Number(res.execution.gross_amount_etb),
          ownerDeductionPct: Number(res.execution.owner_deduction_pct),
          ownerDeductionEtb: Number(res.execution.owner_deduction_etb),
          netPrizePoolEtb: Number(res.execution.net_prize_pool_etb),
          totalAllocatedEtb: Number(res.execution.total_allocated_prizes_etb),
          remainingBalanceEtb: Number(res.execution.remaining_balance_etb),
        },
        executedAt: res.execution.executed_at,
      });
    } catch (err: any) {
      notify("err", err.message);
    }
  };

  const handleSaveCompliance = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await apiFetch("/api/admin/compliance", {
        method: "POST",
        body: JSON.stringify({
          authorityName: compAuth,
          permitNumber: compPermit,
          issuedDate: compIssued,
          expiryDate: compExpiry || null,
          documentReference: compRef,
          notes: compNotes,
          approveNow: compApproveNow,
        }),
      });
      setCompPermit("");
      setCompRef("");
      setCompNotes("");
      notify("ok", compApproveNow ? "Regulatory authorization documented and approved." : "Compliance record saved.");
      await loadSectionData("compliance");
    } catch (err: any) {
      notify("err", err.message);
    }
  };

  const handleCreateStaff = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await apiFetch("/api/admin/users", {
        method: "POST",
        body: JSON.stringify({
          fullName: newStaffName,
          phone: newStaffPhone,
          email: newStaffEmail || null,
          department: newStaffDept,
          password: newStaffPassword,
        }),
      });
      setNewStaffName("");
      setNewStaffPhone("");
      setNewStaffEmail("");
      setNewStaffDept("");
      setNewStaffPassword("");
      notify("ok", "Staff account created.");
      await loadSectionData("users");
    } catch (err: any) {
      notify("err", err.message);
    }
  };

  const toggleUserStatus = async (u: any) => {
    try {
      await apiFetch(`/api/admin/users/${u.id}`, {
        method: "PATCH",
        body: JSON.stringify({ status: u.status === "active" ? "suspended" : "active" }),
      });
      await loadSectionData("users");
    } catch (err: any) {
      notify("err", err.message);
    }
  };

  const handleExport = (format: "excel" | "pdf") => {
    if (!reports) return;
    if (reportTab === "participants") {
      const rows = (reports.participants || []).map((r: any) => ({
        Ticket: r.entry_code,
        Name: r.participant_name,
        Phone: r.phone,
        Department: r.department || "",
        Event: r.event_title,
        Mode: r.is_demo ? "Demo" : "Paid",
        Transaction: r.transaction_number || "DEMO",
        Created: new Date(r.created_at).toLocaleString(),
      }));
      if (format === "excel") return exportRowsToExcel("Participants", "digaf-lucky-draw-participants", rows);
      return exportRowsToPdf({
        title: "Participant Report",
        fileName: "digaf-lucky-draw-participants",
        columns: ["Ticket", "Name", "Phone", "Event", "Mode", "Transaction"],
        rows: rows.map((r: any) => [r.Ticket, r.Name, r.Phone, r.Event, r.Mode, r.Transaction]),
      });
    }
    if (reportTab === "payments") {
      const rows = (reports.payments || []).map((r: any) => ({
        Reference: r.transaction_number,
        Staff: r.user_name,
        Phone: r.user_phone,
        Event: r.event_title,
        ExpectedEtb: Number(r.expected_amount_etb),
        VerifiedEtb: Number(r.verified_amount_etb || 0),
        Status: r.status,
        Reason: r.failure_reason || "",
        Created: new Date(r.created_at).toLocaleString(),
      }));
      if (format === "excel") return exportRowsToExcel("Payments", "digaf-lucky-draw-payments", rows);
      return exportRowsToPdf({
        title: "Telebirr Payment Report",
        fileName: "digaf-lucky-draw-payments",
        columns: ["Reference", "Staff", "Event", "Expected", "Verified", "Status"],
        rows: rows.map((r: any) => [r.Reference, r.Staff, r.Event, r.ExpectedEtb, r.VerifiedEtb, r.Status]),
      });
    }
    if (reportTab === "financials") {
      const rows = (reports.financials || []).map((f: any) => ({
        Event: f.eventTitle,
        Mode: f.mode,
        Entries: f.totalEntries,
        GrossEtb: f.grossAmountEtb,
        DeductionPct: `${f.ownerDeductionPct}%`,
        OwnerEtb: f.ownerDeductionEtb,
        NetPoolEtb: f.netPrizePoolEtb,
        AllocatedEtb: f.totalAllocatedEtb,
        RemainingEtb: f.remainingBalanceEtb,
      }));
      if (format === "excel") return exportRowsToExcel("Financials", "digaf-lucky-draw-financials", rows);
      return exportRowsToPdf({
        title: "Financial Summary Report",
        fileName: "digaf-lucky-draw-financials",
        columns: ["Event", "Mode", "Entries", "Gross", "Owner %", "Owner ETB", "Net Pool", "Remaining"],
        rows: rows.map((r: any) => [r.Event, r.Mode, r.Entries, r.GrossEtb, r.DeductionPct, r.OwnerEtb, r.NetPoolEtb, r.RemainingEtb]),
      });
    }
    if (reportTab === "winners") {
      const rows = (reports.winners || []).map((w: any) => ({
        Event: w.event_title,
        Rank: `#${w.rank}`,
        Winner: w.participant_name,
        Phone: w.winner_phone,
        Ticket: w.entry_code,
        Prize: w.prize_title,
        Type: w.prize_type,
        AmountEtb: Number(w.awarded_amount_etb || 0),
        Date: new Date(w.announced_at).toLocaleString(),
      }));
      if (format === "excel") return exportRowsToExcel("Winners", "digaf-lucky-draw-winners", rows);
      return exportRowsToPdf({
        title: "Winner History Report",
        fileName: "digaf-lucky-draw-winners",
        columns: ["Event", "Rank", "Winner", "Ticket", "Prize", "Amount ETB"],
        rows: rows.map((r: any) => [r.Event, r.Rank, r.Winner, r.Ticket, r.Prize, r.AmountEtb]),
      });
    }
    if (reportTab === "events") {
      const rows = (reports.events || []).map((e: any) => ({
        Title: e.title,
        Mode: e.mode,
        Status: e.status,
        PriceEtb: Number(e.entry_price_etb),
        Winners: e.max_winners,
        DeductionPct: `${e.owner_deduction_pct}%`,
        Deadline: new Date(e.participation_deadline).toLocaleString(),
      }));
      if (format === "excel") return exportRowsToExcel("Events", "digaf-lucky-draw-events", rows);
      return exportRowsToPdf({
        title: "Event History Report",
        fileName: "digaf-lucky-draw-events",
        columns: ["Title", "Mode", "Status", "Price", "Winners", "Deduction"],
        rows: rows.map((r: any) => [r.Title, r.Mode, r.Status, r.PriceEtb, r.Winners, r.DeductionPct]),
      });
    }
    const rows = auditLogs.map((l: any) => ({
      Timestamp: new Date(l.created_at).toLocaleString(),
      Actor: `${l.actor_name} (${l.actor_role})`,
      Action: l.action,
      Entity: `${l.entity_type} ${l.entity_id}`,
      IP: l.ip_address || "",
    }));
    if (format === "excel") return exportRowsToExcel("AuditLogs", "digaf-lucky-draw-audit-logs", rows);
    return exportRowsToPdf({
      title: "Immutable Audit Log Report",
      fileName: "digaf-lucky-draw-audit-logs",
      columns: ["Timestamp", "Actor", "Action", "Entity", "IP"],
      rows: rows.map((r: any) => [r.Timestamp, r.Actor, r.Action, r.Entity, r.IP]),
    });
  };

  const navItems: Array<{ id: AdminSection; label: string; icon: any }> = [
    { id: "overview", label: "Dashboard", icon: LayoutDashboard },
    { id: "events", label: "Draws & Prizes", icon: Sparkles },
    { id: "payments", label: "Telebirr Payments", icon: CreditCard },
    { id: "compliance", label: "Compliance Gate", icon: ShieldCheck },
    { id: "users", label: "Staff Accounts", icon: Users },
    { id: "reports", label: "Reports & Audit", icon: BarChart3 },
    { id: "backups", label: "Backups & Settings", icon: Database },
  ];

  return (
    <div className="min-h-screen bg-[#070D1A] text-slate-100 flex flex-col lg:flex-row">
      {activeDrawModal && (
        <DrawPresentationModal
          draw={activeDrawModal}
          onClose={() => setActiveDrawModal(null)}
        />
      )}

      {/* Sidebar */}
      <aside className="w-full lg:w-64 shrink-0 border-b lg:border-b-0 lg:border-r border-slate-800 bg-[#0B1325] p-5 flex flex-col justify-between">
        <div>
          <div className="pb-5 border-b border-slate-800">
            <h1 className="font-display text-lg font-extrabold text-white">Digaf Lucky Draw</h1>
            <p className="mt-0.5 text-xs text-amber-300">Super Admin · {user.fullName}</p>
          </div>

          <nav className="mt-5 flex lg:flex-col gap-1.5 overflow-x-auto pb-2 lg:pb-0">
            {navItems.map((item) => {
              const Icon = item.icon;
              const active = section === item.id;
              return (
                <button
                  key={item.id}
                  onClick={() => setSection(item.id)}
                  className={`flex items-center gap-3 rounded-xl px-3.5 py-2.5 text-sm font-medium transition whitespace-nowrap ${
                    active
                      ? "bg-amber-400 text-[#070D1A] font-bold"
                      : "text-slate-300 hover:bg-[#111D36] hover:text-white"
                  }`}
                >
                  <Icon className="h-4 w-4 shrink-0" />
                  <span>{item.label}</span>
                </button>
              );
            })}
          </nav>
        </div>

        <div className="hidden lg:block border-t border-slate-800 pt-4">
          <button
            onClick={onLogout}
            className="flex w-full items-center justify-center gap-2 rounded-xl border border-slate-700 bg-[#111D36] py-2.5 text-xs font-semibold text-slate-200 hover:border-amber-400/50"
          >
            <LogOut className="h-3.5 w-3.5" />
            Sign Out
          </button>
        </div>
      </aside>

      {/* Main Workspace */}
      <div className="flex-1 flex flex-col min-w-0">
        <header className="border-b border-slate-800 bg-[#0B1325]/70 px-6 py-4 flex items-center justify-between gap-4">
          <div className="text-sm text-slate-400">
            Digaf Staff Lucky Draw <span className="mx-1.5">/</span>
            <span className="font-semibold text-white">
              {navItems.find((n) => n.id === section)?.label}
            </span>
          </div>

          <div className="flex items-center gap-2">
            <button
              onClick={() => loadSectionData(section)}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-[#111D36] px-3 py-1.5 text-xs font-medium text-slate-200 hover:border-amber-400/50 whitespace-nowrap"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} />
              Refresh
            </button>
            <button
              onClick={onLogout}
              className="lg:hidden inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-[#111D36] px-3 py-1.5 text-xs font-medium text-slate-200 whitespace-nowrap"
            >
              <LogOut className="h-3.5 w-3.5" />
              Sign Out
            </button>
          </div>
        </header>

        <main className="p-6 space-y-6 max-w-7xl w-full">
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

          {/* OVERVIEW */}
          {section === "overview" && dashboard && (
            <div className="space-y-6">
              {!dashboard.compliance?.approved && (
                <div className="rounded-xl border border-amber-500/40 bg-amber-500/10 p-4 flex flex-wrap items-center justify-between gap-4">
                  <div className="flex items-start gap-3">
                    <Lock className="h-5 w-5 text-amber-300 shrink-0 mt-0.5" />
                    <div>
                      <p className="text-sm font-bold text-amber-200">
                        Paid Chance-Based Draws Locked (Ethiopian Regulatory Control)
                      </p>
                      <p className="text-xs text-amber-200/80 mt-0.5">
                        Paid entries and paid prize draws remain disabled until regulatory authorization is recorded and approved. Use Free Demonstration Mode for end-to-end testing.
                      </p>
                    </div>
                  </div>
                  <button
                    onClick={() => setSection("compliance")}
                    className="rounded-lg bg-amber-400 px-3.5 py-2 text-xs font-bold text-[#070D1A] whitespace-nowrap"
                  >
                    Manage Compliance
                  </button>
                </div>
              )}

              {dashboard.lastBackup?.status === "failed" && (
                <div className="rounded-xl border border-rose-500/50 bg-rose-500/15 p-4 text-xs text-rose-200">
                  <strong>Backup Failure Alert:</strong> Last Firebase encrypted backup failed ({dashboard.lastBackup.error_message}). Check Backups &amp; Settings.
                </div>
              )}

              <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
                {[
                  { label: "Total Registered Users", value: dashboard.kpis.totalRegisteredUsers },
                  { label: "Verified Participants", value: dashboard.kpis.verifiedParticipants },
                  { label: "Pending Payments", value: dashboard.kpis.pendingPayments },
                  { label: "Rejected / Failed Payments", value: dashboard.kpis.rejectedPayments },
                  { label: "Total Verified Revenue", value: `${Number(dashboard.kpis.totalVerifiedRevenueEtb).toLocaleString()} ETB` },
                  { label: "Owner Deduction", value: `${Number(dashboard.kpis.ownerDeductionEtb).toLocaleString()} ETB` },
                  { label: "Available Prize Pool", value: `${Number(dashboard.kpis.availablePrizePoolEtb).toLocaleString()} ETB` },
                  { label: "Total Winners", value: dashboard.kpis.totalWinners },
                ].map((kpi) => (
                  <div key={kpi.label} className="rounded-xl border border-slate-800 bg-[#0B1325] p-5">
                    <p className="text-xs text-slate-400">{kpi.label}</p>
                    <p className="mt-2 font-mono text-2xl font-bold text-white">{kpi.value}</p>
                  </div>
                ))}
              </div>

              <div className="grid gap-6 lg:grid-cols-2">
                <div className="rounded-2xl border border-slate-800 bg-[#0B1325] p-5">
                  <h2 className="font-display text-base font-bold text-white mb-4">Recent Events</h2>
                  <div className="space-y-3">
                    {dashboard.recentEvents?.length === 0 ? (
                      <p className="text-xs text-slate-400">No events created yet.</p>
                    ) : (
                      dashboard.recentEvents?.map((ev: any) => (
                        <div key={ev.id} className="flex items-center justify-between border-b border-slate-800/70 pb-3 text-sm">
                          <div>
                            <p className="font-semibold text-white">{ev.title}</p>
                            <p className="text-xs text-slate-400">
                              {ev.mode === "paid" ? "Paid" : "Demo"} · {ev.status} · {ev.entry_count} entries
                            </p>
                          </div>
                          <span className="font-mono text-xs text-amber-300">
                            {Number(ev.entry_price_etb)} ETB
                          </span>
                        </div>
                      ))
                    )}
                  </div>
                </div>

                <div className="rounded-2xl border border-slate-800 bg-[#0B1325] p-5">
                  <h2 className="font-display text-base font-bold text-white mb-4">Recent Telebirr Transactions</h2>
                  <div className="space-y-3">
                    {dashboard.recentTransactions?.length === 0 ? (
                      <p className="text-xs text-slate-400">No payment references submitted yet.</p>
                    ) : (
                      dashboard.recentTransactions?.map((tx: any) => (
                        <div key={tx.id} className="flex items-center justify-between border-b border-slate-800/70 pb-3 text-sm">
                          <div>
                            <p className="font-mono text-xs text-white">{tx.transaction_number}</p>
                            <p className="text-xs text-slate-400">{tx.user_name} · {tx.event_title}</p>
                          </div>
                          <span className={`font-mono text-xs font-semibold ${
                            tx.status === "verified" ? "text-emerald-400" :
                            tx.status === "pending" ? "text-amber-300" : "text-rose-400"
                          }`}>
                            {tx.status}
                          </span>
                        </div>
                      ))
                    )}
                  </div>
                </div>
              </div>
            </div>
          )}

          {/* DRAWS & PRIZES */}
          {section === "events" && (
            <div className="space-y-8">
              <form onSubmit={handleCreateEvent} className="rounded-2xl border border-slate-800 bg-[#0B1325] p-6 space-y-5">
                <div className="flex items-center justify-between">
                  <h2 className="font-display text-lg font-bold text-white flex items-center gap-2">
                    <Plus className="h-5 w-5 text-amber-300" />
                    Create New Lottery Event
                  </h2>
                  <span className="text-xs text-slate-400">
                    Compliance: {compliance?.active?.approved ? "Approved (Paid Enabled)" : "Locked (Demo Mode Ready)"}
                  </span>
                </div>

                <div className="grid gap-4 md:grid-cols-3">
                  <div>
                    <label className="block text-xs text-slate-300 mb-1">Event Title</label>
                    <input
                      type="text"
                      required
                      value={evTitle}
                      onChange={(e) => setEvTitle(e.target.value)}
                      placeholder="December Staff Lucky Draw"
                      className="w-full rounded-lg border border-slate-700 bg-[#070D1A] px-3 py-2 text-sm text-white"
                    />
                  </div>
                  <div>
                    <label className="block text-xs text-slate-300 mb-1">Mode</label>
                    <select
                      value={evMode}
                      onChange={(e) => setEvMode(e.target.value === "paid" ? "paid" : "demo")}
                      className="w-full rounded-lg border border-slate-700 bg-[#070D1A] px-3 py-2 text-sm text-white"
                    >
                      <option value="demo">Free Demonstration Mode</option>
                      <option value="paid">Authorized Paid Draw (Telebirr)</option>
                    </select>
                  </div>
                  <div>
                    <label className="block text-xs text-slate-300 mb-1">Initial Status</label>
                    <select
                      value={evStatus}
                      onChange={(e) => setEvStatus(e.target.value === "draft" ? "draft" : "open")}
                      className="w-full rounded-lg border border-slate-700 bg-[#070D1A] px-3 py-2 text-sm text-white"
                    >
                      <option value="open">Open for Participation</option>
                      <option value="draft">Draft</option>
                    </select>
                  </div>
                </div>

                <div>
                  <label className="block text-xs text-slate-300 mb-1">Description</label>
                  <input
                    type="text"
                    value={evDesc}
                    onChange={(e) => setEvDesc(e.target.value)}
                    placeholder="Monthly staff appreciation lucky draw"
                    className="w-full rounded-lg border border-slate-700 bg-[#070D1A] px-3 py-2 text-sm text-white"
                  />
                </div>

                <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
                  <div>
                    <label className="block text-xs text-slate-300 mb-1">Participation Deadline</label>
                    <input
                      type="datetime-local"
                      required
                      value={evDeadline}
                      onChange={(e) => setEvDeadline(e.target.value)}
                      className="w-full rounded-lg border border-slate-700 bg-[#070D1A] px-3 py-2 text-sm font-mono text-white"
                    />
                  </div>
                  <div>
                    <label className="block text-xs text-slate-300 mb-1">Entry Price (ETB)</label>
                    <input
                      type="number"
                      min={0}
                      step="0.01"
                      value={evPrice}
                      onChange={(e) => setEvPrice(Number(e.target.value))}
                      className="w-full rounded-lg border border-slate-700 bg-[#070D1A] px-3 py-2 text-sm font-mono text-white"
                    />
                  </div>
                  <div>
                    <label className="block text-xs text-slate-300 mb-1">Winners (1–3)</label>
                    <select
                      value={evMaxWinners}
                      onChange={(e) => handleMaxWinnersChange(Number(e.target.value))}
                      className="w-full rounded-lg border border-slate-700 bg-[#070D1A] px-3 py-2 text-sm font-mono text-white"
                    >
                      <option value={1}>1 Winner</option>
                      <option value={2}>2 Winners</option>
                      <option value={3}>3 Winners</option>
                    </select>
                  </div>
                  <div>
                    <label className="block text-xs text-slate-300 mb-1">Owner Deduction (%)</label>
                    <input
                      type="number"
                      min={0}
                      max={100}
                      step="0.5"
                      value={evDeduction}
                      onChange={(e) => setEvDeduction(Number(e.target.value))}
                      className="w-full rounded-lg border border-slate-700 bg-[#070D1A] px-3 py-2 text-sm font-mono text-white"
                    />
                  </div>
                </div>

                {/* Configurable Prizes up to 3 */}
                <div className="space-y-3 border-t border-slate-800 pt-4">
                  <div className="flex items-center justify-between">
                    <p className="text-xs font-semibold text-amber-300">Configure Up to {evMaxWinners} Prizes</p>
                    <label className="flex items-center gap-2 text-xs text-slate-300">
                      <input
                        type="checkbox"
                        checked={evRepeat}
                        onChange={(e) => setEvRepeat(e.target.checked)}
                        className="rounded border-slate-600"
                      />
                      Allow same staff to win multiple ranks
                    </label>
                  </div>

                  {evPrizes.slice(0, evMaxWinners).map((pr, idx) => (
                    <div key={pr.rank} className="grid gap-3 md:grid-cols-12 items-end rounded-xl border border-slate-800 bg-[#070D1A] p-3">
                      <div className="md:col-span-4">
                        <label className="block text-xs text-slate-400 mb-1">Winner #{pr.rank} Prize Title</label>
                        <input
                          type="text"
                          required
                          value={pr.title}
                          onChange={(e) => {
                            const next = [...evPrizes];
                            next[idx] = { ...next[idx], title: e.target.value };
                            setEvPrizes(next);
                          }}
                          className="w-full rounded-lg border border-slate-700 bg-[#0B1325] px-3 py-1.5 text-sm text-white"
                        />
                      </div>
                      <div className="md:col-span-3">
                        <label className="block text-xs text-slate-400 mb-1">Prize Category</label>
                        <select
                          value={pr.prizeType}
                          onChange={(e) => {
                            const next = [...evPrizes];
                            next[idx] = { ...next[idx], prizeType: e.target.value };
                            setEvPrizes(next);
                          }}
                          className="w-full rounded-lg border border-slate-700 bg-[#0B1325] px-3 py-1.5 text-sm text-white"
                        >
                          {PRIZE_TYPE_PRESETS.map((pt) => (
                            <option key={pt} value={pt}>{pt}</option>
                          ))}
                        </select>
                      </div>
                      <div className="md:col-span-2">
                        <label className="block text-xs text-slate-400 mb-1">Allocation</label>
                        <select
                          value={pr.allocationMode}
                          onChange={(e) => {
                            const next = [...evPrizes];
                            next[idx] = { ...next[idx], allocationMode: e.target.value === "percentage" ? "percentage" : "fixed" };
                            setEvPrizes(next);
                          }}
                          className="w-full rounded-lg border border-slate-700 bg-[#0B1325] px-3 py-1.5 text-sm text-white"
                        >
                          <option value="fixed">Fixed ETB</option>
                          <option value="percentage">% of Net Pool</option>
                        </select>
                      </div>
                      <div className="md:col-span-3">
                        <label className="block text-xs text-slate-400 mb-1">
                          {pr.allocationMode === "percentage" ? "Percentage (%)" : "Amount (ETB)"}
                        </label>
                        <input
                          type="number"
                          min={0}
                          step="0.01"
                          value={pr.allocationMode === "percentage" ? pr.percentageShare : pr.fixedAmountEtb}
                          onChange={(e) => {
                            const next = [...evPrizes];
                            const v = Number(e.target.value);
                            if (pr.allocationMode === "percentage") {
                              next[idx] = { ...next[idx], percentageShare: v };
                            } else {
                              next[idx] = { ...next[idx], fixedAmountEtb: v };
                            }
                            setEvPrizes(next);
                          }}
                          className="w-full rounded-lg border border-slate-700 bg-[#0B1325] px-3 py-1.5 text-sm font-mono text-white"
                        />
                      </div>
                    </div>
                  ))}
                </div>

                <button
                  type="submit"
                  className="rounded-xl bg-amber-400 px-6 py-2.5 text-sm font-bold text-[#070D1A] hover:bg-amber-300"
                >
                  Create Event
                </button>
              </form>

              {/* Event List with Financials & Live Draw Launchers */}
              <div className="space-y-4">
                {events.map((ev) => {
                  const f = ev.financials;
                  const draft = deductionDrafts[ev.id] || {
                    pct: String(ev.owner_deduction_pct),
                    reason: "",
                  };
                  return (
                    <div key={ev.id} className="rounded-2xl border border-slate-800 bg-[#0B1325] p-6 space-y-5">
                      <div className="flex flex-wrap items-start justify-between gap-4">
                        <div>
                          <p className="text-xs text-amber-300">
                            {ev.mode === "paid" ? "Authorized Paid Draw" : "Free Demonstration Mode"} · Status: {ev.status} · Max {ev.max_winners} Winners
                          </p>
                          <h3 className="mt-1 font-display text-xl font-bold text-white">{ev.title}</h3>
                          {ev.description && <p className="mt-1 text-sm text-slate-300">{ev.description}</p>}
                        </div>

                        <div className="flex flex-wrap gap-2">
                          {ev.mode === "demo" && ev.status !== "drawn" && (
                            <button
                              onClick={() => seedDemoParticipants(ev.id)}
                              className="rounded-lg border border-slate-700 bg-[#111D36] px-3 py-1.5 text-xs font-semibold text-slate-200 hover:border-amber-400 whitespace-nowrap"
                            >
                              + Seed 10 Demo Staff
                            </button>
                          )}
                          {ev.status === "draft" && (
                            <button
                              onClick={() => updateEventStatus(ev.id, "open")}
                              className="rounded-lg border border-emerald-500/40 bg-emerald-500/10 px-3 py-1.5 text-xs font-semibold text-emerald-300 whitespace-nowrap"
                            >
                              Open Participation
                            </button>
                          )}
                          {ev.status === "open" && (
                            <button
                              onClick={() => updateEventStatus(ev.id, "closed")}
                              className="rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-1.5 text-xs font-semibold text-amber-300 whitespace-nowrap"
                            >
                              Close Participation
                            </button>
                          )}
                          {(ev.status === "open" || ev.status === "closed") && (
                            <>
                              <button
                                onClick={() => executeDraw(ev.id, "wheel")}
                                className="inline-flex items-center gap-1.5 rounded-lg bg-amber-400 px-3.5 py-1.5 text-xs font-bold text-[#070D1A] hover:bg-amber-300 whitespace-nowrap"
                              >
                                <Play className="h-3.5 w-3.5" />
                                Draw: Spinning Wheel
                              </button>
                              <button
                                onClick={() => executeDraw(ev.id, "rolling")}
                                className="inline-flex items-center gap-1.5 rounded-lg border border-amber-400 px-3.5 py-1.5 text-xs font-bold text-amber-300 hover:bg-amber-400/10 whitespace-nowrap"
                              >
                                <Play className="h-3.5 w-3.5" />
                                Draw: Rolling Names
                              </button>
                            </>
                          )}
                          {ev.status === "drawn" && (
                            <>
                              <button
                                onClick={() => replayDrawStage(ev.id, "wheel")}
                                className="rounded-lg bg-amber-400 px-3.5 py-1.5 text-xs font-bold text-[#070D1A] whitespace-nowrap"
                              >
                                Present Wheel Replay
                              </button>
                              <button
                                onClick={() => replayDrawStage(ev.id, "rolling")}
                                className="rounded-lg border border-amber-400 px-3.5 py-1.5 text-xs font-bold text-amber-300 whitespace-nowrap"
                              >
                                Present Rolling Replay
                              </button>
                            </>
                          )}
                        </div>
                      </div>

                      {/* Financial Summary Grid */}
                      {f && (
                        <div className="grid gap-3 sm:grid-cols-3 lg:grid-cols-6 border-t border-slate-800 pt-4 text-xs">
                          <div>
                            <span className="text-slate-400">Entries / Verified</span>
                            <p className="font-mono text-sm font-bold text-white">{f.totalEntries} ({f.totalVerifiedPayments} paid)</p>
                          </div>
                          <div>
                            <span className="text-slate-400">{ev.mode === "demo" ? "Simulated Gross" : "Gross Collected"}</span>
                            <p className="font-mono text-sm font-bold text-white">{f.effectivePoolBasisEtb.toLocaleString()} ETB</p>
                          </div>
                          <div>
                            <span className="text-slate-400">Owner ({f.ownerDeductionPct}%)</span>
                            <p className="font-mono text-sm font-bold text-amber-300">{f.ownerDeductionEtb.toLocaleString()} ETB</p>
                          </div>
                          <div>
                            <span className="text-slate-400">Net Prize Pool</span>
                            <p className="font-mono text-sm font-bold text-emerald-400">{f.netPrizePoolEtb.toLocaleString()} ETB</p>
                          </div>
                          <div>
                            <span className="text-slate-400">Allocated Prizes</span>
                            <p className="font-mono text-sm font-bold text-white">{f.totalAllocatedEtb.toLocaleString()} ETB</p>
                          </div>
                          <div>
                            <span className="text-slate-400">Remaining Balance</span>
                            <p className={`font-mono text-sm font-bold ${f.remainingBalanceEtb < 0 ? "text-rose-400" : "text-slate-200"}`}>
                              {f.remainingBalanceEtb.toLocaleString()} ETB
                            </p>
                          </div>
                        </div>
                      )}

                      {f && !f.isPoolSufficient && (
                        <div className="rounded-xl border border-rose-500/40 bg-rose-500/10 px-4 py-2.5 text-xs text-rose-200">
                          {f.insufficiencyReason} Draw finalization is blocked until funds or prize allocations match.
                        </div>
                      )}

                      {ev.status !== "drawn" && (
                        <div className="flex flex-wrap items-end gap-3 border-t border-slate-800 pt-4 text-xs">
                          <div>
                            <label className="block text-slate-400 mb-1">Adjust Owner Deduction %</label>
                            <input
                              type="number"
                              min={0}
                              max={100}
                              step="0.5"
                              value={draft.pct}
                              onChange={(e) =>
                                setDeductionDrafts((prev) => ({
                                  ...prev,
                                  [ev.id]: { ...draft, pct: e.target.value },
                                }))
                              }
                              className="w-28 rounded-lg border border-slate-700 bg-[#070D1A] px-2.5 py-1.5 font-mono text-white"
                            />
                          </div>
                          <div className="flex-1 min-w-[200px]">
                            <label className="block text-slate-400 mb-1">Adjustment Reason (Audit Log)</label>
                            <input
                              type="text"
                              value={draft.reason}
                              onChange={(e) =>
                                setDeductionDrafts((prev) => ({
                                  ...prev,
                                  [ev.id]: { ...draft, reason: e.target.value },
                                }))
                              }
                              placeholder="Reason for adjusting deduction %"
                              className="w-full rounded-lg border border-slate-700 bg-[#070D1A] px-2.5 py-1.5 text-white"
                            />
                          </div>
                          <button
                            onClick={() => saveDeductionPct(ev.id)}
                            className="rounded-lg border border-slate-700 bg-[#111D36] px-3.5 py-1.5 font-semibold text-amber-300 hover:border-amber-400"
                          >
                            Apply &amp; Log Deduction
                          </button>
                        </div>
                      )}

                      {ev.winners?.length > 0 && (
                        <div className="border-t border-slate-800 pt-4">
                          <p className="mb-2 flex items-center gap-1.5 text-xs font-semibold text-amber-300">
                            <Award className="h-4 w-4" />
                            Finalized Winners
                          </p>
                          <div className="grid gap-3 sm:grid-cols-3">
                            {ev.winners.map((w: any) => (
                              <div key={w.id} className="rounded-lg border border-slate-800 bg-[#070D1A] p-3 text-xs">
                                <p className="font-semibold text-amber-300">#{w.rank} · {w.participant_name}</p>
                                <p className="font-mono text-slate-400 mt-0.5">{w.entry_code} · {w.prize_title}</p>
                                <p className="font-mono text-emerald-400 mt-1">{Number(w.awarded_amount_etb).toLocaleString()} ETB</p>
                              </div>
                            ))}
                          </div>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {/* PAYMENTS */}
          {section === "payments" && (
            <div className="overflow-x-auto rounded-2xl border border-slate-800 bg-[#0B1325]">
              <table className="w-full text-left text-sm">
                <thead className="border-b border-slate-800 text-xs text-slate-400">
                  <tr>
                    <th className="px-4 py-3">Transaction #</th>
                    <th className="px-4 py-3">Staff</th>
                    <th className="px-4 py-3">Event</th>
                    <th className="px-4 py-3 text-right">Amount</th>
                    <th className="px-4 py-3">Status</th>
                    <th className="px-4 py-3">Payer / Recipient</th>
                    <th className="px-4 py-3">Notes</th>
                    <th className="px-4 py-3 text-right">Action</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/70">
                  {payments.length === 0 ? (
                    <tr><td colSpan={8} className="px-4 py-10 text-center text-slate-400">No Telebirr payments recorded yet.</td></tr>
                  ) : (
                    payments.map((p) => (
                      <tr key={p.id}>
                        <td className="px-4 py-3 font-mono text-white">{p.transaction_number}</td>
                        <td className="px-4 py-3">{p.user_name} <span className="text-xs text-slate-400">{p.user_phone}</span></td>
                        <td className="px-4 py-3 text-slate-300">{p.event_title}</td>
                        <td className="px-4 py-3 text-right font-mono">{Number(p.verified_amount_etb || p.expected_amount_etb).toFixed(2)} ETB</td>
                        <td className={`px-4 py-3 font-semibold ${
                          p.status === "verified" ? "text-emerald-400" :
                          p.status === "pending" ? "text-amber-300" : "text-rose-400"
                        }`}>
                          {p.status}
                        </td>
                        <td className="px-4 py-3 text-xs text-slate-300">{p.payer_info || "—"} → {p.recipient_info || "—"}</td>
                        <td className="px-4 py-3 text-xs text-slate-400">{p.failure_reason || "OK"}</td>
                        <td className="px-4 py-3 text-right">
                          {p.status !== "verified" && p.status !== "rejected" && (
                            <button
                              onClick={async () => {
                                try {
                                  await apiFetch(`/api/payments/${p.id}/recheck`, { method: "POST" });
                                  await loadSectionData("payments");
                                } catch (err: any) {
                                  notify("err", err.message);
                                }
                              }}
                              className="rounded-lg border border-slate-700 px-2.5 py-1 text-xs hover:border-amber-400"
                            >
                              Recheck
                            </button>
                          )}
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          )}

          {/* COMPLIANCE */}
          {section === "compliance" && (
            <div className="space-y-6">
              <div className="rounded-2xl border border-slate-800 bg-[#0B1325] p-6">
                <h2 className="font-display text-lg font-bold text-white">Ethiopian Regulatory Authorization Control</h2>
                <p className="mt-1 text-xs text-slate-400">
                  Paid chance-based draws and Telebirr entry collection remain strictly disabled until Super Admin documents and approves regulatory authorization.
                </p>

                <form onSubmit={handleSaveCompliance} className="mt-5 grid gap-4 md:grid-cols-2">
                  <div>
                    <label className="block text-xs text-slate-300 mb-1">Regulatory Authority</label>
                    <input type="text" required value={compAuth} onChange={(e) => setCompAuth(e.target.value)} className="w-full rounded-lg border border-slate-700 bg-[#070D1A] px-3 py-2 text-sm text-white" />
                  </div>
                  <div>
                    <label className="block text-xs text-slate-300 mb-1">Permit / License Number</label>
                    <input type="text" required value={compPermit} onChange={(e) => setCompPermit(e.target.value)} placeholder="NLA-ET-2026-..." className="w-full rounded-lg border border-slate-700 bg-[#070D1A] px-3 py-2 text-sm font-mono text-white" />
                  </div>
                  <div>
                    <label className="block text-xs text-slate-300 mb-1">Issued Date</label>
                    <input type="date" required value={compIssued} onChange={(e) => setCompIssued(e.target.value)} className="w-full rounded-lg border border-slate-700 bg-[#070D1A] px-3 py-2 text-sm font-mono text-white" />
                  </div>
                  <div>
                    <label className="block text-xs text-slate-300 mb-1">Expiry Date (Optional)</label>
                    <input type="date" value={compExpiry} onChange={(e) => setCompExpiry(e.target.value)} className="w-full rounded-lg border border-slate-700 bg-[#070D1A] px-3 py-2 text-sm font-mono text-white" />
                  </div>
                  <div>
                    <label className="block text-xs text-slate-300 mb-1">Document Reference</label>
                    <input type="text" value={compRef} onChange={(e) => setCompRef(e.target.value)} className="w-full rounded-lg border border-slate-700 bg-[#070D1A] px-3 py-2 text-sm text-white" />
                  </div>
                  <div>
                    <label className="block text-xs text-slate-300 mb-1">Compliance Notes</label>
                    <input type="text" value={compNotes} onChange={(e) => setCompNotes(e.target.value)} className="w-full rounded-lg border border-slate-700 bg-[#070D1A] px-3 py-2 text-sm text-white" />
                  </div>
                  <div className="md:col-span-2 flex items-center justify-between pt-2">
                    <label className="flex items-center gap-2 text-xs text-slate-200">
                      <input type="checkbox" checked={compApproveNow} onChange={(e) => setCompApproveNow(e.target.checked)} />
                      Activate Paid Draws Immediately Upon Saving
                    </label>
                    <button type="submit" className="rounded-xl bg-amber-400 px-5 py-2.5 text-xs font-bold text-[#070D1A]">
                      Save Compliance Record
                    </button>
                  </div>
                </form>
              </div>

              <div className="rounded-2xl border border-slate-800 bg-[#0B1325] p-6 space-y-3">
                <h3 className="font-display text-base font-bold text-white">Authorization History</h3>
                {compliance?.records?.length === 0 ? (
                  <p className="text-xs text-slate-400">No regulatory authorization records yet.</p>
                ) : (
                  compliance?.records?.map((r: any) => (
                    <div key={r.id} className="flex flex-wrap items-center justify-between gap-4 border-b border-slate-800 pb-3 text-sm">
                      <div>
                        <p className="font-semibold text-white">{r.authority_name} · <span className="font-mono text-amber-300">{r.permit_number}</span></p>
                        <p className="text-xs text-slate-400">Issued {String(r.issued_date).slice(0, 10)} · {r.is_approved && !r.revoked_at ? "ACTIVE APPROVED" : "INACTIVE / REVOKED"}</p>
                      </div>
                      {r.is_approved && !r.revoked_at && (
                        <button
                          onClick={async () => {
                            await apiFetch(`/api/admin/compliance/${r.id}/revoke`, { method: "POST" });
                            await loadSectionData("compliance");
                          }}
                          className="rounded-lg border border-rose-500/40 bg-rose-500/10 px-3 py-1.5 text-xs font-semibold text-rose-300"
                        >
                          Revoke Approval
                        </button>
                      )}
                    </div>
                  ))
                )}
              </div>
            </div>
          )}

          {/* USERS */}
          {section === "users" && (
            <div className="space-y-6">
              <form onSubmit={handleCreateStaff} className="rounded-2xl border border-slate-800 bg-[#0B1325] p-6 grid gap-4 md:grid-cols-5 items-end">
                <div>
                  <label className="block text-xs text-slate-300 mb-1">Full Name</label>
                  <input type="text" required value={newStaffName} onChange={(e) => setNewStaffName(e.target.value)} className="w-full rounded-lg border border-slate-700 bg-[#070D1A] px-3 py-2 text-sm text-white" />
                </div>
                <div>
                  <label className="block text-xs text-slate-300 mb-1">Phone</label>
                  <input type="text" required value={newStaffPhone} onChange={(e) => setNewStaffPhone(e.target.value)} className="w-full rounded-lg border border-slate-700 bg-[#070D1A] px-3 py-2 text-sm font-mono text-white" />
                </div>
                <div>
                  <label className="block text-xs text-slate-300 mb-1">Department</label>
                  <input type="text" value={newStaffDept} onChange={(e) => setNewStaffDept(e.target.value)} className="w-full rounded-lg border border-slate-700 bg-[#070D1A] px-3 py-2 text-sm text-white" />
                </div>
                <div>
                  <label className="block text-xs text-slate-300 mb-1">Initial Password</label>
                  <input type="password" required minLength={8} value={newStaffPassword} onChange={(e) => setNewStaffPassword(e.target.value)} className="w-full rounded-lg border border-slate-700 bg-[#070D1A] px-3 py-2 text-sm text-white" />
                </div>
                <button type="submit" className="rounded-lg bg-amber-400 py-2.5 text-xs font-bold text-[#070D1A]">
                  Add Staff User
                </button>
              </form>

              <div className="overflow-x-auto rounded-2xl border border-slate-800 bg-[#0B1325]">
                <table className="w-full text-left text-sm">
                  <thead className="border-b border-slate-800 text-xs text-slate-400">
                    <tr>
                      <th className="px-4 py-3">Name</th>
                      <th className="px-4 py-3">Phone</th>
                      <th className="px-4 py-3">Department</th>
                      <th className="px-4 py-3">Role</th>
                      <th className="px-4 py-3">Entries / Wins</th>
                      <th className="px-4 py-3">Status</th>
                      <th className="px-4 py-3 text-right">Action</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800/70">
                    {usersList.map((u) => (
                      <tr key={u.id}>
                        <td className="px-4 py-3 font-semibold text-white">{u.full_name}</td>
                        <td className="px-4 py-3 font-mono text-slate-300">{u.phone}</td>
                        <td className="px-4 py-3 text-slate-400">{u.department || "—"}</td>
                        <td className="px-4 py-3 text-amber-300">{u.role}</td>
                        <td className="px-4 py-3 font-mono text-slate-300">{u.entries_count} / {u.wins_count}</td>
                        <td className={`px-4 py-3 font-semibold ${u.status === "active" ? "text-emerald-400" : "text-rose-400"}`}>{u.status}</td>
                        <td className="px-4 py-3 text-right">
                          {u.role !== "super_admin" && (
                            <button
                              onClick={() => toggleUserStatus(u)}
                              className="rounded-lg border border-slate-700 px-3 py-1 text-xs hover:border-amber-400"
                            >
                              {u.status === "active" ? "Suspend" : "Activate"}
                            </button>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {/* REPORTS & AUDIT */}
          {section === "reports" && (
            <div className="space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-4">
                <div className="flex flex-wrap gap-2">
                  {[
                    ["participants", "Participants"],
                    ["payments", "Payments"],
                    ["financials", "Financials"],
                    ["winners", "Winner History"],
                    ["events", "Event History"],
                    ["audit", "Audit Logs"],
                  ].map(([key, label]) => (
                    <button
                      key={key}
                      onClick={() => setReportTab(key as any)}
                      className={`rounded-lg px-3.5 py-2 text-xs font-semibold ${
                        reportTab === key ? "bg-amber-400 text-[#070D1A]" : "bg-[#0B1325] border border-slate-800 text-slate-300"
                      }`}
                    >
                      {label}
                    </button>
                  ))}
                </div>

                <div className="flex gap-2">
                  <button
                    onClick={() => handleExport("excel")}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-500/40 bg-emerald-500/10 px-3.5 py-2 text-xs font-semibold text-emerald-300"
                  >
                    <FileSpreadsheet className="h-4 w-4" />
                    Export Excel
                  </button>
                  <button
                    onClick={() => handleExport("pdf")}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-amber-400/50 bg-amber-400/10 px-3.5 py-2 text-xs font-semibold text-amber-300"
                  >
                    <Download className="h-4 w-4" />
                    Export PDF
                  </button>
                </div>
              </div>

              <div className="overflow-x-auto rounded-2xl border border-slate-800 bg-[#0B1325] p-4">
                {reportTab === "audit" ? (
                  <table className="w-full text-left text-xs">
                    <thead className="border-b border-slate-800 text-slate-400">
                      <tr>
                        <th className="py-2 pr-4">Time</th>
                        <th className="py-2 pr-4">Actor</th>
                        <th className="py-2 pr-4">Action</th>
                        <th className="py-2 pr-4">Entity</th>
                        <th className="py-2">IP</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-800/70">
                      {auditLogs.map((l) => (
                        <tr key={l.id}>
                          <td className="py-2.5 pr-4 font-mono text-slate-400">{new Date(l.created_at).toLocaleString()}</td>
                          <td className="py-2.5 pr-4 text-white">{l.actor_name} ({l.actor_role})</td>
                          <td className="py-2.5 pr-4 font-mono text-amber-300">{l.action}</td>
                          <td className="py-2.5 pr-4 font-mono text-slate-300">{l.entity_type} · {String(l.entity_id).slice(0, 12)}</td>
                          <td className="py-2.5 font-mono text-slate-400">{l.ip_address}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                ) : (
                  <pre className="max-h-[480px] overflow-auto font-mono text-xs text-slate-300">
                    {JSON.stringify(reports?.[reportTab] || [], null, 2)}
                  </pre>
                )}
              </div>
            </div>
          )}

          {/* BACKUPS & SETTINGS */}
          {section === "backups" && (
            <div className="space-y-6">
              <div className="grid gap-6 lg:grid-cols-2">
                <div className="rounded-2xl border border-slate-800 bg-[#0B1325] p-6 space-y-4">
                  <div className="flex items-center justify-between">
                    <h2 className="font-display text-lg font-bold text-white flex items-center gap-2">
                      <Activity className="h-5 w-5 text-amber-300" />
                      Encrypted Firebase Backups
                    </h2>
                    <button
                      onClick={async () => {
                        try {
                          await apiFetch("/api/admin/backups/run", { method: "POST" });
                          notify("ok", "Encrypted Firebase backup completed.");
                          await loadSectionData("backups");
                        } catch (err: any) {
                          notify("err", err.message);
                        }
                      }}
                      className="rounded-lg bg-amber-400 px-3.5 py-2 text-xs font-bold text-[#070D1A]"
                    >
                      Run Encrypted Backup
                    </button>
                  </div>

                  <div className="grid grid-cols-2 gap-3 text-xs border-y border-slate-800 py-3">
                    <div>
                      <span className="text-slate-400">Firebase Backup Env</span>
                      <p className="font-semibold text-white">{backups?.firebaseConfigured ? "Configured" : "Missing Env Vars"}</p>
                    </div>
                    <div>
                      <span className="text-slate-400">AES-256-GCM Key</span>
                      <p className="font-semibold text-white">{backups?.encryptionConfigured ? "Configured" : "Missing BACKUP_ENCRYPTION_KEY"}</p>
                    </div>
                  </div>

                  <div className="space-y-2 text-xs">
                    <p className="font-semibold text-slate-300">Recent Backup Runs</p>
                    {backups?.runs?.length === 0 ? (
                      <p className="text-slate-400">No backup runs recorded yet.</p>
                    ) : (
                      backups?.runs?.map((r: any) => (
                        <div key={r.id} className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-800 bg-[#070D1A] p-3">
                          <div>
                            <p className={`font-semibold ${r.status === "completed" ? "text-emerald-400" : "text-rose-400"}`}>
                              {r.status.toUpperCase()} · {r.trigger_type}
                            </p>
                            <p className="font-mono text-slate-400">{new Date(r.started_at).toLocaleString()}</p>
                            {r.error_message && <p className="text-rose-300 mt-1">{r.error_message}</p>}
                          </div>
                          {r.status === "completed" && (
                            <div className="flex gap-2">
                              <button
                                onClick={async () => {
                                  try {
                                    const res = await apiFetch(`/api/admin/backups/${r.id}/verify`, { method: "POST" });
                                    notify("ok", `Backup verified (${res.sha256Checksum.slice(0, 16)}...)`);
                                  } catch (err: any) {
                                    notify("err", err.message);
                                  }
                                }}
                                className="rounded border border-slate-700 px-2.5 py-1 text-slate-200 hover:border-amber-400"
                              >
                                Verify
                              </button>
                              <button
                                onClick={async () => {
                                  try {
                                    await apiFetch(`/api/admin/backups/${r.id}/restore`, {
                                      method: "POST",
                                      body: JSON.stringify({ confirmPhrase: restorePhrase }),
                                    });
                                    notify("ok", "Database restored from encrypted Firebase backup.");
                                  } catch (err: any) {
                                    notify("err", err.message);
                                  }
                                }}
                                className="rounded border border-rose-500/40 px-2.5 py-1 text-rose-300"
                              >
                                Restore
                              </button>
                            </div>
                          )}
                        </div>
                      ))
                    )}
                    <input
                      type="text"
                      value={restorePhrase}
                      onChange={(e) => setRestorePhrase(e.target.value)}
                      placeholder='Type "RESTORE LUCKY DRAW" before clicking Restore'
                      className="w-full rounded-lg border border-slate-700 bg-[#070D1A] px-3 py-2 text-xs font-mono text-white"
                    />
                  </div>
                </div>

                {/* Settings & Env Monitoring */}
                <div className="rounded-2xl border border-slate-800 bg-[#0B1325] p-6 space-y-4">
                  <div className="flex items-center justify-between">
                    <h2 className="font-display text-lg font-bold text-white flex items-center gap-2">
                      <Settings className="h-5 w-5 text-amber-300" />
                      Application Settings &amp; Alerts
                    </h2>
                    <button
                      onClick={async () => {
                        try {
                          await apiFetch("/api/admin/telegram/test", { method: "POST" });
                          notify("ok", "Test Telegram alert delivered.");
                        } catch (err: any) {
                          notify("err", err.message);
                        }
                      }}
                      className="rounded-lg border border-slate-700 px-3 py-1.5 text-xs font-semibold text-amber-300 hover:border-amber-400"
                    >
                      Test Telegram Alert
                    </button>
                  </div>

                  <div className="grid gap-3 sm:grid-cols-2 text-xs">
                    <div>
                      <label className="block text-slate-400 mb-1">Telebirr Account Holder</label>
                      <input type="text" value={cfgHolder} onChange={(e) => setCfgHolder(e.target.value)} className="w-full rounded-lg border border-slate-700 bg-[#070D1A] px-3 py-2 text-white" />
                    </div>
                    <div>
                      <label className="block text-slate-400 mb-1">Telebirr Phone Number</label>
                      <input type="text" value={cfgPhone} onChange={(e) => setCfgPhone(e.target.value)} className="w-full rounded-lg border border-slate-700 bg-[#070D1A] px-3 py-2 font-mono text-white" />
                    </div>
                    <div>
                      <label className="block text-slate-400 mb-1">Default Entry Price (ETB)</label>
                      <input type="number" value={cfgPrice} onChange={(e) => setCfgPrice(Number(e.target.value))} className="w-full rounded-lg border border-slate-700 bg-[#070D1A] px-3 py-2 font-mono text-white" />
                    </div>
                    <div className="flex flex-col justify-end gap-2">
                      <label className="flex items-center gap-2 text-slate-200">
                        <input type="checkbox" checked={cfgSelfSignup} onChange={(e) => setCfgSelfSignup(e.target.checked)} />
                        Allow Staff Self Sign-Up
                      </label>
                      <label className="flex items-center gap-2 text-slate-200">
                        <input type="checkbox" checked={cfgDemoEnabled} onChange={(e) => setCfgDemoEnabled(e.target.checked)} />
                        Enable Free Demo Mode
                      </label>
                    </div>
                  </div>

                  <button
                    onClick={async () => {
                      try {
                        await apiFetch("/api/admin/settings", {
                          method: "PUT",
                          body: JSON.stringify({
                            accountHolder: cfgHolder,
                            phoneNumber: cfgPhone,
                            defaultEntryPriceEtb: cfgPrice,
                            allowStaffSelfSignup: cfgSelfSignup,
                            demoModeEnabled: cfgDemoEnabled,
                          }),
                        });
                        notify("ok", "Application settings saved.");
                      } catch (err: any) {
                        notify("err", err.message);
                      }
                    }}
                    className="rounded-xl bg-amber-400 px-5 py-2 text-xs font-bold text-[#070D1A]"
                  >
                    Save Settings
                  </button>

                  {settingsData?.envStatus && (
                    <div className="border-t border-slate-800 pt-4 text-xs space-y-1.5">
                      <p className="font-semibold text-slate-300">Server Environment Readiness</p>
                      {Object.entries(settingsData.envStatus).map(([k, v]) => (
                        <div key={k} className="flex justify-between font-mono">
                          <span className="text-slate-400">{k}</span>
                          <span className={v ? "text-emerald-400" : "text-amber-300"}>
                            {v ? "CONFIGURED" : "UNSET"}
                          </span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </div>
            </div>
          )}
        </main>
      </div>
    </div>
  );
}

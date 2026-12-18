import { useEffect, useState } from "react";
import type { AuthUser, BootstrapStatus } from "./types/luckyDraw";
import { apiFetch, setMemoryToken } from "./services/api";
import { AuthPage } from "./pages/AuthPage";
import { StaffPortal } from "./pages/StaffPortal";
import { SuperAdminDashboard } from "./pages/SuperAdminDashboard";

export default function App() {
  const [bootstrap, setBootstrap] = useState<BootstrapStatus | null>(null);
  const [user, setUser] = useState<AuthUser | null>(null);
  const [initializing, setInitializing] = useState(true);

  const loadBootstrap = async () => {
    const status = await apiFetch<BootstrapStatus>("/api/auth/bootstrap-status");
    setBootstrap(status);
  };

  useEffect(() => {
    (async () => {
      try {
        await loadBootstrap();
        try {
          const me = await apiFetch<{ user: AuthUser }>("/api/auth/me");
          setUser(me.user);
        } catch {
          setUser(null);
        }
      } catch (err: any) {
        setBootstrap({
          dbConfigured: false,
          dbError: err?.message || "API unavailable",
          needsSuperAdminSetup: false,
          allowStaffSelfSignup: false,
        });
      } finally {
        setInitializing(false);
      }
    })();
  }, []);

  const handleLogout = async () => {
    try {
      await apiFetch("/api/auth/logout", { method: "POST" });
    } catch {
      // ignore
    }
    setMemoryToken(null);
    setUser(null);
  };

  if (initializing || !bootstrap) {
    return (
      <div className="min-h-screen bg-[#070D1A] flex items-center justify-center text-sm text-slate-300">
        Loading Digaf Staff Lucky Draw...
      </div>
    );
  }

  if (!user) {
    return (
      <AuthPage
        bootstrap={bootstrap}
        onAuthenticated={setUser}
        onRefreshBootstrap={loadBootstrap}
      />
    );
  }

  if (user.role === "super_admin") {
    return <SuperAdminDashboard user={user} onLogout={handleLogout} />;
  }

  return <StaffPortal user={user} onLogout={handleLogout} />;
}

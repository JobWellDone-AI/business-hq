import { useState } from "react";
import { NavLink, Outlet } from "react-router-dom";
import { useAuth } from "../contexts/AuthContext";
import QuickAdd from "./QuickAdd";
import NotificationsBell from "./NotificationsBell";
import ChangePasswordDialog from "./ChangePasswordDialog";
import ClockButton from "./ClockButton";
import CallBar from "./CallBar";
import { APP_NAME, IN_APP_PHONE, LOGO_URL, NAV_LABELS, USE_COMPANIES } from "../lib/brand";
import { ROLE_LABELS } from "../lib/seedNames";

const navItems = [
  { to: "/", label: NAV_LABELS.dashboard },
  { to: "/companies", label: NAV_LABELS.companies },
  { to: "/deals", label: NAV_LABELS.deals },
  { to: "/follow-up", label: NAV_LABELS.followUp },
  { to: "/inbox", label: NAV_LABELS.inbox },
  { to: "/tasks", label: NAV_LABELS.tasks },
  { to: "/calendar", label: NAV_LABELS.calendar },
  { to: "/automations", label: NAV_LABELS.automations },
  { to: "/settings", label: NAV_LABELS.settings },
].filter((item) => (USE_COMPANIES || item.to !== "/companies") && (IN_APP_PHONE || item.to !== "/inbox"));

export default function Layout() {
  const { session, profile, signOut } = useAuth();
  const [quickAddOpen, setQuickAddOpen] = useState(false);
  const [passwordOpen, setPasswordOpen] = useState(false);
  const displayName = profile?.full_name ?? session?.user.email ?? "";

  return (
    <div className="min-h-screen bg-canvas text-slate-900">
      <header className="bg-ink text-white">
        <div className="flex h-14 items-center gap-6 px-4 lg:px-6">
          <span className="flex shrink-0 items-center gap-2.5">
            {LOGO_URL ? (
              <img src={LOGO_URL} alt={APP_NAME} className="h-6 w-auto" />
            ) : (
              <span className="text-base font-bold tracking-tight text-white">{APP_NAME}</span>
            )}
          </span>
          <nav className="flex min-w-0 items-center gap-1 overflow-x-auto">
            {navItems.map(({ to, label }) => (
              <NavLink
                key={to}
                to={to}
                end={to === "/"}
                className={({ isActive }) =>
                  `shrink-0 whitespace-nowrap rounded-full px-3 py-1.5 text-sm font-semibold transition-colors ${
                    isActive
                      ? "bg-accent text-ink"
                      : "text-slate-300 hover:bg-slate-800 hover:text-white"
                  }`
                }
              >
                {label}
              </NavLink>
            ))}
          </nav>
          <div className="ml-auto flex shrink-0 items-center gap-3">
            {IN_APP_PHONE && <ClockButton />}
            {session && <NotificationsBell userId={session.user.id} />}
            <button
              type="button"
              onClick={() => setQuickAddOpen(true)}
              className="rounded-full border-2 border-accent bg-accent px-3 py-1 text-sm font-bold text-ink hover:brightness-110"
            >
              + Quick Add
            </button>
            <button
              type="button"
              onClick={() => setPasswordOpen(true)}
              title="Change password"
              className="rounded-full px-2 py-1 text-sm text-slate-300 hover:bg-slate-800 hover:text-white"
            >
              {displayName}
              {profile && (
                <span className="ml-1.5 rounded bg-slate-800 px-1.5 py-0.5 font-mono text-[10px] font-bold uppercase tracking-widest text-slate-400">
                  {ROLE_LABELS[profile.role] ?? profile.role}
                </span>
              )}
            </button>
            <button
              type="button"
              onClick={() => void signOut()}
              className="flex items-center gap-1.5 rounded-full border border-slate-600 px-3 py-1 text-sm font-medium text-slate-300 hover:border-spark hover:text-spark"
            >
              <svg
                viewBox="0 0 20 20"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.8"
                strokeLinecap="round"
                strokeLinejoin="round"
                className="h-4 w-4"
                aria-hidden
              >
                <path d="M8 4H5a1 1 0 0 0-1 1v10a1 1 0 0 0 1 1h3M13 14l4-4-4-4M17 10H8" />
              </svg>
              Log out
            </button>
          </div>
        </div>
      </header>
      <main className="px-4 py-8 lg:px-6">
        <Outlet />
      </main>
      {IN_APP_PHONE && <CallBar />}
      <QuickAdd open={quickAddOpen} onClose={() => setQuickAddOpen(false)} />
      {passwordOpen && (
        <ChangePasswordDialog onClose={() => setPasswordOpen(false)} />
      )}
    </div>
  );
}

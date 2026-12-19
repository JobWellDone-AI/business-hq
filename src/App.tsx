import { HashRouter, Route, Routes } from "react-router-dom";
import { AuthProvider, useAuth } from "./contexts/AuthContext";
import Layout from "./components/Layout";
import { DialerProvider } from "./contexts/DialerContext";
import Automations from "./pages/Automations";
import Calendar from "./pages/Calendar";
import Companies from "./pages/Companies";
import CompanyDetail from "./pages/CompanyDetail";
import Dashboard from "./pages/Dashboard";
import Deals from "./pages/Deals";
import DealDetail from "./pages/deal/DealDetail";
import DealsImport from "./pages/DealsImport";
import FollowUp from "./pages/FollowUp";
import Inbox from "./pages/Inbox";
import Login from "./pages/Login";
import SetPassword from "./pages/SetPassword";
import Settings from "./pages/Settings";
import Tasks from "./pages/Tasks";
import { IN_APP_PHONE } from "./lib/brand";

function AuthGate() {
  const { session, profile, loading, passwordSetupReason, signOut } = useAuth();

  if (loading) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-slate-50 text-sm text-slate-400">
        Loading…
      </div>
    );
  }

  if (!session) return <Login />;
  if (passwordSetupReason) return <SetPassword reason={passwordSetupReason} />;

  // The database already refuses them (0018); this is the clear message.
  if (profile && !profile.is_active) {
    return (
      <div className="flex min-h-screen flex-col items-center justify-center gap-3 bg-slate-50 text-sm text-slate-600">
        <p>Your access has been turned off. Ask the account owner to turn it back on.</p>
        <button type="button" onClick={() => void signOut()} className="font-medium text-emerald-700 hover:underline">
          Sign out
        </button>
      </div>
    );
  }

  return (
    <HashRouter>
      <Routes>
        <Route
          element={
            IN_APP_PHONE ? (
              <DialerProvider>
                <Layout />
              </DialerProvider>
            ) : (
              <Layout />
            )
          }
        >
          <Route index element={<Dashboard />} />
          <Route path="companies" element={<Companies />} />
          <Route path="companies/:id" element={<CompanyDetail />} />
          <Route path="deals" element={<Deals />} />
          <Route path="deals/import" element={<DealsImport />} />
          <Route path="deals/:id" element={<DealDetail />} />
          <Route path="follow-up" element={<FollowUp />} />
          {IN_APP_PHONE && <Route path="inbox" element={<Inbox />} />}
          <Route path="tasks" element={<Tasks />} />
          <Route path="calendar" element={<Calendar />} />
          <Route path="automations" element={<Automations />} />
          <Route path="settings" element={<Settings />} />
        </Route>
      </Routes>
    </HashRouter>
  );
}

export default function App() {
  return (
    <AuthProvider>
      <AuthGate />
    </AuthProvider>
  );
}

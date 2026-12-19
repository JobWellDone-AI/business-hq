import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useState,
  type ReactNode,
} from "react";
import type { Session, User } from "@supabase/supabase-js";
import { authLinkType, supabase } from "../lib/supabase";
import type { Tables } from "../lib/database.types";

export type Profile = Tables<"profiles">;

// Why the user has to choose a password before using the app:
// - invite:   came in through a Supabase "Invite user" email (no password yet)
// - recovery: came in through a "Forgot password?" email
// - temp:     account was made in Settings with a temporary password
export type PasswordSetupReason = "invite" | "recovery" | "temp";

interface AuthContextValue {
  session: Session | null;
  profile: Profile | null;
  loading: boolean;
  passwordSetupReason: PasswordSetupReason | null;
  signIn: (email: string, password: string) => Promise<string | null>;
  signOut: () => Promise<void>;
  sendPasswordReset: (email: string) => Promise<string | null>;
  setPassword: (password: string) => Promise<string | null>;
  refreshProfile: () => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

// The flags live in user_metadata so they follow the account, not the
// browser: an invited VA who closes the tab still gets the prompt next time.
function setupReasonFor(user: User): PasswordSetupReason | null {
  const meta = user.user_metadata ?? {};
  if (meta.must_change_password === true) return "temp";
  if (user.invited_at && meta.password_set !== true) return "invite";
  return null;
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const [session, setSession] = useState<Session | null>(null);
  const [profile, setProfile] = useState<Profile | null>(null);
  const [loading, setLoading] = useState(true);
  const [linkReason, setLinkReason] = useState<PasswordSetupReason | null>(
    authLinkType === "recovery"
      ? "recovery"
      : authLinkType === "invite"
        ? "invite"
        : null
  );

  const loadProfile = useCallback(async (userId: string) => {
    const { data } = await supabase
      .from("profiles")
      .select("*")
      .eq("id", userId)
      .single();
    setProfile(data);
  }, []);

  useEffect(() => {
    supabase.auth.getSession().then(async ({ data: { session } }) => {
      setSession(session);
      if (session) await loadProfile(session.user.id);
      setLoading(false);
    });

    const {
      data: { subscription },
    } = supabase.auth.onAuthStateChange((event, session) => {
      if (event === "PASSWORD_RECOVERY") setLinkReason("recovery");
      setSession(session);
      if (session) {
        void loadProfile(session.user.id);
      } else {
        setProfile(null);
        setLinkReason(null);
      }
    });

    return () => subscription.unsubscribe();
  }, [loadProfile]);

  const signIn = useCallback(async (email: string, password: string) => {
    const { error } = await supabase.auth.signInWithPassword({
      email,
      password,
    });
    if (!error) return null;
    return error.message === "Invalid login credentials"
      ? "That email and password don't match. Try again, or use “Forgot password?”."
      : error.message;
  }, []);

  const signOut = useCallback(async () => {
    await supabase.auth.signOut();
  }, []);

  const sendPasswordReset = useCallback(async (email: string) => {
    const { error } = await supabase.auth.resetPasswordForEmail(email, {
      redirectTo: window.location.origin,
    });
    return error ? error.message : null;
  }, []);

  const setPassword = useCallback(async (password: string) => {
    const { error } = await supabase.auth.updateUser({
      password,
      data: { password_set: true, must_change_password: false },
    });
    if (error) return error.message;
    setLinkReason(null);
    return null;
  }, []);

  const refreshProfile = useCallback(async () => {
    if (session) await loadProfile(session.user.id);
  }, [session, loadProfile]);

  const passwordSetupReason = session
    ? (linkReason ?? setupReasonFor(session.user))
    : null;

  return (
    <AuthContext.Provider
      value={{
        session,
        profile,
        loading,
        passwordSetupReason,
        signIn,
        signOut,
        sendPasswordReset,
        setPassword,
        refreshProfile,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error("useAuth must be used within AuthProvider");
  return ctx;
}

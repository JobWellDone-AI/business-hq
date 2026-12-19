import { createClient } from "@supabase/supabase-js";
import type { Database } from "./database.types";

const supabaseUrl = import.meta.env.VITE_SUPABASE_URL;
const supabaseAnonKey = import.meta.env.VITE_SUPABASE_ANON_KEY;

if (!supabaseUrl || !supabaseAnonKey) {
  throw new Error(
    "Missing Supabase config: set VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY in .env (see .env.example)"
  );
}

// Invite and password-reset emails land on the app with
// #access_token=…&type=invite|recovery in the URL. The client signs the user
// in from that hash and then clears it, so read the link type first: these
// users have no password of their own yet and must pick one.
export const authLinkType = new URLSearchParams(
  window.location.hash.slice(1)
).get("type");

export const supabase = createClient<Database>(supabaseUrl, supabaseAnonKey);

// Isolated client for creating new accounts (owner inviting a VA).
// signUp on the main client would replace the owner's session with the
// new user's; this one never persists a session, so the owner stays
// logged in.
export function createSignupClient() {
  return createClient<Database>(supabaseUrl, supabaseAnonKey, {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
      storageKey: "nxhq-signup",
    },
  });
}

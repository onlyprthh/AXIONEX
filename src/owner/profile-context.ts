import { createContext, useContext } from "react";

export interface OwnerProfileValue {
  name: string;
  email: string;
  avatar: string | null;
  avatarStyle?: "graphite" | "silver" | "google";
  avatarStored?: boolean;
  saveAvatar?: (style: "graphite" | "silver" | "google") => Promise<void>;
  signOut: (keepPending?: boolean) => Promise<void>;
}

export type OwnerAccessState = "checking" | "authorized" | "required" | "denied" | "error";

/**
 * What the chart header needs to offer sign-in/out. The profile is null
 * when no owner session is active — the chart still renders (A-036
 * addendum: no login page blocks it) and the header offers "Sign in".
 * The embeddable chart library remains independent of the hosted auth client.
 */
export interface OwnerAuthValue {
  /** The verified owner profile, or null when no owner session is active. */
  profile: OwnerProfileValue | null;
  /** Start the Google sign-in flow (available even when signed out). */
  signIn: () => Promise<void>;
  signingIn: boolean;
  /** The latest auth/sign-in message, if any. */
  message: string;
  /** The session-restore state. */
  access: OwnerAccessState;
  /**
   * True when the latest completed sign-in was rejected as non-owner.
   * Persists after the denied session is cleared from storage (so the
   * header sign-in can explain why) and clears on a fresh sign-in or a
   * successful authorization.
   */
  denied: boolean;
  /** False when the workstation has no auth configuration at all. */
  authAvailable: boolean;
  /** Retry the saved-session restore (only meaningful when access is "error"). */
  retryRestore: () => void;
}

const OwnerProfileContext = createContext<OwnerAuthValue | null>(null);
export const OwnerProfileProvider = OwnerProfileContext.Provider;
export function useOwnerProfile() {
  return useContext(OwnerProfileContext);
}

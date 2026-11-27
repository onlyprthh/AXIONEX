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

// The embeddable chart library remains independent of the hosted auth client.
const OwnerProfileContext = createContext<OwnerProfileValue | null>(null);
export const OwnerProfileProvider = OwnerProfileContext.Provider;
export function useOwnerProfile() {
  return useContext(OwnerProfileContext);
}

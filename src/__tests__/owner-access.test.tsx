import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type { ComponentType, ReactNode } from "react";
import { useOwnerProfile } from "../owner/profile-context.ts";

function ProfileProbe() {
  const owner = useOwnerProfile();
  return <button type="button" onClick={() => { void owner?.signOut(); }}>End owner session</button>;
}

const auth = vi.hoisted(() => {
  let notify: (event: string, session: unknown) => void = () => {};
  return {
    emit: (session: unknown) => notify("INITIAL_SESSION", session),
    signInWithOAuth: vi.fn(async () => ({ error: null })),
    updateUser: vi.fn(async () => ({ error: null })),
    signOut: vi.fn(async () => { notify("SIGNED_OUT", null); return { error: null }; }),
    onAuthStateChange: (handler: typeof notify) => {
      notify = handler;
      return { data: { subscription: { unsubscribe: () => { notify = () => {}; } } } };
    },
  };
});

vi.mock("@supabase/auth-js", () => ({
  GoTrueClient: class {
    onAuthStateChange = auth.onAuthStateChange;
    signInWithOAuth = auth.signInWithOAuth;
    signOut = auth.signOut;
    updateUser = auth.updateUser;
  },
}));

let OwnerAccess: ComponentType<{ children: ReactNode }>;

beforeAll(async () => {
  vi.stubEnv("VITE_SUPABASE_URL", "https://owner-project.supabase.co");
  vi.stubEnv("VITE_SUPABASE_ANON_KEY", "sb_publishable_test");
  ({ OwnerAccess } = await import("../owner/OwnerAccess.tsx"));
  vi.unstubAllEnvs();
});

afterEach(() => { auth.signInWithOAuth.mockClear(); auth.signOut.mockClear(); });

describe("private workstation access", () => {
  it("opens directly when the persisted session carries the owner claim", () => {
    render(<OwnerAccess><div>Workspace</div></OwnerAccess>);
    expect(screen.queryByText("Workspace")).toBeNull();
    act(() => auth.emit({ user: { app_metadata: { nexus_owner: true }, user_metadata: { workstation_avatar: "graphite" } } }));
    expect(screen.getByText("Workspace")).toBeVisible();
    expect(screen.queryByRole("button", { name: /Sign in with Google/ })).toBeNull();
  });

  it("signs out through the actual auth client and returns to the login screen", async () => {
    render(<OwnerAccess><ProfileProbe /></OwnerAccess>);
    act(() => auth.emit({ user: { app_metadata: { nexus_owner: true }, user_metadata: { workstation_avatar: "graphite" } } }));
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "End owner session" })));
    expect(auth.signOut).toHaveBeenCalledWith({ scope: "local" });
    expect(screen.getByRole("button", { name: /Sign in with Google/ })).toBeVisible();
    expect(screen.queryByText("End owner session")).toBeNull();
  });

  it("blocks non-owner sessions and offers Google sign-in", async () => {
    render(<OwnerAccess><div>Workspace</div></OwnerAccess>);
    act(() => auth.emit({ user: { app_metadata: {}, user_metadata: { nexus_owner: true } } }));
    expect(screen.queryByText("Workspace")).toBeNull();
    expect(screen.getByRole("alert")).toHaveTextContent("no workstation access");
    fireEvent.click(screen.getByRole("button", { name: /Sign in with Google/ }));
    expect(auth.signInWithOAuth).toHaveBeenCalledWith({
      provider: "google",
      options: { redirectTo: expect.any(String) },
    });
  });
});

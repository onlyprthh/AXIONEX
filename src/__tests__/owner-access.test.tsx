import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { useState, type ComponentType, type ReactNode } from "react";
import { useOwnerProfile } from "../owner/profile-context.ts";
import { OwnerProfile } from "../owner/OwnerProfile.tsx";

function ProfileProbe() {
  const auth = useOwnerProfile();
  return (
    <div>
      <div>{auth?.profile ? `Owner: ${auth.profile.name}` : "signed out"}</div>
      {auth?.denied && <div>denied</div>}
      {auth?.profile && <button type="button" onClick={() => { void auth.profile?.signOut(); }}>End owner session</button>}
    </div>
  );
}

const auth = vi.hoisted(() => {
  let notify: (event: string, session: unknown) => void = () => {};
  return {
    getSession: vi.fn(async () => ({ data: { session: null as unknown }, error: null })),
    getUser: vi.fn(async (_token?: string) => ({ data: { user: null as unknown }, error: null })),
    signInWithOAuth: vi.fn(async () => ({ error: null })),
    updateUser: vi.fn(async () => ({ error: null })),
    signOut: vi.fn(async () => { notify("SIGNED_OUT", null); return { error: null }; }),
    changeSession: (session: unknown) => { notify("SIGNED_IN", session); },
    onAuthStateChange: (handler: typeof notify) => {
      notify = handler;
      return { data: { subscription: { unsubscribe: () => { notify = () => {}; } } } };
    },
  };
});

vi.mock("@supabase/auth-js", () => ({
  GoTrueClient: class {
    getSession = auth.getSession;
    getUser = auth.getUser;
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

afterEach(() => { auth.signInWithOAuth.mockClear(); auth.signOut.mockClear(); auth.getUser.mockReset(); });
const ownerSession = { access_token: "owner-fixture-token", user: { id: "7d25ea41-6e15-4047-b12c-6aa4f4e17dd7", email: "cyberproggrame@gmail.com", app_metadata: { nexus_owner: true }, user_metadata: { workstation_avatar: "graphite" } } };

describe("private workstation access", () => {
  it("opens the workspace immediately and attaches the owner profile once the server verifies the persisted session", async () => {
    auth.getUser.mockResolvedValueOnce({ data: { user: ownerSession.user }, error: null });
    auth.getSession.mockResolvedValueOnce({ data: { session: ownerSession }, error: null });
    render(<OwnerAccess><><div>Workspace</div><ProfileProbe /></></OwnerAccess>);
    // A-036 addendum: no login page blocks the chart — it is visible while
    // the session is still being checked.
    expect(screen.getByText("Workspace")).toBeVisible();
    expect(screen.getByText("signed out")).toBeVisible();
    expect(await screen.findByText("Owner: cyberproggrame@gmail.com")).toBeVisible();
    expect(auth.getUser).toHaveBeenCalledWith(ownerSession.access_token);
    expect(screen.queryByRole("button", { name: /Sign in with Google/ })).toBeNull();
  });

  it("rejects a locally approved claim revoked by the server, keeps the workspace open and clears the denied session", async () => {
    auth.getSession.mockResolvedValueOnce({ data: { session: ownerSession }, error: null });
    auth.getUser.mockResolvedValueOnce({ data: { user: { ...ownerSession.user, app_metadata: { nexus_owner: false } } }, error: null });
    render(<OwnerAccess><><div>Workspace</div><ProfileProbe /></></OwnerAccess>);
    expect(screen.getByText("Workspace")).toBeVisible();
    expect(await screen.findByText("denied")).toBeVisible();
    expect(screen.getByText("signed out")).toBeVisible();
    // The denied session must not linger in storage: the data layer syncs
    // by stored user id and would otherwise keep serving the owner's
    // drawings to the revoked session.
    expect(auth.signOut).toHaveBeenCalledWith({ scope: "local" });
  });

  it("signs out through the actual auth client and keeps the workspace open unsigned-in", async () => {
    auth.getUser.mockResolvedValueOnce({ data: { user: ownerSession.user }, error: null });
    auth.getSession.mockResolvedValueOnce({ data: { session: ownerSession }, error: null });
    render(<OwnerAccess><ProfileProbe /></OwnerAccess>);
    const signOut = await screen.findByRole("button", { name: "End owner session" });
    await act(async () => fireEvent.click(signOut));
    expect(auth.signOut).toHaveBeenCalledWith({ scope: "local" });
    expect(screen.getByText("signed out")).toBeVisible();
    expect(screen.queryByRole("button", { name: "End owner session" })).toBeNull();
  });

  it("unmounts the protected workspace when the authenticated identity changes", async () => {
    function SessionWorkspace() {
      const [value, setValue] = useState("");
      return <input aria-label="Workspace session draft" value={value} onChange={(event) => setValue(event.target.value)} />;
    }
    auth.getUser.mockResolvedValueOnce({ data: { user: ownerSession.user }, error: null });
    auth.getSession.mockResolvedValueOnce({ data: { session: ownerSession }, error: null });
    render(<OwnerAccess><><SessionWorkspace /><ProfileProbe /></></OwnerAccess>);
    const draft = await screen.findByRole("textbox", { name: "Workspace session draft" });
    fireEvent.change(draft, { target: { value: "first owner draft" } });
    await act(async () => auth.changeSession({
      user: { ...ownerSession.user, id: "22222222-2222-4222-8222-222222222222" },
    }));
    // The workspace remounts fresh (the per-user draft is discarded) and
    // stays open unsigned-in; the denial is recorded for the header sign-in.
    const fresh = await screen.findByRole("textbox", { name: "Workspace session draft" });
    expect(fresh).toHaveValue("");
    expect(screen.getByText("denied")).toBeVisible();
    expect(screen.getByText("signed out")).toBeVisible();
  });

  it("rejects a different email even if the session has the owner flag and owner ID", async () => {
    auth.getSession.mockResolvedValueOnce({ data: { session: { user: { ...ownerSession.user, email: "other@example.com" } } }, error: null });
    render(<OwnerAccess><><div>Workspace</div><ProfileProbe /></></OwnerAccess>);
    expect(screen.getByText("Workspace")).toBeVisible();
    expect(await screen.findByText("denied")).toBeVisible();
    expect(screen.getByText("signed out")).toBeVisible();
  });

  it("blocks non-owner sessions and offers Google sign-in from the header", async () => {
    auth.getSession.mockResolvedValueOnce({ data: { session: { user: { app_metadata: {}, user_metadata: { nexus_owner: true } } } }, error: null });
    render(<OwnerAccess><OwnerProfile onSettings={() => {}} /></OwnerAccess>);
    const signIn = await screen.findByRole("button", { name: /^Sign in$/ });
    expect(signIn).toBeVisible();
    fireEvent.click(signIn);
    expect(await screen.findByRole("alert")).toHaveTextContent("no workstation access");
    fireEvent.click(screen.getByRole("button", { name: /Sign in with Google/ }));
    expect(auth.signInWithOAuth).toHaveBeenCalledWith({
      provider: "google",
      options: { redirectTo: expect.any(String), queryParams: { login_hint: "cyberproggrame@gmail.com", prompt: "select_account" } },
    });
  });
});

import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { useState, type ComponentType, type ReactNode } from "react";
import { useOwnerProfile } from "../owner/profile-context.ts";

function ProfileProbe() {
  const owner = useOwnerProfile();
  return <button type="button" onClick={() => { void owner?.signOut(); }}>End owner session</button>;
}

const auth = vi.hoisted(() => {
  let notify: (event: string, session: unknown) => void = () => {};
  return {
    getSession: vi.fn(async () => ({ data: { session: null as unknown }, error: null })),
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
const ownerSession = { user: { id: "7d25ea41-6e15-4047-b12c-6aa4f4e17dd7", email: "cyberproggrame@gmail.com", app_metadata: { nexus_owner: true }, user_metadata: { workstation_avatar: "graphite" } } };

describe("private workstation access", () => {
  it("opens directly when the persisted session carries the owner claim", async () => {
    auth.getSession.mockResolvedValueOnce({ data: { session: ownerSession }, error: null });
    render(<OwnerAccess><div>Workspace</div></OwnerAccess>);
    expect(screen.queryByText("Workspace")).toBeNull();
    expect(await screen.findByText("Workspace")).toBeVisible();
    expect(screen.queryByRole("button", { name: /Sign in with Google/ })).toBeNull();
  });

  it("signs out through the actual auth client and returns to the login screen", async () => {
    auth.getSession.mockResolvedValueOnce({ data: { session: ownerSession }, error: null });
    render(<OwnerAccess><ProfileProbe /></OwnerAccess>);
    const signOut = await screen.findByRole("button", { name: "End owner session" });
    await act(async () => fireEvent.click(signOut));
    expect(auth.signOut).toHaveBeenCalledWith({ scope: "local" });
    expect(screen.getByRole("button", { name: /Sign in with Google/ })).toBeVisible();
    expect(screen.queryByText("End owner session")).toBeNull();
  });

  it("unmounts the protected workspace when the authenticated identity changes", async () => {
    function SessionWorkspace() {
      const [value, setValue] = useState("");
      return <input aria-label="Workspace session draft" value={value} onChange={(event) => setValue(event.target.value)} />;
    }
    auth.getSession.mockResolvedValueOnce({ data: { session: ownerSession }, error: null });
    render(<OwnerAccess><SessionWorkspace /></OwnerAccess>);
    const draft = await screen.findByRole("textbox", { name: "Workspace session draft" });
    fireEvent.change(draft, { target: { value: "first owner draft" } });
    await act(async () => auth.changeSession({
      user: { ...ownerSession.user, id: "22222222-2222-4222-8222-222222222222" },
    }));
    expect(screen.queryByRole("textbox", { name: "Workspace session draft" })).toBeNull();
    expect(screen.getByRole("alert")).toHaveTextContent("no workstation access");
  });

  it("rejects a different email even if the session has the owner flag and owner ID", async () => {
    auth.getSession.mockResolvedValueOnce({ data: { session: { user: { ...ownerSession.user, email: "other@example.com" } } }, error: null });
    render(<OwnerAccess><div>Workspace</div></OwnerAccess>);
    expect(await screen.findByRole("alert")).toHaveTextContent("no workstation access");
    expect(screen.queryByText("Workspace")).toBeNull();
  });

  it("blocks non-owner sessions and offers Google sign-in", async () => {
    auth.getSession.mockResolvedValueOnce({ data: { session: { user: { app_metadata: {}, user_metadata: { nexus_owner: true } } } }, error: null });
    render(<OwnerAccess><div>Workspace</div></OwnerAccess>);
    expect(await screen.findByRole("alert")).toHaveTextContent("no workstation access");
    expect(screen.queryByText("Workspace")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /Sign in with Google/ }));
    expect(auth.signInWithOAuth).toHaveBeenCalledWith({
      provider: "google",
      options: { redirectTo: expect.any(String), queryParams: { login_hint: "cyberproggrame@gmail.com", prompt: "select_account" } },
    });
  });
});

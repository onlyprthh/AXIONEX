import { ChevronDown, LogOut, Settings, UserRound } from "lucide-react";
import { useState } from "react";
import { useSyncStatus } from "../hooks/useSyncStatus.ts";
import { MenuDivider, MenuItem, Popover } from "../pages/chart/ui.tsx";
import { useOwnerProfile } from "./profile-context.ts";

/** The Google "G" mark, as on the former sign-in page. */
function GoogleMark() {
  return (
    <svg aria-hidden="true" width="18" height="18" viewBox="0 0 48 48">
      <path fill="#FFC107" d="M43.6 20.1H42V20H24v8h11.3C33.7 32.7 29.2 36 24 36c-6.6 0-12-5.4-12-12s5.4-12 12-12c3.1 0 5.9 1.2 8 3l5.7-5.7C34.5 6.1 29.5 4 24 4 13 4 4 13 4 24s9 20 20 20 20-9 20-20c0-1.3-.1-2.6-.4-3.9z" />
      <path fill="#FF3D00" d="M6.3 14.7l6.6 4.8C14.7 15.1 19 12 24 12c3.1 0 5.9 1.2 8 3l5.7-5.7C34.5 6.1 29.5 4 24 4 16.3 4 9.7 8.3 6.3 14.7z" />
      <path fill="#4CAF50" d="M24 44c5.2 0 9.9-2 13.4-5.2l-6.2-5.2C29.2 35.1 26.7 36 24 36c-5.2 0-9.6-3.3-11.3-8l-6.5 5C9.5 39.6 16.2 44 24 44z" />
      <path fill="#1976D2" d="M43.6 20.1H42V20H24v8h11.3c-.8 2.2-2.2 4.2-4.1 5.6l6.2 5.2C36.9 39.2 44 34 44 24c0-1.3-.1-2.6-.4-3.9z" />
    </svg>
  );
}

export function OwnerProfile({ onSettings, compact }: {
  onSettings: () => void;
  // Compact (layout v2): the profile lives at the foot of the 43px app
  // rail, so the trigger is an icon-only 36px button and its menu opens
  // to the right of the rail instead of below the header.
  compact?: boolean;
}) {
  const auth = useOwnerProfile();
  const sync = useSyncStatus();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [allowPending, setAllowPending] = useState(false);
  const [failedAvatar, setFailedAvatar] = useState("");
  const [avatarMessage, setAvatarMessage] = useState("");
  // No auth provider (the embeddable chart library): no sign-in affordance.
  if (!auth) return null;
  const { profile: owner, signIn, signingIn, message, access, denied, authAvailable, retryRestore } = auth;

  async function signOut(keepPending = false) {
    if (!owner || busy) return;
    setBusy(true);
    setError("");
    try {
      await owner.signOut(keepPending);
    } catch (e) {
      const message = e instanceof Error ? e.message : "Sign out failed. Try again.";
      setError(message);
      setAllowPending(message.startsWith("Pending changes"));
    } finally {
      setBusy(false);
    }
  }

  // A-036 addendum: no login page blocks the chart, so the header is where
  // sign-in lives. The chart works unsigned-in (local drawings, market
  // data); signing in restores the private workspace sync.
  if (!owner) {
    return (
      <Popover open={open} onClose={() => { if (!signingIn) setOpen(false); }} align="right" side={compact ? "right" : "bottom"} className="w-[265px]" trigger={
        compact ? (
          <button type="button" aria-label="Sign in" aria-haspopup="menu" aria-expanded={open} title="Sign in" onClick={() => setOpen(!open)}
            className="nexus-profile-trigger flex h-[38px] w-[36px] shrink-0 items-center justify-center rounded text-foreground hover:bg-secondary">
            <UserRound size={18} />
          </button>
        ) : (
          <button type="button" aria-label="Sign in" aria-haspopup="menu" aria-expanded={open} title="Sign in" onClick={() => setOpen(!open)}
            className="nexus-profile-trigger mx-1 flex h-8 shrink-0 items-center rounded px-2.5 text-sm font-medium text-foreground hover:bg-secondary">
            Sign in
          </button>
        )
      }>
        <div className="px-3 py-2">
          <div className="text-sm font-semibold">Sign in</div>
          <div className="mt-1 text-xs text-muted-foreground">Sign in to restore your private workspace.</div>
        </div>
        <MenuDivider />
        <div className="px-3 py-2">
          {!authAvailable ? (
            <p role="alert" className="text-xs leading-relaxed text-foreground">Owner access is unavailable. Check the workstation authentication configuration.</p>
          ) : (
            <>
              {access === "error" && (
                <button type="button" className="mb-2 w-full rounded border border-border px-2 py-1.5 text-xs font-medium hover:bg-secondary" onClick={() => { retryRestore(); }}>Retry saved session</button>
              )}
              {denied && (
                <p role="alert" className="mb-2 text-xs leading-relaxed text-foreground">This Google account has no workstation access. Use the authorized owner account.</p>
              )}
              <button type="button" onClick={() => { void signIn(); }} disabled={signingIn}
                className="flex w-full items-center justify-center gap-2 rounded border border-border bg-secondary px-2 py-2 text-sm font-semibold text-foreground hover:bg-accent disabled:opacity-60">
                <GoogleMark />
                {signingIn ? "Opening Google…" : "Sign in with Google"}
              </button>
              {message && <p role="status" className="mt-2 text-xs leading-relaxed text-muted-foreground">{message}</p>}
            </>
          )}
        </div>
      </Popover>
    );
  }

  return (
    <Popover open={open} onClose={() => { if (!busy) setOpen(false); }} align="right" side={compact ? "right" : "bottom"} className="w-[265px]" trigger={
      <button type="button" aria-label="Account profile" aria-haspopup="menu" aria-expanded={open} title="Account profile" onClick={() => setOpen(!open)}
        className={`nexus-profile-trigger flex h-8 shrink-0 items-center rounded text-foreground hover:bg-secondary${compact ? " w-[36px] justify-center px-0" : " mx-1 gap-1 px-1.5"}`}>
        <span className="grid h-7 w-7 place-items-center overflow-hidden rounded-full border border-border bg-secondary text-xs font-semibold">
          {owner.avatarStyle === "google" && owner.avatar && failedAvatar !== owner.avatar
            ? <img src={owner.avatar} alt="" referrerPolicy="no-referrer" className="h-full w-full object-cover" onError={() => setFailedAvatar(owner.avatar ?? "")} />
            : owner.avatarStyle === "google" ? owner.name.slice(0, 1).toUpperCase() || <UserRound size={15} /> : <svg viewBox="0 0 32 32" className="h-full w-full" aria-hidden="true"><rect width="32" height="32" fill={owner.avatarStyle === "silver" ? "#d5d7da" : "#24272a"} /><path d="M5 16 16 7l11 9-11 9Z M5 21l11 8 11-8" fill="none" stroke={owner.avatarStyle === "silver" ? "#34383d" : "#d5d7da"} strokeWidth="1.5" strokeLinejoin="round"/></svg>}
        </span>
        {!compact && (<>
          <span className="nexus-profile-name">{owner.name.split(" ")[0]}</span>
          <ChevronDown size={12} aria-hidden="true" />
        </>)}
      </button>
    }>
      <div className="px-3 py-2">
        <div className="truncate text-sm font-semibold">{owner.name}</div>
        {owner.email && <div className="truncate text-xs text-muted-foreground">{owner.email}</div>}
        <div className="mt-2 flex items-center gap-1.5 text-xs"><span className="h-2 w-2 rounded-full bg-emerald-500" />Authorized owner</div>
      </div>
      <MenuDivider />
      <div className="px-3 py-2 text-xs">
        <div className="font-medium">Last sync status</div>
        <div className="mt-1 break-words text-muted-foreground">{sync.detail}</div>
      </div>
      <MenuDivider />
      {owner.saveAvatar && <div className="px-3 py-2 text-xs"><div className="mb-2 font-medium">Profile image {owner.avatarStored ? "· Saved" : "· Local preview"}</div><div className="flex gap-1">{(["graphite","silver","google"] as const).map(style => <button type="button" key={style} disabled={busy} aria-pressed={owner.avatarStyle === style} className="rounded border border-border px-2 py-1 hover:bg-secondary" onClick={() => { setBusy(true);setAvatarMessage("");void owner.saveAvatar?.(style).then(()=>setAvatarMessage("Saved to Supabase")).catch(()=>setAvatarMessage("Avatar save failed")).finally(()=>setBusy(false)); }}>{style}</button>)}</div>{avatarMessage&&<div role="status" className="mt-2 text-muted-foreground">{avatarMessage}</div>}</div>}
      <MenuItem onClick={() => {setOpen(false);window.dispatchEvent(new Event("nexus-open-migration"));}}>Data backup and migration</MenuItem>
      <MenuItem icon={<Settings size={16} />} onClick={() => { setOpen(false); onSettings(); }}>Chart settings</MenuItem>
      <MenuItem disabled={busy} icon={<LogOut size={16} />} onClick={() => { void signOut(); }}>{busy ? "Signing out…" : "Sign out"}</MenuItem>
      {error && <div role="alert" className="px-3 py-2 text-xs text-foreground">{error}</div>}
      {allowPending && !busy && <MenuItem onClick={() => { void signOut(true); }}>Sign out, keep local changes</MenuItem>}
    </Popover>
  );
}

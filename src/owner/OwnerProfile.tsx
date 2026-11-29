import { ChevronDown, LogOut, Settings, UserRound } from "lucide-react";
import { useState } from "react";
import { useSyncStatus } from "../hooks/useSyncStatus.ts";
import { MenuDivider, MenuItem, Popover } from "../pages/chart/ui.tsx";
import { useOwnerProfile } from "./profile-context.ts";

export function OwnerProfile({ onSettings }: { onSettings: () => void }) {
  const owner = useOwnerProfile();
  const sync = useSyncStatus();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [allowPending, setAllowPending] = useState(false);
  const [failedAvatar, setFailedAvatar] = useState("");
  const [avatarMessage, setAvatarMessage] = useState("");
  if (!owner) return null;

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

  return (
    <Popover open={open} onClose={() => { if (!busy) setOpen(false); }} align="right" className="w-[265px]" trigger={
      <button type="button" aria-label="Account profile" aria-haspopup="menu" aria-expanded={open} title="Account profile" onClick={() => setOpen(!open)}
        className="nexus-profile-trigger mx-1 flex h-8 shrink-0 items-center gap-1 rounded px-1.5 text-foreground hover:bg-secondary">
        <span className="grid h-7 w-7 place-items-center overflow-hidden rounded-full border border-border bg-secondary text-xs font-semibold">
          {owner.avatarStyle === "google" && owner.avatar && failedAvatar !== owner.avatar
            ? <img src={owner.avatar} alt="" referrerPolicy="no-referrer" className="h-full w-full object-cover" onError={() => setFailedAvatar(owner.avatar ?? "")} />
            : owner.avatarStyle === "google" ? owner.name.slice(0, 1).toUpperCase() || <UserRound size={15} /> : <svg viewBox="0 0 32 32" className="h-full w-full" aria-hidden="true"><rect width="32" height="32" fill={owner.avatarStyle === "silver" ? "#d5d7da" : "#24272a"} /><path d="M5 16 16 7l11 9-11 9Z M5 21l11 8 11-8" fill="none" stroke={owner.avatarStyle === "silver" ? "#34383d" : "#d5d7da"} strokeWidth="1.5" strokeLinejoin="round"/></svg>}
        </span>
        <span className="nexus-profile-name">{owner.name.split(" ")[0]}</span>
        <ChevronDown size={12} aria-hidden="true" />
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
      <MenuItem onClick={() => { setOpen(false); window.open("/overview.html", "_blank", "noopener,noreferrer"); }}>Axionex product overview</MenuItem>
      <MenuItem onClick={() => {setOpen(false);window.dispatchEvent(new Event("nexus-open-migration"));}}>Data backup and migration</MenuItem>
      <MenuItem icon={<Settings size={16} />} onClick={() => { setOpen(false); onSettings(); }}>Chart settings</MenuItem>
      <MenuItem disabled={busy} icon={<LogOut size={16} />} onClick={() => { void signOut(); }}>{busy ? "Signing out…" : "Sign out"}</MenuItem>
      {error && <div role="alert" className="px-3 py-2 text-xs text-foreground">{error}</div>}
      {allowPending && !busy && <MenuItem onClick={() => { void signOut(true); }}>Sign out, keep local changes</MenuItem>}
    </Popover>
  );
}

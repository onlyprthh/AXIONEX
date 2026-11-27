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
          {owner.avatar && failedAvatar !== owner.avatar
            ? <img src={owner.avatar} alt="" referrerPolicy="no-referrer" className="h-full w-full object-cover" onError={() => setFailedAvatar(owner.avatar ?? "")} />
            : owner.name.slice(0, 1).toUpperCase() || <UserRound size={15} />}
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
      <MenuItem icon={<Settings size={16} />} onClick={() => { setOpen(false); onSettings(); }}>Chart settings</MenuItem>
      <MenuItem disabled={busy} icon={<LogOut size={16} />} onClick={() => { void signOut(); }}>{busy ? "Signing out…" : "Sign out"}</MenuItem>
      {error && <div role="alert" className="px-3 py-2 text-xs text-foreground">{error}</div>}
      {allowPending && !busy && <MenuItem onClick={() => { void signOut(true); }}>Sign out, keep local changes</MenuItem>}
    </Popover>
  );
}

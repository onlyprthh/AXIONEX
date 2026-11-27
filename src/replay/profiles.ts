import { uid } from "../lib/uid.ts";
import { PaperAccount, type PaperAccountState } from "./paper.ts";
import {
  ownerId,
  replayProfilesCollection,
  type ReplayProfileRow,
} from "../services/persistence.ts";
import { workspaceScope } from "../services/workspace-scope.ts";

/**
 * Paper-trading profiles: named paper accounts that outlive a replay and a
 * reload (after CheapTrader's backend/app/replay/profiles.py, MIT).
 *
 * There is always at least one profile. The first time the replay is used a
 * "Paper account" with 10,000 is made, and deleting the last one makes a
 * fresh one. Everything lives in this browser's localStorage.
 */

export const DEFAULT_PROFILE_NAME = "Paper account";
export const DEFAULT_BALANCE = 10_000;
export const NAME_MAX = 40;
const BALANCE_MIN = 1;
const BALANCE_MAX = 1_000_000_000;

// Supabase sync is debounced: a replay saves after every move, and each
// save would otherwise queue its own outbox write.
const SYNC_DEBOUNCE_MS = 2_000;

export interface ProfileSummary {
  id: string;
  name: string;
  createdAt: number;
  initialBalance: number;
  balance: number;
  trades: number;
}

interface StoredProfile {
  id: string;
  name: string;
  createdAt: number;
  account: PaperAccountState;
}

export class ProfileError extends Error {}

export function cleanName(name: string): string {
  const tidy = name.split(/\s+/).filter(Boolean).join(" ");
  if (!tidy) throw new ProfileError("Give the profile a name.");
  if (tidy.length > NAME_MAX) throw new ProfileError(`A profile name can have up to ${NAME_MAX} characters.`);
  return tidy;
}

export function checkBalance(balance: number): number {
  if (!Number.isFinite(balance)) throw new ProfileError("The starting balance must be a number.");
  if (balance < BALANCE_MIN || balance > BALANCE_MAX) {
    throw new ProfileError(`The starting balance must be between ${BALANCE_MIN} and ${BALANCE_MAX.toLocaleString()}.`);
  }
  return Math.round(balance * 100) / 100;
}

/**
 * The profile store. Accounts handed out are live objects: call `save()`
 * after changing one (the replay hook does so after every move and order).
 */
export class ProfileStore {
  private readonly owner = ownerId();
  private readonly scope = workspaceScope(this.owner);
  private profiles: StoredProfile[] = [];
  private accounts = new Map<string, PaperAccount>();
  activeId = "";
  private dirty = false;
  private syncTimer: ReturnType<typeof setTimeout> | null = null;
  private hydration: Promise<void> | null = null;
  ready = false;

  constructor() {
    this.load();
    this.ready = !this.owner || this.profiles.length > 0;
    if (this.ready && !this.profiles.length) this.addProfile(DEFAULT_PROFILE_NAME, DEFAULT_BALANCE);
    if (!this.owner) this.settleOrphanedPositions();
  }

  hydrate(): Promise<void> {
    if (!this.owner || this.dirty || !this.isCurrentScope()) return Promise.resolve();
    if (this.hydration) return this.hydration;
    // A new browser has no evidence that its owner's account is empty.
    // Wait for a successful list before creating a named default profile.
    this.hydration = replayProfilesCollection.loadFromCloud().then((rows) => {
      if (!rows || this.dirty || !this.isCurrentScope()) return;
      this.load();
      this.ready = true;
      if (!this.profiles.length) this.addProfile(DEFAULT_PROFILE_NAME, DEFAULT_BALANCE);
    }).finally(() => {
      this.hydration = null;
    });
    return this.hydration;
  }

  private isCurrentScope(): boolean {
    return this.scope === workspaceScope();
  }

  get lockName(): string {
    return `nexus:replay-session:${this.scope ?? "local"}`;
  }

  prepareStart(): boolean {
    if (!this.ready || !this.isCurrentScope()) return false;
    // Refresh after obtaining the session lock so this tab starts with all
    // changes made by the previous holder, including its final settlement.
    this.load();
    if (!this.profiles.length) this.addProfile(DEFAULT_PROFILE_NAME, DEFAULT_BALANCE);
    return true;
  }

  list(): ProfileSummary[] {
    return this.profiles.map((p) => {
      const a = this.account(p.id);
      return {
        id: p.id,
        name: p.name,
        createdAt: p.createdAt,
        initialBalance: a.initialBalance,
        balance: a.balance,
        trades: a.closed.length,
      };
    });
  }

  active(): PaperAccount {
    return this.account(this.activeId);
  }

  activeName(): string {
    return this.profiles.find((p) => p.id === this.activeId)?.name ?? DEFAULT_PROFILE_NAME;
  }

  account(id: string): PaperAccount {
    let a = this.accounts.get(id);
    if (!a) {
      const p = this.profiles.find((x) => x.id === id);
      if (!p) throw new ProfileError("No such profile.");
      a = PaperAccount.fromJSON(p.account);
      this.accounts.set(id, a);
    }
    return a;
  }

  create(name: string, balance: number): string {
    if (!this.ready) throw new ProfileError("Connect to load your replay profiles before making changes.");
    const tidy = cleanName(name);
    // The persistence identity is the name (key `name:<name>`, conflict on
    // user_id,name): two profiles with the same name collapse into one row
    // on reload, losing a profile. Reject the duplicate here, before any
    // row exists — rekeying persistence by id would orphan existing rows.
    if (this.profiles.some((p) => p.name === tidy)) {
      throw new ProfileError(`A profile called "${tidy}" already exists.`);
    }
    const id = this.addProfile(tidy, checkBalance(balance));
    this.save();
    return id;
  }

  private addProfile(name: string, balance: number): string {
    const id = uid();
    const account = new PaperAccount(balance);
    this.profiles.push({ id, name, createdAt: Date.now(), account: account.toJSON() });
    this.accounts.set(id, account);
    this.activeId = id;
    return id;
  }

  select(id: string): void {
    if (!this.profiles.some((p) => p.id === id)) throw new ProfileError("No such profile.");
    this.activeId = id;
    this.save();
  }

  rename(id: string, name: string): void {
    const p = this.profiles.find((x) => x.id === id);
    if (!p) throw new ProfileError("No such profile.");
    const tidy = cleanName(name);
    // Same collapse as creating a duplicate: the persistence identity is
    // the name, so renaming onto an existing name would lose a profile.
    if (this.profiles.some((x) => x.id !== id && x.name === tidy)) {
      throw new ProfileError(`A profile called "${tidy}" already exists.`);
    }
    if (p.name === tidy) return;
    this.removeCachedProfile(p);
    p.name = tidy;
    this.save();
  }

  /** Start a profile over, optionally with a new starting balance. */
  reset(id: string, balance?: number): void {
    this.account(id).reset(balance != null ? checkBalance(balance) : undefined);
    this.save();
  }

  remove(id: string): void {
    const profile = this.profiles.find((p) => p.id === id);
    if (!profile) return;
    this.removeCachedProfile(profile);
    this.profiles = this.profiles.filter((p) => p.id !== id);
    this.accounts.delete(id);
    if (this.profiles.length === 0) {
      this.create(DEFAULT_PROFILE_NAME, DEFAULT_BALANCE);
      return;
    }
    if (this.activeId === id) this.activeId = this.profiles[0]!.id;
    this.save();
  }

  private removeCachedProfile(profile: StoredProfile): void {
    if (!this.isCurrentScope()) return;
    const key = `name:${profile.name}`;
    if (replayProfilesCollection.get(key)?.id === profile.id) void replayProfilesCollection.remove(key);
  }

  /**
   * A restore has no replay session, so a position still open in a stored
   * profile is an orphan: the cursor that would have closed it is gone, and
   * the next replay would silently settle it at its stale mark price inside
   * a new session — P&L booked at a price from the previous session, for a
   * trade the user never saw close. Close it now, at the price it was last
   * marked at (the last price the user actually saw), so the trade is
   * booked in the open, in this profile's history, instead of inside a
   * later replay. The balance, the closed history and the running figures
   * all survive; only the open position does not. Live sessions are never
   * touched: the store is built once per mount, before any replay starts,
   * and any save after that (including starting a replay) marks it dirty,
   * so the remote merge above cannot settle a running session either.
   */
  private settleOrphanedPositions(): void {
    let settled = false;
    for (const p of this.profiles) {
      const account = this.account(p.id);
      if (account.positions.size === 0) continue;
      account.settleAll(null, "session");
      settled = true;
    }
    if (settled) this.save();
  }

  save(): void {
    if (!this.ready || !this.isCurrentScope()) return;
    this.dirty = true;
    for (const p of this.profiles) {
      const live = this.accounts.get(p.id);
      if (live) p.account = live.toJSON();
    }
    // Persist through the central persistence layer (local cache now,
    // Supabase on a debounce — a replay saves after every move). Only
    // an explicit rename or remove can tombstone a cached profile.
    const at = new Date().toISOString();
    const rows: ReplayProfileRow[] = this.profiles.map((p) => ({
      id: p.id,
      user_id: this.owner ?? "",
      name: p.name,
      initial_balance: p.account.initialBalance,
      state: p.account as unknown as Record<string, unknown>,
      is_active: p.id === this.activeId,
      revision: 1,
      deleted_at: null,
      created_at: new Date(p.createdAt).toISOString(),
      updated_at: at,
    }));
    replayProfilesCollection.saveLocal(rows);
    if (!this.owner) return;
    if (this.syncTimer) clearTimeout(this.syncTimer);
    this.syncTimer = setTimeout(() => {
      this.syncTimer = null;
      if (this.isCurrentScope()) void replayProfilesCollection.flush();
    }, SYNC_DEBOUNCE_MS);
  }

  private load(): void {
    // The collection imports the legacy `replay_profiles_v1` key once, so
    // existing local profiles carry over without a separate migration.
    const rows = replayProfilesCollection.getAll();
    this.accounts.clear();
    this.profiles = rows
      .filter((r) => r.state && typeof r.state === "object")
      .map((r) => ({
        id: r.id,
        name: r.name,
        createdAt: Date.parse(r.created_at) || Date.now(),
        account: r.state as unknown as PaperAccountState,
      }));
    const activeId = rows.find((r) => r.is_active)?.id;
    this.activeId = this.profiles.find((p) => p.id === activeId)?.id ?? this.profiles[0]?.id ?? "";
  }
}

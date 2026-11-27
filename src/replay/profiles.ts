import { uid } from "../lib/uid.ts";
import { PaperAccount, type PaperAccountState } from "./paper.ts";
import {
  ownerId,
  replayProfilesCollection,
  type ReplayProfileRow,
} from "../services/persistence.ts";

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
  private profiles: StoredProfile[] = [];
  private accounts = new Map<string, PaperAccount>();
  activeId = "";
  private dirty = false;
  private syncTimer: ReturnType<typeof setTimeout> | null = null;

  constructor() {
    this.load();
    if (this.profiles.length === 0) this.create(DEFAULT_PROFILE_NAME, DEFAULT_BALANCE);
    if (!this.profiles.some((p) => p.id === this.activeId)) this.activeId = this.profiles[0]!.id;
    // A restore has no replay session, so positions still open in a stored
    // profile are orphans — settle them here, at their last marked price.
    this.settleOrphanedPositions();
    // Merge the remote profiles (authoritative) once. Only rebuild when
    // the user has not changed anything since construction, so a remote
    // load never discards in-progress replay state.
    void replayProfilesCollection.load().then(() => {
      if (this.dirty) return;
      this.load();
      if (this.profiles.length === 0) this.create(DEFAULT_PROFILE_NAME, DEFAULT_BALANCE);
      if (!this.profiles.some((p) => p.id === this.activeId)) this.activeId = this.profiles[0]!.id;
      // Rows merged from another device may carry orphans of their own.
      this.settleOrphanedPositions();
    });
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
    const tidy = cleanName(name);
    // The persistence identity is the name (key `name:<name>`, conflict on
    // user_id,name): two profiles with the same name collapse into one row
    // on reload, losing a profile. Reject the duplicate here, before any
    // row exists — rekeying persistence by id would orphan existing rows.
    if (this.profiles.some((p) => p.name === tidy)) {
      throw new ProfileError(`A profile called "${tidy}" already exists.`);
    }
    const id = uid();
    const account = new PaperAccount(checkBalance(balance));
    this.profiles.push({ id, name: tidy, createdAt: Date.now(), account: account.toJSON() });
    this.accounts.set(id, account);
    this.activeId = id;
    this.save();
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
    p.name = tidy;
    this.save();
  }

  /** Start a profile over, optionally with a new starting balance. */
  reset(id: string, balance?: number): void {
    this.account(id).reset(balance != null ? checkBalance(balance) : undefined);
    this.save();
  }

  remove(id: string): void {
    this.profiles = this.profiles.filter((p) => p.id !== id);
    this.accounts.delete(id);
    if (this.profiles.length === 0) {
      this.create(DEFAULT_PROFILE_NAME, DEFAULT_BALANCE);
      return;
    }
    if (this.activeId === id) this.activeId = this.profiles[0]!.id;
    this.save();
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
    this.dirty = true;
    for (const p of this.profiles) {
      const live = this.accounts.get(p.id);
      if (live) p.account = live.toJSON();
    }
    // Persist through the central persistence layer (local cache now,
    // Supabase on a debounce — a replay saves after every move). Rows
    // whose name is no longer in the list (removed / renamed) are
    // tombstoned so they do not come back on the next remote load.
    const at = new Date().toISOString();
    const rows: ReplayProfileRow[] = this.profiles.map((p) => ({
      id: p.id,
      user_id: ownerId() ?? "",
      name: p.name,
      initial_balance: p.account.initialBalance,
      state: p.account as unknown as Record<string, unknown>,
      is_active: p.id === this.activeId,
      revision: 1,
      deleted_at: null,
      created_at: new Date(p.createdAt).toISOString(),
      updated_at: at,
    }));
    const names = new Set(this.profiles.map((p) => p.name));
    for (const row of replayProfilesCollection.getAll()) {
      if (!names.has(row.name)) {
        void replayProfilesCollection.remove(`name:${row.name}`);
      }
    }
    replayProfilesCollection.saveLocal(rows);
    if (this.syncTimer) clearTimeout(this.syncTimer);
    this.syncTimer = setTimeout(() => {
      this.syncTimer = null;
      void replayProfilesCollection.flush();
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
    this.activeId = rows.find((r) => r.is_active)?.id ?? "";
  }
}

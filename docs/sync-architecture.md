# AXIONEX sync architecture (v2)

Branch `fix/sync-architecture-rebuild`, based on `origin/main` (`a9c826c`).
**Do not merge until reviewed and live-checked on Preview.** The migration
`supabase/migrations/20261201000000_sync_v2.sql` is **unapplied** and needs
the owner's approval before it is applied to the live project.

## The old mechanism (v1)

One 1,742-line engine (`src/services/supabase.ts`) built on plain PostgREST
upserts. Each browser kept its own per-scope revision counter in a single
shared localStorage map (`nexus:revisions:v1`, via `src/services/revisions.ts`)
and stamped every write with `nextRevision()` — the client allocated the
ordering. A server guard trigger (`nexus_guard_sync_revision`, migration
`20261127182828`) accepted a write only if `NEW.revision > OLD.revision`
(or an identical re-write); anything else raised `PT409` → HTTP 409.

Writes queued in a durable outbox (`nexus-sync-v1:outbox:…`). At 5 failures
for a "permanent" status (400/404/409/413/422) an entry was moved to a
dead-letter store (`nexus-sync-v1:dead-letter:…`) that nothing drained
automatically. Conflicts went into a per-browser localStorage registry
(`nexus:sync:conflicts:v1`) with Keep mine / Keep cloud buttons.

## Why it failed — three root causes

1. **The client allocates ordering.** Two writers (two tabs, two devices)
   stamp from separate localStorage counters. The second writer advances
   the server row without the first browser learning it, so the first
   browser's next write is stale by construction. `load`-time correction
   was deferred while `hasPending` was true (any outbox entry, not just
   prefs), and outbox bodies were immutable, so retries re-sent the same
   stale stamp. Drift was not an edge case — it was the normal outcome of
   having two writers.
2. **The 409 path is LWW-by-design.** The only fixes a 409 offered were
   overwriting the cloud (Keep mine — with a guard only on "registry
   unchanged during write", NOT "cloud unchanged", so a newer cloud edit
   was silently overwritten) or setting the write aside (dead-lettering).
   Both lose data by design. Atomic-path 409s never created a registry
   entry at all, so `resolveConflict` could not act on them.
3. **Dead-lettering is silent data loss.** A dead-lettered save stopped
   being retried, stopped being visible as pending, and its
   `recordPending` entry was never cleared — so `getPending` returned the
   dead entry's revision+hash forever, `localChanged` was always true,
   and on reload the cloud patch overwrote local prefs and recorded a
   conflict: the local revert on reload. `discardDeadLetter` deleted the
   entry outright.

Live failure (1 Dec 2026): `chart_preferences` global, local rev123 vs
cloud rev228 (105-revision drift); 5 `chart_preferences` saves
dead-lettered 15:02–15:48 IST; the conflict was still showing on
production at 21:21 IST.

## The new mechanism (v2)

**Server-serialized op-log with idempotent receipts and deterministic
per-scope merge. HLC as ordering metadata only. No CRDT library.**

- **Ordering moved to Postgres.** `revision` stays but is server-assigned
  only: `revision = previous + 1`, computed inside the RPC under the row
  lock (`pg_advisory_xact_lock(hashtextextended(user_id, 0))`, as v1).
  The client never sends a revision to be stored.
- **The journal is the only queue.** The outbox's durable shape is kept
  (per-entry localStorage keys, same crash-safety, same pagehide-flush),
  but entries are v2 ops: `{ id /* op_id, uuid */, table, row_key, kind,
  base_revision, base_content, new_content, hlc_ms, hlc_counter, hlc_node,
  enqueued_at, attempts, last_error, next_retry_at_ms }`. A write captures
  the **observed base** — the scope's last server-acked state — at edit
  time. No baseline → `{ revision: 0, content: null }` for a new row; an
  update with no baseline pulls first, or enqueues with `base_uncertain`
  (the server merges it). Baselines live in one localStorage key per
  scope (`nexus:sync:base:v1:<scope>`), not one shared map.
- **The RPC is the only write path.** `axionex_commit_mutations_v2
  (p_operation_id, p_operations)` — one op per call for drawings/prefs,
  multi-op envelopes for paper. Legacy direct PostgREST upserts are gone
  from `supabaseDrawings` / `supabasePrefs` / `supabaseRows`.
- **Stale bases merge, never 409.** The RPC reads the current row and:
  no row + base 0 → insert at revision 1; current revision = base →
  fast-path apply, revision +1; current revision > base → the merge
  path below. A 409 can no longer occur for a stale base. The only 4xx
  the drain can see are 42501 (owner check), 22023 (malformed envelope),
  and op-id-reuse PT409 — those go to an `attention` state: the entry
  stays in the journal, keeps its position, keeps retrying on a slower
  timer, is skipped for ordering after its first failure so it cannot
  head-block the queue, and is surfaced in diagnostics. It is never
  moved aside and never counted as done.
- **Exactly-once via receipts.** The receipt table
  `axionex_private.sync_receipts` is unchanged. A re-sent op_id with the
  same fingerprint returns the stored receipt (`duplicate`); a reused
  op_id with a different fingerprint raises PT409. A kill/reload between
  server commit and client ack re-sends the same op_id and gets the
  duplicate receipt — one application, revision +1 exactly.
- **Retry is unbounded.** Exponential backoff ±25% jitter, base 1s
  doubling, cap 5 min. No max attempts, no `stuck` state, no dead-letter
  store, no pending map. The only exits from the journal are a server
  ack (or `duplicate` receipt) or an explicit owner discard — guarded:
  disabled for any entry whose row has no acked cloud copy, and logged
  to the op log as `discarded-by-owner`.
- **HLC (Hybrid Logical Clock).** New columns on all 15 revisioned
  tables: `hlc_ms`, `hlc_counter`, `hlc_node`, `last_op_id`,
  `last_device`. One persistent per-browser node id
  (`nexus:sync:node-id:v1`). "Newer" = higher `(hlc_ms, hlc_counter,
  hlc_node)` lexicographically. Every pull advances the local clock
  from the row's stored HLC, so a causally-later write from a
  slow-clock device still orders after an earlier write from a
  fast-clock device.
- **New server tables.** `axionex_private.sync_op_log` (every op, with
  result) and `axionex_private.sync_conflicts` (the preserve-BOTH
  store). RLS on both mirrors `sync_receipts` exactly. The conflicts
  table is **not** exposed via PostgREST, so the RPC receipt echoes the
  first archived loser's `archived_content` / `archived_reason` /
  `archived_field_key` / `archived_id` for the client's preserved mirror;
  the client pulls the full archive on refresh via
  `axionex_list_preserved` (see "Archive pull" below). Revision columns
  on a `sync_conflicts` row follow TWO conventions, deliberately:
  merge-path archives (prefs per-key, drawings per-field, per-row lose,
  edit-vs-delete) record the conflict's coordinates —
  `local_revision` = the op's base revision, `remote_revision` = the
  live revision at merge time, `hlc_*` = the op's HLC — the same
  convention the TS fake server and the client prefs sync use, so the
  SQL and the mirror agree. Displacement archives (per-row win path,
  stale-base tombstone win) record the displaced row itself —
  `local_revision`/`hlc_*` = the displaced live row's, `remote_revision`
  = the new revision. The displaced row's identity is always in
  `local_content` + the op log either way; do not "fix" one convention
  into the other without updating both the RPC and the SQL test's §A/§B2
  expectations (a stale §A expectation from the per-row-LWW era cost a
  real debugging round in Dec 2026).

### Merge rules (in the RPC; mirrored in the client's pull-merge)

- **Drawings, per field:** 3-way merge of the drawing JSONB against
  `base_content` (the `mergeDrawingFields` logic, moved server-side
  into `axionex_merge_drawing_fields`, modelled on the prefs helper):
  per field, only one side changed → take it; neither → keep base;
  both to the same value → take it; both to different values → the
  newer-HLC side wins the live field and the loser's field value is
  archived (`same-field-both-edited`, `field_key` = the field; the
  archive row carries the FULL losing drawing, so Restore-as-copy can
  re-insert it). Different fields union into one row, revision +1, no
  conflict, nothing archived. If `base_content` is NULL
  (`base_uncertain`): per-field LWW by HLC, union for one-sided
  fields; a field the local side overwrote without ever seeing is
  archived (`dead-letter-replay` provenance). The whole row is never
  overwritten blindly. Edit vs delete → the tombstone wins, the
  edited version is archived (`edit-vs-delete`) — including the
  stale-base tombstone win path, where the displaced live version is
  archived instead of deleted silently. Delete vs delete →
  idempotent. A stale queued save never resurrects a row deleted
  elsewhere — EXCEPT a pure restore: an undo re-sends the row's prior
  content with a fresh HLC stamped after the delete was acked, and
  when that HLC is strictly newer than the delete's AND the content
  is identical to the tombstoned row's, the row resurrects (revision
  +1, `deleted_at` cleared, no archive — a pure restore displaces
  nothing). A divergent edit, or a restore stamped before the delete,
  still loses to the tombstone. (2 Dec 2026: the owner's marquee test
  deleted 16 EURUSD drawings; 15 undo-restores were archived as
  `edit-vs-delete` losers because the rule had no restore exception.
  Fixed in `axionex_commit_mutations_v2` + the `mergeRowContent`
  mirror, and the 15 losers + the 16th drawing were replayed by
  migration `20261202010000_resurrect_archived_drawings.sql`.)
- **The other 13 tables, per row:** only one side changed → take it.
  Both changed to identical content → take it, no conflict.
  Both changed to different content → newer-HLC version becomes the
  live row; the loser's full content + base + both revisions + HLC
  goes to `sync_conflicts` (reason `same-row-both-edited`). Edit vs
  delete → the tombstone wins, the edited version is archived
  (`edit-vs-delete`) — except a pure restore (identical content,
  strictly newer HLC), which resurrects the row. Delete vs delete →
  idempotent. A stale queued save never resurrects a row deleted
  elsewhere.
- **Chart preferences, per key:** 3-way merge against `base_content`
  (the `mergePreferenceSnapshots` logic, moved server-side into
  `axionex_merge_prefs_keys`): per key, only one side changed → take it;
  neither → keep base; both to the same value → take it; both to
  different values → newer-HLC side wins the live key, the loser's
  key/value is archived (`same-prefs-key-both-edited`, `field_key` =
  the key). If `base_content` is NULL (`base_uncertain`): the stored
  value wins every key both sides hold with different values — a
  client with no observed base cannot have observed ANY stored value
  (A-025; the A-021 ""-vs-string rule is subsumed) — and the local
  value is archived (`dead-letter-replay` provenance); union for
  one-sided keys, so a key the stored row lacks is genuinely new
  information and still wins from the local side. The whole row is
  never overwritten blindly.
- **Paper tables:** a multi-row envelope is atomic. If ANY op in the
  envelope diverges from its base, the WHOLE envelope is archived
  (reason `paper-diverged`, full envelope payload) and NOT applied.
  Partially applying a financial transaction is worse than not
  applying it. The envelope must still lead with its account mutation.

### Archive pull

`sync_conflicts` is not PostgREST-exposed, so a tab that never drained
the winning op cannot see server archive rows — the receipt echo
reaches only the tab that drained the op. `axionex_list_preserved()`
(owner-gated, same owner check as the commit RPC) returns the owner's
`sync_conflicts` rows with status `'preserved'`, newest first (capped
at 500). The client pulls it on refresh — after every drawings pull
(`useChartDrawings`) and on every diagnostics-panel refresh
(`SyncDiagnosticsPanel`) — throttled to one RPC per 30 s
(`pullPreservedArchive` in `src/services/supabase.ts`), and merges the
rows into the local mirror via `syncPreservedFromServer`. The merge
dedupes by server id and by identical losing content (a pull-merge
archive made under a local id and the server row for the same
displacement collapse to one entry, keeping the server id), and it
never undoes a local review decision: a locally dismissed/restored
entry stays dismissed/restored, because Dismiss/Restore are local-only
today and the server rows always say `'preserved'`. Still open:
Dismiss/Restore do not write back to the server, so a dismissed entry
reappears as `'preserved'` for a tab that never recorded the dismissal
— the pull keeps the local decision only in the tab that made it.

### Client pull-merge (drawings)

`mergeRemoteDrawings` (`src/hooks/useChartDrawings.ts`) runs the same
per-field rule as the server merge when the remote row advanced past
the local acked baseline: fields changed on only one side union into
the shown drawing; a field changed on both sides goes to the newer
HLC (the queued op's stamp when one exists — the stamp the server
will use for the op's own merge — else a fresh stamp, matching the
stamp the upload op will carry) and the loser's field value is
archived. The baseline stays the server row: the merged union is
local-ahead until the server acks it. When no journal op will carry
the union (e.g. the local edit was made while signed out), the drawing
is returned in `needsUpload` and the hook queues it via
`supabaseDrawings.upsert`, so the union reaches the server instead of
living only in this browser. With no baseline the merge falls back to
per-field LWW by HLC (union for one-sided fields, `'dead-letter-replay'`
archive), the same fallback the server uses. `loadFromCloud`
(`src/services/persistence.ts`) does NOT do per-field merging:
drawings never flow through `SyncedCollection` — the 13 collections it
serves keep the per-row rule, because the per-field decision is
drawings-only.

### Diagnostics and the preserved archive

`SupabaseSyncState` lost `conflict` and `stuck`; it gained non-blocking
`review` (count of preserved archive rows) and `attention`. Per-table
states: `synced` | `saving` | `offline` | `retrying` (with attempt count
and next-retry time) | `attention` | `local`. "Synced" only when a DB ack
exists at/after the last local change — unchanged honesty rule.

Keep mine / Keep cloud are **retired** — the merge already preserved
both sides, so there is no whole-row either/or choice to make. What
remains is a "Preserved for review" list (one entry per `sync_conflicts`
row) with what it is, both values, when it happened, and two actions:
**Restore as copy** (drawings: a new `drawing_id`, so both are visible;
prefs: re-apply the archived key as a new op) and **Dismiss** (marks the
archive row `dismissed`; the archive is never deleted by Dismiss).
Merge outcomes needing no archival appear only as a transient
diagnostics-history note. The old localStorage conflict registry is
migrated once at cutover and then deleted.

### Cutover

1. Ship RPC v2 + the migration behind `VITE_AXIONEX_SYNC_V2="1"`;
   legacy path still live. Verify on Preview.
2. First run with v2 enabled: one-time journal migration — each v1
   outbox entry is re-read; its frozen body yields `new_content`, its
   frozen revision becomes `base_revision`, its id is kept as `op_id`
   (preserving idempotency); per-scope baselines are initialised from
   the last server read. No entry is dropped.
3. The live-state reconciliation (below) runs before the first v2 drain.
4. Once verified live: the guard trigger is dropped (by the migration),
   the legacy PostgREST write paths, the allocation counters, the
   dead-letter code and store, the conflict registry, and Keep mine /
   Keep cloud are deleted.

`VITE_AXIONEX_SYNC_V2` is a kill-switch, not a fallback: `"0"` refuses
writes (local-only) because the v1 engine is deleted. The old atomic
flags (`VITE_AXIONEX_ATOMIC_PAPER/_DRAWINGS/_PREFS`) are deprecated
aliases of `syncV2Enabled()`.

## Fate of the live state

### (i) The current conflict — chart_preferences global, local rev123 vs cloud rev228

Under v2 there is no rev123-vs-rev228 gate and no Keep mine / Keep
cloud choice. At cutover: (1) the legacy drain and heal are disabled
before the first v2 pull, so nothing can re-stamp the local body to
rev229 and overwrite the cloud row. (2) The client reads the cloud row
(rev228, content C_cloud), its own last-written baseline (the
`nexus:revisions:written:v1` hash for prefs — the content this browser
last acked, ~rev123) and the current local prefs (C_local). (3) Per-key
3-way merge with base = last-written content: keys changed only locally
take local; only on cloud take cloud; both to the same value take it;
both to different values take newer-HLC live and archive the loser to
`sync_conflicts`. (4) The merged row is sent as a normal v2 op; the
server assigns rev229. (5) The old registry entry
(`nexus:sync:conflicts:v1`, chart_preferences/global) is cleared ONLY
after a re-read confirms the merged row is in the cloud; the clearance
is recorded in diagnostics history. Expected outcome: auto-merged, no
owner pick. Worst case (same-key divergent edits among those 105 cloud
revisions): the merged row still lands, the losing values sit in
"Preserved for review" — still no forced pick, no loss. If the baseline
hash is missing in this browser, the base_uncertain rule applies
(per-key HLC + union; archive any key local would overwrite unseen).
Which path was taken (clean 3-way vs base_uncertain) is logged in
diagnostics so the outcome is auditable.

### (ii) The 5 dead-lettered 409 saves (1 Dec 15:02–15:48 IST)

They live in the browser's localStorage dead-letter store, not in
Supabase; their bodies could not be inspected. Fate: **MIGRATED, not
healed, not discarded.** On the first v2 run, a one-time migration reads
each dead-letter entry and replays it as a new v2 op with `op_id` = the
entry's original id, `base_revision` = the CURRENT server revision at
replay time, `base_content` = the CURRENT server content,
`new_content` = the dead-letter body's content — then the merge rules
apply. Before applying, the existing already-applied check runs
(`verifyAlreadyApplied`): if the cloud already holds identical content
at sufficient revision, the entry is marked acked and removed from the
dead-letter store with a diagnostics note (lost ack, not lost write).
If the entry's content is OLDER than the current local content for the
same scope (a later local edit superseded it — likely for prefs, one
global row re-saved on every change), it is NOT applied as-is (that
would revert the newer local edit); instead its content is archived to
`sync_conflicts` (reason `dead-letter-replay`) and the newer local state
syncs. If the body is corrupt/unparseable, it is kept in a local
quarantine key with the raw JSON preserved and a diagnostics `attention`
entry — the only case still needing a human, and local chart/prefs data
is unaffected. NONE of the 5 is discarded, none is re-stamped-and-
overwritten, and the dead-letter store is drained to empty exactly
once, after which dead-letter code and UI are deleted. A prefs save for
the global row is subsumed by the (i) merge (same rule, same outcome);
the migration dedupes the two paths so the same content is not merged
twice — op_id idempotency makes double-apply harmless, but diagnostics
shows one entry, not two.

## What was verified, and how

- **Against a real Postgres 16** (scratch database, never the live
  project): the migration applies cleanly, re-applies idempotently with
  pre-existing rows byte-identical, the HLC backfill populates, and the
  guard trigger is gone. `supabase/tests/sync-v2.sql` passes:
  owner/non-owner/anonymous gating, duplicate receipts, op-id reuse
  PT409, stale-base drawing merge (per-field: different fields union
  with no archive, same field newer-HLC wins with a per-field archive,
  older-HLC op archived as loser with the revision unchanged),
  identical-content no-op, tombstone + idempotent re-delete + edit-vs-
  delete, stale-base tombstone win archiving the displaced version
  (current-base tombstone archives nothing), prefs disjoint-key merge,
  same-key divergent merge with per-key archive, base_uncertain merge
  with `dead-letter-replay` archive, paper envelope with a stale
  account base archived whole with balances unchanged, op-log
  population, the discard logger, and the archive-pull RPC
  (`axionex_list_preserved`: owner-only, newest-first, returns the
  same-field and tombstone losers). The scratch setup stubs
  `auth.uid()`/`auth.jwt()` from `request.jwt.claims` and grants the
  PostgREST roles table access the way a real Supabase project does by
  default.
  **Caveat (per-field pass): the new §A2/§B2/§G SQL assertions were
  written carefully but NOT re-run against a real Postgres on this VM
  (no Postgres binaries, no docker/podman) — they need a scratch
  Postgres 16 run before the migration is ever applied, same as the
  win-path assertions needed when they were added.**
- **In TypeScript, against a fake server** (`src/__tests__/
  sync-v2-fake-server.ts`, which imports the TS mirror of the merge
  rules in `src/services/sync/merge.ts`): the brief's scenarios (1)–(11)
  and (13) end to end through the real client APIs — two tabs on the
  same drawing/prefs, retry-forever, kill/reload between commit and ack
  (duplicate receipt, exactly one application, revision +1 exactly),
  offline-then-online catch-up of 10 edits, the existing-conflict
  cutover with 5 synthetic dead letters, delete-vs-edit, paper
  atomicity, HLC skew (+5 min clock), 50 alternating prefs writes with
  zero 409s and zero dead letters, and diagnostics honesty. Scenario
  (1) now asserts the per-field union (different fields → one row,
  revision +1, zero `sync_conflicts`); (1b) asserts the client
  pull-merge unions the same way and reports the union for upload;
  (2)/(2b) assert same-field newer-wins with the loser's field value
  archived (`same-field-both-edited`, `field_key`); (2c) asserts the
  stale-base tombstone archives the displaced version; (2d) asserts a
  fresh tab pulls the server archive on refresh. The full suite is
  the gate (see below).
- **Not verified:** the RPC against the live Supabase project (no
  writes to the live project, by design), and the cutover against the
  owner's real browser state (the live rev123-vs-rev228 conflict and
  the 5 real dead letters can only be exercised on his machine).

## Per-field drawing merge — the owner's decision (1 Dec 2026)

Brief scenario (1) says: "two tabs, same drawing, different fields →
merged union, zero sync_conflicts". The original design rule was
per-row HLC-LWW, which contradicted it. **Resolved by the owner's
decision (1 Dec ~23:57 IST, under the standing authorization that
merging is always allowed when it makes things more sufficient):**
drawings merge per field — different fields union, same field newer
HLC wins the field and the loser's field value is archived
(`same-field-both-edited`). The rule is implemented in all three
places that must agree: the SQL RPC (`axionex_merge_drawing_fields`),
the TS mirror (`mergeDrawingFields` / `mergeRowContent` with
`perField`), and the client pull-merge (`mergeRemoteDrawings`). The
other 13 tables keep per-row HLC-LWW; prefs keep per-key 3-way.

## Real bugs found while building (all fixed in this branch)

- `paper_accounts` scope: `SYNC_ROW_KEYS.paper_accounts` was `["id"]`,
  but the table's identity is `UNIQUE (user_id, label)` and `id` is a
  server-generated surrogate stripped at enqueue for local non-UUID
  ids — `buildOp` returned null and the demo paper account could never
  sync. Now `["label"]`; the RPC keys it by (user_id, label).
- `contentForTableRow` dropped `id` for name-keyed tables (watchlists,
  chart_templates, replay_configs, replay_profiles, workspaces,
  paper_accounts) — the merge content must not include the surrogate.
- Stale provisional adoption in `loadFromCloud`: after a drain where
  the local op won, the local cache held the pre-merge adopted row.
- First-load prefs deadlock: a local prefs edit before the first load
  completed left `pending.atomic.mutation = null`, so `flushPending`
  refused to flush and the load effect's retry returned early forever.
  The edit now falls back to the baseline revision (0 for a new row).
- `mergePreferenceSnapshots` iterated only remote keys present in
  `local`, silently dropping a remote-only key from the merged row —
  and the merged row is uploaded, so the key was lost from the cloud
  too. Now iterates the union of base/local/remote keys.
- Prefs restore was a no-op: it saved against a possibly-stale local
  baseline, so the server merge saw "no change from base". It now
  records the baseline from the just-loaded cloud row before saving.
- `archiveLoser` was called with a bare drawing id instead of the scope
  (`drawing:<symbol>:<id>`), so locally-archived drawing losers were
  unrestorable; the restore listener now parses the scope properly.
- Scope colon parsing: symbols contain `:` (`FX:EURUSD`), so naive
  `split(":")[1]` returned `"FX"`. Dedicated parsers
  (`symbolFromDrawingScope`, `drawingIdFromScope`,
  `symbolFromPrefsScope`) parse from the right / after the prefix.
- HLC was never advanced on pull: `hlcUpdate` had zero callers.
  `hlcObserve(remote)` was added and wired into `recordBaseline`, so
  every pull and every ack advances the local clock.
- Preserved-archive double-entry: the same loser was archived twice,
  once from the drain receipt and once from a later pull-merge.
  `recordPreserved` now dedupes by identical losing content.
- Dead-letter quarantine did not drain the store: the quarantine
  branches now also remove the dead-letter entry (the raw JSON is
  preserved in the quarantine key).
- Cutover/reconcile race: the cutover ran synchronously and deleted the
  conflict registry before the reconcile read it, so the live conflict
  would never reconcile. `migrateConflictRegistry` now leaves the
  `chart_preferences/global` entry in place; the reconcile clears it
  via a closure that re-reads the registry at clearance time.
- **Migration bug (found by the real-Postgres test):** the §2 backfill
  UPDATEs rows while the guard trigger is still live (it was dropped
  only in §4), so the trigger raised on every backfilled row. The
  trigger is now dropped in §1b, before the backfill.
- **RPC bug (found by the real-Postgres test):** `jsonb_build_object
  ('base_content', NULL)` produces a JSON `null`, not SQL NULL, so the
  helper's `COALESCE(p_base, '{}')` did not fire and
  `jsonb_object_keys` raised on a scalar. The RPC now normalizes a JSON
  null base to SQL NULL at both extraction points.
- **RPC win-path archive gap (found by verification trace, fixed
  here):** the per-row HLC-LWW win branch overwrote the live row with
  result `'merged'` and neither inserted the displaced version into
  `sync_conflicts` nor echoed it in the receipt — while the lose path
  did both. The winner's receipt handler (`recordAckedOp`) only mirrors
  an archive when the receipt carries one, and the other tab's pull
  (`loadFromCloud` / `mergeRemoteDrawings`) sees only "remote advanced
  past my acked baseline" (local == base, so no local archive fires),
  so the displaced version vanished from the preserved record end to
  end. The win branch now archives the displaced version
  (`same-row-both-edited`, loser's HLC) and echoes it in the receipt,
  mirroring the lose path. The TS fake server always echoed it, so the
  TS suite never caught the divergence — `supabase/tests/sync-v2.sql`
  now asserts the win-path archive row + receipt echo, and scenario
  (2b) pins the client half. (With the per-field drawing merge the
  win-path archive is now per field — `same-field-both-edited` with
  `field_key` — for drawings; the per-row win path remains for the
  other 13 tables.)
- **Adjacent gaps, both closed in the per-field pass:**
  1. **Stale-base tombstone win path:** a tombstone deleted the live
     row with result `'applied'` and no archive, while the TS mirror
     (`mergeRowContent`) archived the displaced live content on that
     path. The SQL side now archives it too (`edit-vs-delete`, full
     displaced content, receipt echo) when the live content differs
     from the op's base; a tombstone from a current base archives
     nothing. `supabase/tests/sync-v2.sql` §B2 and scenario (2c) pin
     both sides.
  2. **Archive pull:** `syncPreservedFromServer` had no callers, so a
     tab that never drained the winning op never saw server archive
     rows in its own diagnostics. New RPC `axionex_list_preserved()`
     returns the owner's preserved rows (the table is not
     PostgREST-exposed); the client pulls it on refresh
     (`pullPreservedArchive`, throttled to one RPC per 30 s) into the
     local mirror, deduping by server id and by identical losing
     content, and never undoing a local Dismiss/Restore. Scenario
     (2d) pins the client half; `supabase/tests/sync-v2.sql` §G pins
     the server half. Still open: Dismiss/Restore do not write back
     to the server (see "Archive pull").

## SQL deviations from the brief (documented)

- `sync_op_log`'s primary key is composite `(op_id, table_name,
  row_key)`, not bare `op_id` — a multi-op paper envelope shares one
  operation id across rows.
- `paper_accounts` is keyed by `(user_id, label)`, not
  `(user_id, label, id)`.
- `axionex_log_discarded_op` records a minimal op-log row (table and
  row key empty) because the client only sends the operation id.
- A prefs-archive loser's value is JSON null (not absent) when the
  losing side deleted the key; the TypeScript mirror drops such a key
  instead.
- `paper_history` has no `updated_at` column, so its HLC backfill uses
  `created_at`.

## Files

- `supabase/migrations/20261201000000_sync_v2.sql` — the migration
  (unapplied) + `axionex_commit_mutations_v2` + helpers
  (`axionex_merge_prefs_keys`, `axionex_merge_drawing_fields`) +
  `axionex_list_preserved` (archive pull) + `axionex_log_discarded_op`.
- `supabase/tests/sync-v2.sql` — the real-Postgres test (scenario 12).
- `src/services/sync/` — `hlc.ts`, `merge.ts`, `journal.ts`,
  `preserved.ts`, `rpc-v2.ts`, `cutover.ts`.
- `src/services/revisions.ts`, `src/services/supabase.ts`
  (incl. `pullPreservedArchive`), `src/services/persistence.ts`,
  `src/services/syncDiagnostics.ts`, `src/services/syncRecovery.ts`,
  `src/lib/diagnostics-presentation.ts` — rewritten for v2.
- `src/hooks/useChartDrawings.ts`, `src/hooks/useSupabasePrefsSync.ts`,
  `src/hooks/useSyncStatus.ts`, `src/components/SyncDiagnosticsPanel.tsx`,
  `src/components/MarketMonitor.tsx`, `src/pages/TradingPage.tsx` —
  rewritten for v2.
- `src/__tests__/sync-v2.test.ts`, `src/__tests__/sync-v2-fake-server.ts`
  — the brief's scenarios (1)–(11) and (13).
- `.env.example` — `VITE_AXIONEX_SYNC_V2`.

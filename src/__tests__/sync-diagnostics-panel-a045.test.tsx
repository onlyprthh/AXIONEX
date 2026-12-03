/**
 * A-045: the Cloud sync panel is a small window with only the valuable
 * info. The preserved-for-review list (156 entries in the wild) and the
 * diagnostics sections live behind collapsed entries and only render when
 * the owner expands them. Nothing is deleted: restoring a preserved copy
 * still works from the collapsed entry.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { SyncDiagnosticsPanel } from "../components/SyncDiagnosticsPanel.tsx";
import type { SyncDiagnostics, TableDiagnostic } from "../services/syncDiagnostics.ts";
import type { PreservedEntry } from "../services/sync/preserved.ts";

const getSyncDiagnosticsMock = vi.fn();
vi.mock("../services/syncDiagnostics.ts", () => ({
  getSyncDiagnostics: (...args: unknown[]) => getSyncDiagnosticsMock(...args),
}));
vi.mock("../services/realtime.ts", () => ({
  getRealtimeState: () => ({
    status: "connected",
    lastEventAt: null,
    lastError: null,
    subscribedTables: [],
    attempts: 0,
  }),
}));

const restorePreservedEntryMock = vi.fn(async () => true);
vi.mock("../services/persistence.ts", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../services/persistence.ts")>();
  return { ...actual, restorePreservedEntry: (...args: unknown[]) => (restorePreservedEntryMock as (...a: unknown[]) => Promise<boolean>)(...args) };
});

afterEach(async () => {
  await new Promise((r) => setTimeout(r, 0));
  localStorage.clear();
  vi.restoreAllMocks();
  vi.clearAllTimers();
  getSyncDiagnosticsMock.mockReset();
  restorePreservedEntryMock.mockClear();
  restorePreservedEntryMock.mockResolvedValue(true);
});

function table(overrides: Partial<TableDiagnostic> = {}): TableDiagnostic {
  return {
    table: "drawings",
    label: "Drawings",
    state: "synced",
    pending: 0,
    attention: 0,
    lastAckAt: "2026-12-03T10:00:00.000Z",
    lastLocalChangeAt: null,
    lastError: null,
    lastAckDurationMs: 120,
    acks: 5,
    errors: 0,
    preserved: [],
    ...overrides,
  } as TableDiagnostic;
}

function preserved(id: string): PreservedEntry {
  return {
    id,
    table: "chart_preferences",
    row_key: "prefs:",
    field_key: null,
    local_content: { colorBackground: "#9092aa" },
    remote_content: null,
    base_content: null,
    local_revision: 1,
    remote_revision: 1,
    reason: "dead-letter-replay",
    status: "preserved",
    created_at: "2026-12-02T20:47:52.000Z",
    resolved_at: null,
  };
}

function diag(preservedEntries: PreservedEntry[]): SyncDiagnostics {
  return {
    tables: [
      table(),
      table({ table: "chart_preferences", label: "Chart preferences" }),
    ],
    outbox: { status: "empty", count: 0, bytes: 0, preview: [] },
    retry: { attempts: 0, nextRetryAtMs: 0, lastError: null },
    realtime: {
      status: "connected",
      lastEventAt: null,
      lastError: null,
      subscribedTables: [],
      attempts: 0,
    },
    preserved: preservedEntries,
    migration: null,
    repairs: [],
    pendingTotal: 0,
    attentionTotal: 0,
    nextRetryAtMs: 0,
    history: [],
  } as unknown as SyncDiagnostics;
}

describe("A-045 cloud sync panel stays small", () => {
  it("shows only the valuable info by default", async () => {
    getSyncDiagnosticsMock.mockReturnValue(diag([preserved("p1"), preserved("p2"), preserved("p3")]));
    render(<SyncDiagnosticsPanel onClose={() => {}} symbol="FX:EURUSD" drawings={[]} />);

    // Valuable info: status, counts, drawings match, other devices.
    await screen.findByText("No sync issues recorded");
    expect(screen.getByText("Live sync connected")).toBeTruthy();
    expect(screen.getByText("Waiting to save")).toBeTruthy();
    expect(screen.getByText("Need attention")).toBeTruthy();
    expect(screen.getByText("Your drawings")).toBeTruthy();
    expect(screen.getByText("0/0")).toBeTruthy();
    expect(screen.getByRole("button", { name: /Preserved for review \(3\)/ })).toBeTruthy();

    // The preserved list and the diagnostics sections are NOT in the
    // main view — they only render once expanded.
    expect(screen.queryByText("Restore as copy")).toBeNull();
    expect(screen.queryByText("Dismiss")).toBeNull();
    expect(screen.queryByText("Saved data by category")).toBeNull();
    expect(screen.queryByText("Save queue & recovery")).toBeNull();
    expect(screen.queryByText("Advanced diagnostics & history")).toBeNull();
  });

  it("hides the preserved entry entirely when there is nothing to review", async () => {
    getSyncDiagnosticsMock.mockReturnValue(diag([]));
    render(<SyncDiagnosticsPanel onClose={() => {}} symbol="FX:EURUSD" drawings={[]} />);

    await screen.findByText("No sync issues recorded");
    expect(screen.queryByRole("button", { name: /Preserved for review/ })).toBeNull();
    expect(screen.queryByText("Restore as copy")).toBeNull();
  });

  it("expands the preserved list on demand and restoring still works", async () => {
    const first = diag([preserved("p1"), preserved("p2")]);
    const afterRestore = diag([preserved("p2")]);
    getSyncDiagnosticsMock.mockReturnValueOnce(first).mockReturnValue(afterRestore);
    render(<SyncDiagnosticsPanel onClose={() => {}} symbol="FX:EURUSD" drawings={[]} />);

    await screen.findByText("No sync issues recorded");
    expect(screen.queryByText("Restore as copy")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: /Preserved for review \(2\)/ }));
    const restoreButtons = screen.getAllByText("Restore as copy");
    expect(restoreButtons).toHaveLength(2);

    fireEvent.click(restoreButtons[0]!);
    // restorePreserved awaits a dynamic import before calling through.
    await waitFor(() => expect(restorePreservedEntryMock).toHaveBeenCalledWith("p1"));
    await waitFor(() => expect(screen.getAllByText("Restore as copy")).toHaveLength(1));
    expect(screen.getByRole("button", { name: /Preserved for review \(1\)/ })).toBeTruthy();
  });

  it("expands the diagnostics sections behind More details", async () => {
    getSyncDiagnosticsMock.mockReturnValue(diag([]));
    render(<SyncDiagnosticsPanel onClose={() => {}} symbol="FX:EURUSD" drawings={[]} />);

    await screen.findByText("No sync issues recorded");
    expect(screen.queryByText("Saved data by category")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "More details" }));
    expect(screen.getByText("Saved data by category")).toBeTruthy();
    expect(screen.getByText("Save queue & recovery")).toBeTruthy();
    expect(screen.getByText("Advanced diagnostics & history")).toBeTruthy();
  });
});

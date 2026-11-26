import { uid } from "../../lib/uid.ts";
import { safeStorage } from "../../lib/safe-storage.ts";
import {
  getJournalEntries as getPersistedEntries,
  journalCollection,
  journalEntryToRow,
  loadJournal,
} from "../persistence.ts";
import { request } from "./request";

export interface JournalEntry {
  id: string;
  accountId: string;
  positionId?: string | null;
  symbolName?: string | null;
  side?: "BUY" | "SELL" | string | null;
  entryPrice?: number | null;
  exitPrice?: number | null;
  pnl?: number | null;
  emotion?: string | null;
  setupType?: string | null;
  rating?: number | null;
  tags: string[];
  notes: string;
  createdAt: string;
}

export interface JournalEntriesResponse {
  entries: JournalEntry[];
  total: number;
}

export interface CreateJournalEntryInput {
  accountId: string;
  positionId?: string;
  symbolName?: string;
  side?: string;
  entryPrice?: number;
  exitPrice?: number;
  pnl?: number;
  emotion?: string;
  rating?: number;
  tags?: string[];
  notes?: string;
}

export interface UpdateJournalEntryInput {
  emotion?: string;
  rating?: number;
  tags?: string[];
  notes?: string;
}

type AnyRecord = Record<string, unknown>;
type AnalyticsSnapshotsParams = {
  accountId?: string;
  startDate?: string;
  endDate?: string;
  page?: number;
  limit?: number;
};
type WindowWithApiBase = Window & { __API_BASE?: string };

export const journalApi = {
  // ── Trade Journal ──
  // Persisted through the central persistence layer (Supabase
  // `journal_entries` when signed in, local cache otherwise). The old
  // `/trading/journal` backend never existed, so these methods used to
  // fail; they now read and write the same store as `api` in
  // services/api.ts.
  getJournalEntries: async (
    accountId: string,
    opts?: { limit?: number; offset?: number; symbol?: string },
  ): Promise<JournalEntriesResponse> => {
    await loadJournal();
    let entries = getPersistedEntries().filter((e) => e.accountId === accountId);
    if (opts?.symbol) entries = entries.filter((e) => e.symbolName === opts.symbol);
    const total = entries.length;
    if (opts?.offset) entries = entries.slice(opts.offset);
    if (opts?.limit) entries = entries.slice(0, opts.limit);
    return { entries, total };
  },

  createJournalEntry: async (data: CreateJournalEntryInput): Promise<JournalEntry> => {
    const entry: JournalEntry = {
      id: uid(),
      accountId: data.accountId,
      positionId: data.positionId ?? null,
      symbolName: data.symbolName ?? null,
      side: data.side ?? null,
      entryPrice: data.entryPrice ?? null,
      exitPrice: data.exitPrice ?? null,
      pnl: data.pnl ?? null,
      emotion: data.emotion ?? null,
      setupType: null,
      rating: data.rating ?? null,
      tags: data.tags ?? [],
      notes: data.notes ?? "",
      createdAt: new Date().toISOString(),
    };
    await journalCollection.save(journalEntryToRow(entry));
    return entry;
  },

  updateJournalEntry: async (id: string, data: UpdateJournalEntryInput): Promise<JournalEntry> => {
    const current = getPersistedEntries().find((e) => e.id === id);
    if (!current) throw new Error("Journal entry not found");
    const updated: JournalEntry = {
      ...current,
      ...(data.emotion !== undefined ? { emotion: data.emotion } : {}),
      ...(data.rating !== undefined ? { rating: data.rating } : {}),
      ...(data.tags !== undefined ? { tags: data.tags } : {}),
      ...(data.notes !== undefined ? { notes: data.notes } : {}),
    };
    await journalCollection.save(journalEntryToRow(updated));
    return updated;
  },

  deleteJournalEntry: async (id: string): Promise<void> => {
    await journalCollection.remove(id);
  },

  // ── Analytics ──
  getAnalyticsSnapshots: (params?: AnalyticsSnapshotsParams) => {
    const qs = new URLSearchParams();
    if (params?.accountId) qs.set("accountId", params.accountId);
    if (params?.startDate) qs.set("startDate", params.startDate);
    if (params?.endDate) qs.set("endDate", params.endDate);
    if (params?.page) qs.set("page", String(params.page));
    if (params?.limit) qs.set("limit", String(params.limit));
    return request<AnyRecord>(`/trader/analytics/snapshots?${qs.toString()}`);
  },

  getAnalyticsAggregate: (accountId?: string) =>
    request<AnyRecord>(`/trader/analytics/aggregate${accountId ? `?accountId=${accountId}` : ""}`),

  exportAnalyticsPdf: (accountId?: string) => {
    // Opens a direct download link (returns HTML for PDF)
    const base = (window as WindowWithApiBase).__API_BASE || "";
    const token = safeStorage.getItem("accessToken") || "";
    const url = `${base}/api/trader/analytics/export/pdf${accountId ? `?accountId=${accountId}` : ""}`;
    const a = document.createElement("a");
    a.href = url;
    a.download = `analytics-report-${new Date().toISOString().slice(0, 10)}.html`;
    // Use fetch with auth header for authenticated download
    return fetch(url, {
      headers: { Authorization: `Bearer ${token}` },
    })
      .then((r) => r.blob())
      .then((blob) => {
        const blobUrl = URL.createObjectURL(blob);
        const link = document.createElement("a");
        link.href = blobUrl;
        link.download = `analytics-report-${new Date().toISOString().slice(0, 10)}.html`;
        link.click();
        URL.revokeObjectURL(blobUrl);
      });
  },

  // ── Pattern Detection ──
  getPatterns: (accountId: string, lookbackDays?: number) =>
    request<AnyRecord>(
      `/trader/patterns/${accountId}${lookbackDays ? `?lookbackDays=${lookbackDays}` : ""}`,
    ),
};

import { renderHook, waitFor } from "@testing-library/react";
import { StrictMode } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { useDataMigration } from "../hooks/useDataMigration.ts";

const runMigration = vi.hoisted(() => vi.fn(async () => ({ status: "completed" })));

vi.mock("../services/migration.ts", () => ({
  runDataMigration: runMigration,
  hasCompletedMigration: () => false,
}));

afterEach(() => {
  vi.unstubAllEnvs();
  localStorage.clear();
  runMigration.mockClear();
});

it("runs the shared owner migration once despite a StrictMode setup, cleanup, and remount", async () => {
  vi.stubEnv("VITE_SUPABASE_URL", "https://migration-hook.supabase.co");
  vi.stubEnv("VITE_SUPABASE_ANON_KEY", "public-fixture");
  const payload = btoa(JSON.stringify({ sub: "migration-owner" }));
  localStorage.setItem("sb-migration-hook-auth-token", JSON.stringify({ access_token: `header.${payload}.signature` }));
  renderHook(() => useDataMigration(), { wrapper: StrictMode });
  await waitFor(() => expect(runMigration).toHaveBeenCalledTimes(1));
});

import { describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { formatSessionIn, sessionRuleName } from "../hooks/useNextSessionNote.ts";
import { nextSessionStartUtc, ruleForSymbol } from "../lib/session-calendar.ts";
import { getBarCountdown, setBarCountdown, subscribeBarCountdown } from "../lib/bar-countdown.ts";
import { diagnostics } from "../market/diagnostics.ts";
import { useFeedLatency } from "../hooks/useFeedLatency.ts";
import { WorkspaceCommands, type WorkspaceCommand } from "../pages/chart/WorkspaceCommands.tsx";

// The palette's symbol search is the real shared hook; here it is stubbed
// to a fixed EURUSD group so the rows and the pick path are testable
// without a feed. The component under test imports it from the market
// index, so the mock targets that module.
const mockSearch = vi.hoisted(() => ({
  groups: [] as never[],
  loading: false,
}));
vi.mock("../market/index.ts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../market/index.ts")>()),
  useInstrumentSearch: () => ({ groups: mockSearch.groups, total: mockSearch.groups.length, loading: mockSearch.loading, errors: [] }),
}));

describe("session note", () => {
  it("names the rule and formats the delay at minute precision", () => {
    expect(sessionRuleName({ kind: "ny-1700", tradesWeekends: false })).toBe("NY session");
    expect(sessionRuleName({ kind: "ny-0930", tradesWeekends: false })).toBe("US session");
    expect(sessionRuleName({ kind: "utc-midnight", tradesWeekends: true })).toBe("New day");
    expect(formatSessionIn(2 * 3600_000 + 14 * 60_000)).toBe("in 2h 14m");
    expect(formatSessionIn(26 * 3600_000)).toBe("in 1d 2h");
    expect(formatSessionIn(45 * 60_000)).toBe("in 45m");
    expect(formatSessionIn(20_000)).toBe("in <1m");
  });

  it("next FX session after a Friday noon is Monday's session (Sunday 17:00 NY)", () => {
    // 4 Dec 2026 is a Friday; 6 Dec 2026 is a Sunday.
    const friNoonUtc = Date.UTC(2026, 11, 4, 12, 0, 0) / 1000;
    expect(nextSessionStartUtc(friNoonUtc, ruleForSymbol("forex"))).toBe(Date.UTC(2026, 11, 6, 22, 0, 0) / 1000);
  });

  it("next FX session on a weekday is the same day's 17:00 NY open", () => {
    const wedNoonUtc = Date.UTC(2026, 11, 2, 12, 0, 0) / 1000;
    expect(nextSessionStartUtc(wedNoonUtc, ruleForSymbol("forex"))).toBe(Date.UTC(2026, 11, 2, 22, 0, 0) / 1000);
  });

  it("next crypto session is the next UTC midnight", () => {
    const wedNoonUtc = Date.UTC(2026, 11, 2, 12, 0, 0) / 1000;
    expect(nextSessionStartUtc(wedNoonUtc, ruleForSymbol("crypto"))).toBe(Date.UTC(2026, 11, 3, 0, 0, 0) / 1000);
  });
});

describe("bar-countdown store", () => {
  it("publishes the active pane's countdown and clears it", () => {
    const seen: (ReturnType<typeof getBarCountdown>)[] = [];
    const unsub = subscribeBarCountdown(() => seen.push(getBarCountdown()));
    setBarCountdown({ seconds: 1491, timeframe: "1h" });
    expect(getBarCountdown()).toEqual({ seconds: 1491, timeframe: "1h" });
    // An unchanged value does not notify.
    setBarCountdown({ seconds: 1491, timeframe: "1h" });
    expect(seen).toHaveLength(1);
    setBarCountdown({ seconds: 1490, timeframe: "1h" });
    expect(seen).toHaveLength(2);
    setBarCountdown(null);
    expect(getBarCountdown()).toBeNull();
    expect(seen).toHaveLength(3);
    unsub();
  });
});

describe("feed latency hook", () => {
  it("reads the serving provider's last real probe", () => {
    diagnostics.probe("tvrelay", 123, true);
    const Probe = () => {
      const l = useFeedLatency("tvrelay");
      return <span>{l.ms == null ? "—" : `${l.ms} ms`}</span>;
    };
    render(<Probe />);
    expect(screen.getByText("123 ms")).toBeInTheDocument();
  });

  it("shows nothing invented while no probe has landed", () => {
    const Probe = () => {
      const l = useFeedLatency("never-probed-provider");
      return <span>{l.ms == null ? "—" : `${l.ms} ms`}</span>;
    };
    render(<Probe />);
    expect(screen.getByText("—")).toBeInTheDocument();
  });
});

const EURUSD_GROUP = {
  id: "EURUSD",
  key: "EURUSD",
  name: "Euro / US Dollar",
  category: "FOREX",
  sources: [
    { source: "tvrelay", short: "TVR", id: "FX:EURUSD", ticker: "EURUSD" },
    { source: "deriv", short: "DER", id: "DERIV:frxEURUSD", ticker: "EURUSD" },
  ],
};

// The live failure (6 Dec 2026): "dark mode" matched Dark Horse stocks in
// the real symbol search, so Enter picked a stock instead of the theme
// command. This group stands in for that search result.
const DARK_HORSE_GROUP = {
  id: "300688",
  key: "300688",
  name: "Dark Horse Technology Group Co. Ltd. Class A",
  category: "STOCK",
  sources: [{ source: "tvrelay", short: "TVR", id: "SZSE:300688", ticker: "300688" }],
};

const COMMANDS: WorkspaceCommand[] = [
  { id: "theme", title: "Switch to dark mode", group: "Configuration", keywords: "dark mode light mode theme appearance", run: () => undefined },
  { id: "settings", title: "Chart settings", group: "Configuration", run: () => undefined },
];

describe("Super Search", () => {
  it("shows symbol rows for a typed query and picks the serving provider's variant", async () => {
    mockSearch.groups = [EURUSD_GROUP as never];
    mockSearch.loading = false;
    const user = userEvent.setup();
    const onPickSymbol = vi.fn();
    render(<WorkspaceCommands open onClose={() => undefined} commands={COMMANDS} currentSource="tvrelay" onPickSymbol={onPickSymbol} />);
    await user.type(screen.getByRole("combobox"), "EURUSD");
    expect(screen.getByRole("option", { name: /EURUSD — Euro \/ US Dollar/ })).toBeInTheDocument();
    expect(screen.getByText("TVR")).toBeInTheDocument();
    expect(screen.getByText("DER")).toBeInTheDocument();
    await user.click(screen.getByRole("option", { name: /EURUSD — Euro \/ US Dollar/ }));
    expect(onPickSymbol).toHaveBeenCalledWith("FX:EURUSD");
  });

  it("shows no symbol rows for an empty query", () => {
    mockSearch.groups = [EURUSD_GROUP as never];
    mockSearch.loading = false;
    render(<WorkspaceCommands open onClose={() => undefined} commands={COMMANDS} currentSource="tvrelay" onPickSymbol={() => undefined} />);
    expect(screen.queryByRole("option", { name: /EURUSD/ })).not.toBeInTheDocument();
    expect(screen.getByRole("option", { name: /Switch to dark mode/ })).toBeInTheDocument();
  });

  it("offers the theme switch for 'dark mode' and runs it on Enter", async () => {
    const user = userEvent.setup();
    const run = vi.fn();
    const commands: WorkspaceCommand[] = [
      { id: "theme", title: "Switch to dark mode", group: "Configuration", keywords: "dark mode light mode theme appearance", run },
    ];
    render(<WorkspaceCommands open onClose={() => undefined} commands={commands} />);
    await user.type(screen.getByRole("combobox"), "dark mode");
    expect(screen.getByRole("option", { name: /Switch to dark mode/ })).toBeInTheDocument();
    await user.keyboard("{Enter}");
    expect(run).toHaveBeenCalledOnce();
  });

  it("a matching command wins Enter over a same-named symbol (live 'dark mode' bug)", async () => {
    // The real search returns Dark Horse stocks for "dark mode"; the theme
    // command must still be the first row, so Enter runs it, not the stock.
    mockSearch.groups = [DARK_HORSE_GROUP as never];
    mockSearch.loading = false;
    const user = userEvent.setup();
    const run = vi.fn();
    const onPickSymbol = vi.fn();
    const commands: WorkspaceCommand[] = [
      { id: "theme", title: "Switch to dark mode", group: "Configuration", keywords: "dark mode light mode theme appearance", run },
    ];
    render(<WorkspaceCommands open onClose={() => undefined} commands={commands} currentSource="tvrelay" onPickSymbol={onPickSymbol} />);
    await user.type(screen.getByRole("combobox"), "dark mode");
    expect(screen.getByRole("option", { name: /Dark Horse Technology/ })).toBeInTheDocument();
    expect(screen.getByRole("option", { name: /Switch to dark mode/ })).toBeInTheDocument();
    await user.keyboard("{Enter}");
    expect(run).toHaveBeenCalledOnce();
    expect(onPickSymbol).not.toHaveBeenCalled();
  });

  it("moves through commands then symbols with ArrowDown and Enter", async () => {
    mockSearch.groups = [EURUSD_GROUP as never];
    mockSearch.loading = false;
    const user = userEvent.setup();
    const onPickSymbol = vi.fn();
    render(<WorkspaceCommands open onClose={() => undefined} commands={COMMANDS} currentSource="tvrelay" onPickSymbol={onPickSymbol} />);
    await user.type(screen.getByRole("combobox"), "e");
    // Commands come first: ArrowDown twice passes both matching commands
    // ("Switch to dark mode", "Chart settings") to reach the symbol.
    await user.keyboard("{ArrowDown}{ArrowDown}");
    await user.keyboard("{Enter}");
    expect(onPickSymbol).toHaveBeenCalledWith("FX:EURUSD");
  });
});

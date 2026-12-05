import { useMemo } from "react";
import { useSymbolSessions } from "../market/index.ts";
import {
  nextSessionStartUtc,
  ruleForSessionSpec,
  ruleForSymbol,
  type SessionRule,
} from "../lib/session-calendar.ts";

/**
 * The next session opening for the current symbol, as a status-bar
 * note ("NY session in 2h 14m") — the same session math the session
 * breaks and the countdown use, so the note can never disagree with
 * them. The rule comes from the symbol's own TradingView session spec
 * while the relay serves it; in backup mode (no spec) it falls back to
 * the symbol category, exactly like the breaks do. Null while neither
 * is known, so no note is ever invented.
 */
export interface NextSessionNote {
  label: string;
  title: string;
}

/** Short name for a session rule — the rule's own description, never an invented exchange. */
export function sessionRuleName(rule: SessionRule): string {
  if (rule.kind === "ny-1700") return "NY session";
  if (rule.kind === "ny-0930") return "US session";
  if (rule.kind === "utc-midnight") return rule.tradesWeekends ? "New day" : "Next session";
  return "Next session";
}

/** "in 2h 14m" / "in 1d 3h" / "in 45m" for a millisecond delay (minute precision — the note recomputes once a minute). */
export function formatSessionIn(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  const d = Math.floor(s / 86_400);
  const h = Math.floor((s % 86_400) / 3600);
  const m = Math.floor((s % 3600) / 60);
  if (d > 0) return `in ${d}d ${h}h`;
  if (h > 0) return `in ${h}h ${String(m).padStart(2, "0")}m`;
  if (m > 0) return `in ${m}m`;
  return "in <1m";
}

export function useNextSessionNote(
  symbol: string,
  category: string | undefined,
  nowMs: number,
): NextSessionNote | null {
  const sessions = useSymbolSessions(symbol);
  // Recompute once a minute: the label only changes per minute, and the
  // status cluster already re-renders every second for the clock.
  const minute = Math.floor(nowMs / 60_000);
  return useMemo(() => {
    const rule = sessions
      ? ruleForSessionSpec({ session: sessions.session, timezone: sessions.timezone }, category)
      : category
        ? ruleForSymbol(category)
        : null;
    if (!rule) return null;
    const nextSec = nextSessionStartUtc(Math.floor(nowMs / 1000), rule);
    const name = sessionRuleName(rule);
    return {
      label: `${name} ${formatSessionIn(nextSec * 1000 - nowMs)}`,
      title: `${name} opens ${new Date(nextSec * 1000).toUTCString()}`,
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sessions, category, minute]);
}

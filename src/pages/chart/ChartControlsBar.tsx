/* eslint-disable react-refresh/only-export-components -- useLocalClock is shared with the shell status bar in TradingPage */
import {
  ArrowLeft,
  ArrowRight,
  CalendarArrowUp,
  CalendarClock,
  ChevronDown,
  Dices,
  Flag,
  Pause,
  Play,
  Rewind,
  RotateCcw,
  StepForward,
  ZoomIn,
  ZoomOut,
} from "lucide-react";
import { useEffect, useState } from "react";
import { cn } from "../../lib/utils.ts";
import { REPLAY_SPEEDS, type ReplayController } from "../../replay/useReplay.ts";
import type { Timeframe } from "../trading/constants.ts";
import { utcOffsetLabel } from "../../lib/chart-time.ts";
import { DATE_RANGES, intervalShort, type DateRange } from "./shared.ts";
import { notAvailable } from "./notAvailable.ts";
import { MenuItem, MenuTitle, Popover } from "./ui.tsx";


/** The chart's clock in the viewer's timezone, as TradingView shows it: "06:32:10 (UTC+8)". */
export function useLocalClock(): string {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const id = window.setInterval(() => setNow(new Date()), 1000);
    return () => window.clearInterval(id);
  }, []);
  const time = [now.getHours(), now.getMinutes(), now.getSeconds()].map((v) => String(v).padStart(2, "0")).join(":");
  const zone = utcOffsetLabel(now.getTime() / 1000);
  return zone === "UTC" ? `${time} UTC` : `${time} (${zone})`;
}

function speedLabel(s: number): string {
  return s >= 1 ? `${s} upd per 1 sec` : `1 upd per ${Math.round(1 / s)} sec`;
}

const NAVIGATION = [
  { action: "panLeft", label: "Pan chart left", Icon: ArrowLeft },
  { action: "panRight", label: "Pan chart right", Icon: ArrowRight },
  { action: "zoomOut", label: "Zoom chart out", Icon: ZoomOut },
  { action: "zoomIn", label: "Zoom chart in", Icon: ZoomIn },
  { action: "reset", label: "Reset chart view", Icon: RotateCcw },
] as const;

export type ChartNavigationAction = (typeof NAVIGATION)[number]["action"];

/** Canvas → Buttons: "Always visible" | "Visible on mouse over" | "Hidden". */
function visibilityClass(mode: string): string {
  if (mode === "Hidden") return "hidden";
  if (mode === "Visible on mouse over") return "opacity-0 transition-opacity duration-200 group-hover:opacity-100 focus-within:opacity-100";
  return "";
}

export function ChartControlsBar({
  onGoTo,
  canNavigate,
  onNavigate,
  navigationButtons,
  paneButtons,
  onRange,
  timeframe,
}: {
  onGoTo: (timeSec: number) => void;
  canNavigate: boolean;
  onNavigate: (action: ChartNavigationAction) => void;
  /** Canvas → Buttons → Navigation. */
  navigationButtons: string;
  /** Canvas → Buttons → Pane. */
  paneButtons: string;
  /** Date-range presets (1D…All). Absent when unset, and then the
      footer renders exactly as before. */
  onRange?: (range: DateRange) => void;
  /** Current interval: a range reads as pressed only while the
      interval it switched to is still current — picking an interval
      pill elsewhere clears it by itself, no effect needed. */
  timeframe?: Timeframe;
}) {
  const [goToOpen, setGoToOpen] = useState(false);
  const [goTo, setGoTo] = useState("");
  const [activeRange, setActiveRange] = useState<DateRange | null>(null);

  return (
    <div className="group relative flex min-h-[36px] shrink-0 flex-wrap items-center gap-x-2 border-t border-background bg-card px-2 text-[14px]">
      <div className={cn("flex items-center gap-2", visibilityClass(navigationButtons))}>
        <Popover
          open={goToOpen}
          onClose={() => setGoToOpen(false)}
          side="top"
          trigger={
            <button
              type="button"
              title="Go to date"
              aria-label="Go to date"
              aria-expanded={goToOpen}
              onClick={() => setGoToOpen((v) => !v)}
              className="flex h-[30px] items-center gap-1.5 rounded px-2 hover:bg-secondary"
            >
              <CalendarClock aria-hidden="true" className="h-[18px] w-[18px]" strokeWidth={1.5} />
              <span className="hidden sm:inline">Go to date</span>
            </button>
          }
        >
          <form
            className="flex items-end gap-2 px-3 py-2"
            onSubmit={(e) => {
              e.preventDefault();
              const ms = Date.parse(`${goTo}T00:00:00`);
              if (Number.isFinite(ms)) onGoTo(ms / 1000);
              setGoToOpen(false);
            }}
          >
            <label className="flex flex-col gap-1 text-[13px] text-muted-foreground">
              Go to date
              <input type="date" value={goTo} onChange={(e) => setGoTo(e.target.value)} className="h-8 text-[14px]" autoFocus />
            </label>
            <button type="submit" className="h-8 rounded bg-tv-active px-3 text-tv-active-foreground">
              Go to
            </button>
          </form>
        </Popover>
        <div role="group" aria-label="Chart navigation" className="flex shrink-0 items-center gap-0.5">
          {NAVIGATION.map(({ action, label, Icon }) => (
            <button
              key={action}
              type="button"
              aria-label={label}
              title={label}
              disabled={!canNavigate}
              onClick={() => onNavigate(action)}
              className="grid h-7 w-7 place-items-center rounded text-muted-foreground hover:bg-secondary hover:text-foreground disabled:opacity-40"
            >
              <Icon aria-hidden="true" className="h-4 w-4" strokeWidth={1.5} />
            </button>
          ))}
        </div>
      </div>

      {/* Layout (redesign/layout-brain): the date ranges finally surface.
          TradingView puts them in the chart footer next to "Go to date"
          — a point in time and a window in time belong together — and
          the range machinery (DATE_RANGES + onRange) was already built
          and plumbed, just never shown anywhere. */}
      {onRange && (
        <div role="group" aria-label="Date ranges" className="flex shrink-0 items-center gap-0.5">
          <span aria-hidden="true" className="mx-1 h-[22px] w-px shrink-0 bg-border" />
          {DATE_RANGES.map((r) => {
            // Derived, not stored: pressed while this range's interval is
            // the current one. An interval pill elsewhere clears it.
            const pressed = activeRange?.label === r.label && activeRange.timeframe === timeframe;
            return (
              <button
                key={r.label}
                type="button"
                title={r.title}
                aria-pressed={pressed}
                onClick={() => {
                  setActiveRange(r);
                  onRange(r);
                }}
                className={cn(
                  "h-[30px] rounded px-2 text-[13px] tabular-nums",
                  pressed
                    ? "bg-[var(--accent-primary)] font-medium text-[var(--text-on-accent)]"
                    : "text-[var(--text-secondary)] hover:bg-secondary hover:text-foreground",
                )}
              >
                {r.label}
              </button>
            );
          })}
        </div>
      )}

      <div className={cn("ml-auto flex items-center pr-1 text-[13px] tabular-nums", visibilityClass(paneButtons))}>
        <button type="button" title="Regular trading hours" onClick={() => notAvailable("Trading session settings")} className="h-[30px] rounded px-2 hover:bg-secondary">
          RTH
        </button>
        <span className="mx-1 h-[22px] w-px bg-border" />
        <button type="button" title="Adjust data for dividends" onClick={() => notAvailable("Dividend adjustment")} className="h-[30px] rounded px-2 hover:bg-secondary">
          ADJ
        </button>
      </div>
    </div>
  );
}

/**
 * The replay controls row TradingView adds between the time axis and the
 * chart footer while Bar replay is on, centred:
 * Select bar ▾ │ ▷ ▷| 1x 15m │ ▷|| (jump to real-time).
 */
export function ReplayToolbarRow(props: Parameters<typeof ReplayToolbar>[0]) {
  return (
    <div className="relative flex h-[48px] shrink-0 items-center justify-center border-t border-background bg-card text-[14px]">
      <ReplayToolbar {...props} />
    </div>
  );
}

function ReplayToolbar({
  replay,
  timeframe,
  onTimeframe,
  onFirst,
  onRandom,
  onDate,
}: {
  replay: ReplayController;
  timeframe: Timeframe;
  onTimeframe: (tf: Timeframe) => void;
  onFirst: () => void;
  onRandom: () => void;
  onDate: (timeSec: number) => void;
}) {
  const [menu, setMenu] = useState<"timing" | "speed" | "date" | null>(null);
  const [day, setDay] = useState("");
  const picking = replay.mode === "picking";
  const running = replay.mode === "running";
  const atEnd = !!replay.snapshot && replay.snapshot.state.index >= replay.snapshot.state.total - 1;
  const atStart = !!replay.snapshot && replay.snapshot.state.index <= 0;
  // A-041: reverse play is active while the replay is playing backwards.
  const reversing = replay.direction === "reverse" && replay.playing;
  const close = () => setMenu(null);

  return (
    <div className="flex h-[38px] items-center" role="toolbar" aria-label="Bar replay">
      <button
        type="button"
        title="Select bar"
        onClick={() => (picking ? undefined : replay.pickAgain())}
        className={cn(
          "flex h-[30px] items-center gap-1.5 rounded px-2",
          picking ? "bg-secondary" : "hover:bg-secondary",
        )}
      >
        <SelectBarIcon />
        <span>Select bar</span>
      </button>
      <Popover
        open={menu === "timing" || menu === "date"}
        onClose={close}
        side="top"
        align="center"
        trigger={
          <button
            type="button"
            title="Replay timing"
            onClick={() => setMenu(menu ? null : "timing")}
            className="flex h-[30px] w-6 items-center justify-center rounded hover:bg-secondary"
          >
            <ChevronDown className="h-4 w-4" />
          </button>
        }
      >
        {menu === "date" ? (
          <form
            className="flex items-end gap-2 px-3 py-2"
            onSubmit={(e) => {
              e.preventDefault();
              // Midnight in the viewer's timezone, like the chart's labels.
              const ms = Date.parse(`${day}T00:00:00`);
              if (Number.isFinite(ms)) onDate(ms / 1000);
              close();
            }}
          >
            <label className="flex flex-col gap-1 text-[13px] text-muted-foreground">
              Start replay from
              <input type="date" value={day} onChange={(e) => setDay(e.target.value)} className="h-8 text-[14px]" autoFocus />
            </label>
            <button type="submit" className="h-8 rounded bg-tv-active px-3 text-tv-active-foreground">
              Start
            </button>
          </form>
        ) : (
          <>
            <MenuTitle>Replay timing</MenuTitle>
            <MenuItem icon={<SelectBarIcon />} selected={picking} onClick={() => { replay.pickAgain(); close(); }}>
              Select bar
            </MenuItem>
            <MenuItem icon={<CalendarArrowUp className="h-[18px] w-[18px]" strokeWidth={1.5} />} onClick={() => setMenu("date")}>
              Select date…
            </MenuItem>
            <MenuItem icon={<Flag className="h-[18px] w-[18px]" strokeWidth={1.5} />} onClick={() => { onFirst(); close(); }}>
              Select the first available date
            </MenuItem>
            <MenuItem icon={<Dices className="h-[18px] w-[18px]" strokeWidth={1.5} />} onClick={() => { onRandom(); close(); }}>
              Random bar
            </MenuItem>
          </>
        )}
      </Popover>

      <span className="mx-2 h-[22px] w-px bg-border" />

      <button
        type="button"
        title={replay.playing && replay.direction === "forward" ? "Pause (Shift + ↓)" : "Play (Shift + ↓)"}
        disabled={!running || (atEnd && !replay.playing)}
        onClick={replay.toggle}
        className="flex h-[30px] w-[30px] items-center justify-center rounded hover:bg-secondary disabled:opacity-40"
      >
        {replay.playing && replay.direction === "forward" ? <Pause className="h-[18px] w-[18px]" strokeWidth={1.5} /> : <Play className="h-[18px] w-[18px]" strokeWidth={1.5} />}
      </button>
      {/*
       * A-041: reverse play — the bars play backwards at the replay speed,
       * shrinking the replayed series as the cursor moves back. Pressing it
       * while playing forward switches to reverse; pressing it while
       * reversing pauses (like the play button pauses forward play).
       * Pressing play while reversing switches back to forward play.
       */}
      <button
        type="button"
        title={reversing ? "Pause reverse" : "Play in reverse"}
        aria-label={reversing ? "Pause reverse" : "Play in reverse"}
        aria-pressed={reversing}
        disabled={!running || (atStart && !reversing)}
        onClick={() => (reversing ? replay.pause() : replay.reverse())}
        className={cn(
          "flex h-[30px] w-[30px] items-center justify-center rounded hover:bg-secondary disabled:opacity-40",
          reversing && "bg-secondary",
        )}
      >
        <Rewind className="h-[18px] w-[18px]" strokeWidth={1.5} />
      </button>
      <button
        type="button"
        title="Forward (Shift + →)"
        disabled={!running || atEnd}
        onClick={() => replay.step(1)}
        className="flex h-[30px] w-[30px] items-center justify-center rounded hover:bg-secondary disabled:opacity-40"
      >
        <StepForward className="h-[18px] w-[18px]" strokeWidth={1.5} />
      </button>

      <Popover
        open={menu === "speed"}
        onClose={close}
        side="top"
        align="center"
        trigger={
          <button
            type="button"
            title="Replay speed"
            onClick={() => setMenu(menu === "speed" ? null : "speed")}
            className={cn("flex h-[30px] items-center rounded px-1.5 tabular-nums", menu === "speed" ? "bg-secondary" : "hover:bg-secondary")}
          >
            {replay.speed}x
          </button>
        }
      >
        <MenuTitle>Replay speed</MenuTitle>
        {REPLAY_SPEEDS.map((s) => (
          <MenuItem key={s} selected={s === replay.speed} hint={speedLabel(s)} onClick={() => { replay.setSpeed(s); close(); }}>
            {s}x
          </MenuItem>
        ))}
      </Popover>

      <IntervalCycler timeframe={timeframe} onTimeframe={onTimeframe} />

      <span className="mx-2 h-[22px] w-px bg-border" />

      <button
        type="button"
        title="Jump to real-time"
        onClick={replay.exit}
        className="flex h-[30px] w-[30px] items-center justify-center rounded hover:bg-secondary"
      >
        <JumpToRealtimeIcon />
      </button>
    </div>
  );
}

const CYCLE: Timeframe[] = ["1m", "5m", "15m", "30m", "1h", "4h", "1d", "1w"];

/** The interval button inside the replay toolbar: a short menu of intervals. */
function IntervalCycler({ timeframe, onTimeframe }: { timeframe: Timeframe; onTimeframe: (tf: Timeframe) => void }) {
  const [open, setOpen] = useState(false);
  return (
    <Popover
      open={open}
      onClose={() => setOpen(false)}
      side="top"
      align="center"
      trigger={
        <button
          type="button"
          title="Replay update interval"
          onClick={() => setOpen((v) => !v)}
          className={cn("flex h-[30px] min-w-[30px] items-center justify-center rounded px-1.5", open ? "bg-secondary" : "hover:bg-secondary")}
        >
          {intervalShort(timeframe)}
        </button>
      }
    >
      <MenuTitle>Interval</MenuTitle>
      {CYCLE.map((tf) => (
        <MenuItem key={tf} selected={tf === timeframe} onClick={() => { onTimeframe(tf); setOpen(false); }}>
          {intervalShort(tf)}
        </MenuItem>
      ))}
    </Popover>
  );
}

/** A bar with an arrow pointing back at it: "start from this bar". */
function SelectBarIcon() {
  return (
    <svg viewBox="0 0 20 20" className="h-[18px] w-[18px]" fill="none" stroke="currentColor" strokeWidth="1.4" aria-hidden="true">
      <rect x="3" y="3" width="3" height="14" rx="0.5" />
      <path d="M17 10H9M12 7l-3 3 3 3" />
    </svg>
  );
}

function JumpToRealtimeIcon() {
  return (
    <svg viewBox="0 0 20 20" className="h-[18px] w-[18px]" fill="none" stroke="currentColor" strokeWidth="1.4" aria-hidden="true">
      <path d="M4 4l7 6-7 6z" />
      <path d="M14 4v12M17 4v12" />
    </svg>
  );
}

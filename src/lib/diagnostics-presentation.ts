import type { SyncDiagnostics } from "../services/syncDiagnostics.ts";
import type { FeedStatus } from "../market/feeds/status.ts";
import type { ProviderMetrics } from "../market/diagnostics.ts";

export type HealthTone = "good" | "neutral" | "warn" | "bad";
export const HEALTH_TEXT: Record<HealthTone,string> = {
  good:"text-emerald-400", neutral:"text-muted-foreground", warn:"text-amber-400", bad:"text-red-400",
};
export const HEALTH_DOT: Record<HealthTone,string> = {
  good:"bg-emerald-500", neutral:"bg-zinc-500", warn:"bg-amber-400", bad:"bg-red-500",
};

export function summarizeSync(d: SyncDiagnostics): { title:string; detail:string; tone:HealthTone } {
  if (d.attentionTotal || d.outbox.status==="corrupt")
    return {title:"Action needed",detail:"A queued write cannot be applied as written. Your data is safe locally — review it in the sync panel.",tone:"bad"};
  if (d.realtime.status==="failed") return {title:"Live sync unavailable",detail:"Changes may not reach other devices automatically. Check connection details.",tone:"warn"};
  if (d.pendingTotal) return {title:"Saving changes",detail:`Waiting for the database to confirm ${d.pendingTotal} queued change(s)${d.nextRetryAtMs ? ` — next retry ${new Date(d.nextRetryAtMs).toLocaleTimeString()}` : ""}.`,tone:"warn"};
  if (d.realtime.status==="connected") return {title:"No sync issues recorded",detail:"Live sync is connected. No pending writes or rejected writes. Verify your chart for a fresh content check.",tone:"good"};
  return {title:"No queued changes",detail:"No pending writes or rejected writes. Live synchronization is not currently confirmed.",tone:"neutral"};
}

export function describeProvider(enabled:boolean, status:FeedStatus|undefined, metrics:ProviderMetrics|undefined, now:number, missingBridge=false): {label:string;detail:string;tone:HealthTone;recent:boolean;reachable:boolean} {
  const base={recent:false,reachable:false};
  if (!enabled) return {...base,label:missingBridge?"Setup required":"Disabled",detail:missingBridge?"No hosted bridge configured.":"Not enabled in this workspace.",tone:"neutral"};
  const recent=metrics?.lastTickAt!=null && now-metrics.lastTickAt<30_000;
  const reachable=metrics?.lastProbeOk===true || recent || status?.state==="online" || status?.state==="cached";
  const evidence={recent,reachable};
  if (status?.state==="offline") return {...evidence,reachable:false,label:"Connection failed",detail:status.msg || metrics?.lastError || "Provider reported a connection failure.",tone:"bad"};
  if (status?.state==="reconnecting") return {...evidence,label:"Reconnecting",detail:status.msg || "Trying to restore the connection.",tone:"warn"};
  // A failed probe never hides a feed that is still ticking (same rule as
  // isRelayDown in backupFailover.ts): a fresh accepted tick proves the
  // connection delivers, so the probe — one instant's /health answer —
  // must not outrank it. With no fresh tick the failed probe still reads
  // "Check failed" honestly.
  if (metrics?.lastProbeOk===false && !recent) return {...evidence,reachable:recent,label:"Check failed",detail:metrics.lastError || "Last health check did not succeed.",tone:"warn"};
  if (status?.state==="cached" && /market closed/i.test(status.msg)) return {...evidence,label:"Market closed",detail:"Provider reports a closed market; no live price expected.",tone:"neutral"};
  if (status?.state==="cached" && /REST poll|via poll|recent trades via REST/i.test(status.msg)) return {...evidence,label:"HTTP updates",detail:recent?"Recent price events received by polling.":"Polling for new price events; none accepted recently.",tone:recent?"good":"neutral"};
  if (recent) return {...evidence,label:"Receiving prices",detail:"Accepted price event within the last 30 seconds.",tone:"good"};
  if (status?.state==="connecting") return {...evidence,label:"Connecting",detail:"Waiting for the connection or first price update.",tone:"neutral"};
  if (reachable) return {...evidence,label:"Available · idle",detail:"Service responded, but no recent accepted price events. This is not proof of live streaming.",tone:"neutral"};
  return {...base,label:"Not checked yet",detail:"No successful health check or recent price event recorded.",tone:"neutral"};
}

export interface FeedProviderView {
  view: { recent: boolean; reachable: boolean; tone: HealthTone };
}

/**
 * Count the ACTIVE feed's providers for the monitor's summary tiles:
 * total = the providers in the list, receiving = accepted a tick in the
 * last 30 s, reachable = answered a probe or has a live connection,
 * issues = the ones in a bad/warn state. The caller passes only the
 * active feed's rows — in backup mode that is the backup providers, so
 * the count never mixes the idle relay in (the old code counted only the
 * live list, so backup mode read "0 / 1" even while Deriv was ticking).
 */
export function countFeedProviders(providers: readonly FeedProviderView[]): {
  total: number;
  receiving: number;
  reachable: number;
  issues: number;
} {
  return {
    total: providers.length,
    receiving: providers.filter((p) => p.view.recent).length,
    reachable: providers.filter((p) => p.view.reachable).length,
    issues: providers.filter((p) => p.view.tone === "bad" || p.view.tone === "warn").length,
  };
}

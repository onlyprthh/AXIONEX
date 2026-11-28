import { abortError } from "../abort.ts";
import { ProviderError } from "../types.ts";

type Reply = Record<string, unknown>;
type Job = {
  request: Reply;
  signal?: AbortSignal;
  resolve: (value: Reply) => void;
  reject: (error: Error) => void;
  timer?: ReturnType<typeof setTimeout>;
  onAbort?: () => void;
  slot?: Slot;
  done: boolean;
  id: number;
};
type Slot = { socket?: WebSocket; job?: Job; idle?: ReturnType<typeof setTimeout> };

/** Independent, bounded history transport. A worker owns one in-flight RPC;
 * idle sockets are reused, never shared with the live subscription transport.
 * A rate-limit response pauses the entire pool, not just one worker.
 */
export class DerivHistoryPool {
  private readonly slots: Slot[];
  private readonly queue: Job[] = [];
  private nextId = 0;
  private cooldownUntil = 0;
  private recentRequests: number[] = [];
  private olderRequests: number[] = [];
  private closed = false;

  constructor(private readonly Socket: typeof WebSocket, private readonly url: string, size = 3,
    private readonly timeoutMs = 12_000, private readonly idleMs = 45_000) {
    this.slots = Array.from({ length: Math.max(1, Math.min(5, Math.floor(size) || 1)) }, () => ({}));
  }

  request(request: Reply, signal?: AbortSignal): Promise<Reply> {
    if (signal?.aborted) return Promise.reject(abortError(signal));
    if (this.closed) return Promise.reject(new ProviderError("deriv", "history pool closed"));
    if (Date.now() < this.cooldownUntil) return Promise.reject(new ProviderError("deriv", "RateLimit: history pool cooling down", 429));
    if (this.queue.length >= 64) return Promise.reject(new ProviderError("deriv", "history queue full"));
    return new Promise((resolve, reject) => {
      const job: Job = { request, signal, resolve, reject, done: false, id: ++this.nextId };
      job.onAbort = () => this.finish(job, undefined, abortError(signal), true);
      signal?.addEventListener("abort", job.onAbort, { once: true });
      job.timer = setTimeout(() => this.finish(job, undefined, new ProviderError("deriv", "request timed out"), true), this.timeoutMs);
      this.queue.push(job);
      this.pump();
    });
  }

  private closeSocket(slot: Slot): void {
    if (slot.idle !== undefined) clearTimeout(slot.idle);
    slot.idle = undefined;
    const ws = slot.socket;
    slot.socket = undefined;
    if (ws) {
      ws.onopen = null; ws.onmessage = null; ws.onclose = null; ws.onerror = null;
      try { ws.close(); } catch { /* already closed */ }
    }
  }

  private finish(job: Job, reply?: Reply, error?: Error, discard = false, pump = true): void {
    if (job.done) return;
    job.done = true;
    if (job.timer !== undefined) clearTimeout(job.timer);
    if (job.onAbort) job.signal?.removeEventListener("abort", job.onAbort);
    const idx = this.queue.indexOf(job);
    if (idx >= 0) this.queue.splice(idx, 1);
    const slot = job.slot;
    if (slot?.job === job) {
      slot.job = undefined;
      if (discard || slot.socket?.readyState !== 1) this.closeSocket(slot);
      else slot.idle = setTimeout(() => this.closeSocket(slot), this.idleMs);
    }
    if (error) job.reject(error);
    else if (reply) job.resolve(reply);
    else job.reject(new ProviderError("deriv", "empty history response"));
    if (pump) this.pump();
  }

  private pump(): void {
    if (this.closed || Date.now() < this.cooldownUntil) return;
    for (const slot of this.slots) {
      if (slot.job) continue;
      const job = this.queue.shift();
      if (!job) break;
      if (job.done) continue;
      slot.job = job;
      job.slot = slot;
      if (slot.idle !== undefined) clearTimeout(slot.idle);
      slot.idle = undefined;
      if (slot.socket?.readyState === 1) {
        this.send(slot, job);
        continue;
      }
      this.closeSocket(slot);
      try {
        const ws = new this.Socket(this.url);
        slot.socket = ws;
        ws.onopen = () => { if (slot.socket === ws && slot.job) this.send(slot, slot.job); };
        ws.onmessage = (event) => {
          if (slot.socket !== ws || !slot.job) return;
          let reply: Reply;
          try { reply = JSON.parse(String(event.data)) as Reply; } catch { return; }
          if (!reply || typeof reply !== "object" || reply.req_id !== slot.job.id) return;
          const err = reply.error as { code?: string; message?: string } | undefined;
          if (/rate.?limit|too many requests/i.test(String(err?.code ?? "") + " " + String(err?.message ?? ""))) {
            this.cooldownUntil = Date.now() + 60_000;
            for (const queued of [...this.queue]) this.finish(queued, undefined, new ProviderError("deriv", "RateLimit: history pool cooling down", 429), false, false);
          }
          this.finish(slot.job, reply);
        };
        const gone = () => {
          if (slot.socket !== ws) return;
          if (slot.job) this.finish(slot.job, undefined, new ProviderError("deriv", "connection lost"), true);
          else this.closeSocket(slot);
        };
        ws.onclose = gone;
        ws.onerror = gone;
      } catch {
        this.finish(job, undefined, new ProviderError("deriv", "WebSocket initialization failed"), true);
      }
    }
  }

  private send(slot: Slot, job: Job): void {
    const now = Date.now();
    const cutoff = now - 60_000;
    this.recentRequests = this.recentRequests.filter(t => t > cutoff);
    this.olderRequests = this.olderRequests.filter(t => t > cutoff);
    const end = job.request.end === "latest" ? now / 1000 : Number(job.request.end);
    const explicitStart = job.request.start == null ? NaN : Number(job.request.start);
    const inferredStart = end - Number(job.request.granularity ?? 0) * Number(job.request.count ?? 0);
    const oldest = Math.min(end, Number.isFinite(explicitStart) ? explicitStart : inferredStart);
    const older = Number.isFinite(oldest) && oldest < now / 1000 - 60 * 86_400;
    // Deriv's published IP/app limits are 30/min for >60-day history
    // and 220/min for ordinary calls. Keep headroom for live/discovery
    // and never multiply the budget by the number of worker sockets.
    if (now < this.cooldownUntil || this.recentRequests.length >= 150 ||
        (older && this.olderRequests.length >= 24)) {
      this.finish(job, undefined, new ProviderError("deriv", "RateLimit: local history budget exhausted", 429), false);
      return;
    }
    this.recentRequests.push(now);
    if (older) this.olderRequests.push(now);
    try { slot.socket!.send(JSON.stringify({ ...job.request, req_id: job.id })); }
    catch { this.finish(job, undefined, new ProviderError("deriv", "not connected"), true); }
  }

  dispose(): void {
    this.closed = true;
    for (const job of [...this.queue]) this.finish(job, undefined, new ProviderError("deriv", "history pool closed"), true, false);
    for (const slot of this.slots) {
      if (slot.job) this.finish(slot.job, undefined, new ProviderError("deriv", "history pool closed"), true, false);
      this.closeSocket(slot);
    }
  }
}

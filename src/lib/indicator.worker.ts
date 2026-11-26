import { computeIndicators, type IndicatorJob } from "./indicator-compute.ts";

self.addEventListener("message", (event: MessageEvent<IndicatorJob>) => {
  try {
    self.postMessage({ ok: true, results: computeIndicators(event.data.candles, event.data.indicators) });
  } catch {
    self.postMessage({ ok: false });
  }
});

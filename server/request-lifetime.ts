import type { ServerResponse } from "node:http";

/** A single deadline and disconnect signal shared by the upstream operation. */
export function createRequestLifetime(
  response: Pick<ServerResponse, "once" | "off" | "destroyed" | "writableEnded">,
  timeoutMs: number,
) {
  const controller = new AbortController();
  const disconnect = () => {
    if (!response.writableEnded) controller.abort(new Error("Market request disconnected"));
  };
  response.once("close", disconnect);
  if (response.destroyed) disconnect();
  const timer = setTimeout(() => controller.abort(new Error("Market request deadline exceeded")), timeoutMs);
  return {
    signal: controller.signal,
    dispose() {
      clearTimeout(timer);
      response.off("close", disconnect);
    },
  };
}

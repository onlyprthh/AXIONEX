interface ResponseLifetime {
  readonly destroyed: boolean;
  readonly writableEnded: boolean;
  once(event: "close", listener: () => void): unknown;
  off(event: "close", listener: () => void): unknown;
}

/** A single deadline and disconnect signal shared by the upstream operation. */
export function createRequestLifetime(
  response: ResponseLifetime,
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

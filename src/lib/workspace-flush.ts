type Flush = () => boolean | Promise<boolean>;

const participants = new Set<Flush>();
let generation = 0;
let inFlight: Promise<boolean> | undefined;

export function registerWorkspaceFlush(flush: Flush): () => void {
  participants.add(flush);
  generation++;
  return () => { participants.delete(flush); generation++; };
}

/** Called when a domain accepts a new edit while a flush could be in progress. */
export function markWorkspaceDirty(): void {
  generation++;
}

/** Await the local durability checks. Cloud availability is independent of a durable queue. */
export function flushWorkspace(): Promise<boolean> {
  if (inFlight) return inFlight;
  let expired = false;
  let timer: ReturnType<typeof setTimeout>;
  const deadline = new Promise<boolean>((resolve) => {
    timer = setTimeout(() => { expired = true; resolve(false); }, 5_000);
  });
  const flush = async () => {
    while (!expired) {
      const before = generation;
      const results = await Promise.allSettled(
        [...participants].map((participant) => Promise.resolve().then(participant)),
      );
      if (before === generation) {
        return results.every((result) => result.status === "fulfilled" && result.value);
      }
    }
    return false;
  };
  inFlight = Promise.race([flush(), deadline]).finally(() => {
    clearTimeout(timer);
    inFlight = undefined;
  });
  return inFlight;
}

// Wait for a stream of change events to go quiet, with a floor and a ceiling.
// Used before a prompt, to give a language server a moment to re-analyze files
// the agent just edited. Pure: the subscription and the signal are injected.

export interface QuietWaitOptions {
  /** Wait at least this long, so a server that has not started yet gets a chance. */
  minMs: number;
  /** Then stop once no change came for this long. */
  quietMs: number;
  /** Never wait longer than this. */
  maxMs: number;
  /** Called once if the wait passes this point, so the user sees why nothing happens yet. */
  slowAfterMs: number;
  onSlow: () => void;
  signal?: AbortSignal;
}

/** Resolves true when the wait ended by itself, false when `signal` aborted it. */
export function waitForQuiet(
  subscribe: (onChange: () => void) => { dispose(): void },
  o: QuietWaitOptions
): Promise<boolean> {
  return new Promise((resolve) => {
    const start = Date.now();
    let lastChange = start;
    let slow = false;
    const sub = subscribe(() => {
      lastChange = Date.now();
    });
    const done = (completed: boolean): void => {
      clearInterval(timer);
      o.signal?.removeEventListener("abort", onAbort);
      sub.dispose();
      resolve(completed);
    };
    const onAbort = (): void => done(false);
    const tick = (): void => {
      const now = Date.now();
      if (!slow && now - start >= o.slowAfterMs) {
        slow = true;
        o.onSlow();
      }
      if (now - start >= o.maxMs || (now - start >= o.minMs && now - lastChange >= o.quietMs)) {
        done(true);
      }
    };
    const timer = setInterval(tick, 25);
    if (o.signal?.aborted) {
      done(false);
      return;
    }
    o.signal?.addEventListener("abort", onAbort);
  });
}

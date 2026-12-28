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

/**
 * Why the wait ended: `quiet` (nothing changed for `quietMs`), `timeout` (it
 * hit `maxMs` while changes were still coming, so the result may be incomplete),
 * or `aborted` (by `signal`).
 */
export type WaitResult = "quiet" | "timeout" | "aborted";

export function waitForQuiet(
  subscribe: (onChange: () => void) => { dispose(): void },
  o: QuietWaitOptions
): Promise<WaitResult> {
  return new Promise((resolve) => {
    const start = Date.now();
    let lastChange = start;
    let slow = false;
    const sub = subscribe(() => {
      lastChange = Date.now();
    });
    const done = (result: WaitResult): void => {
      clearInterval(timer);
      o.signal?.removeEventListener("abort", onAbort);
      sub.dispose();
      resolve(result);
    };
    const onAbort = (): void => done("aborted");
    const tick = (): void => {
      const now = Date.now();
      if (!slow && now - start >= o.slowAfterMs) {
        slow = true;
        o.onSlow();
      }
      if (now - start >= o.minMs && now - lastChange >= o.quietMs) {
        done("quiet");
      } else if (now - start >= o.maxMs) {
        done("timeout");
      }
    };
    const timer = setInterval(tick, 25);
    if (o.signal?.aborted) {
      done("aborted");
      return;
    }
    o.signal?.addEventListener("abort", onAbort);
  });
}

// What a phone gets of a chat. The Mac keeps up to 32 MB of a chat; a phone's
// browser tab runs out of memory on far less and reloads in a loop, so a new
// page gets only the end of the chat, and big tool output is cut to what a
// card shows anyway. Pure (no vscode import).

/** Most JSON characters a new page gets for the chat itself. */
export const SNAPSHOT_CHARS = 2 * 1024 * 1024;
/** Most messages a new page gets (streamed replies are many small ones). */
export const SNAPSHOT_MESSAGES = 3000;
/** A tool card shows the last 4000 characters of output; keep a little more. */
export const OUTPUT_CHARS = 8000;
/** Over this (old plus new text), a diff is left out; the card keeps its title. */
export const DIFF_CHARS = 256 * 1024;

export const EARLIER_NOTE = "Earlier messages are only shown on the Mac.";

export interface SnapshotLimits {
  chars: number;
  messages: number;
}

type Msg = {
  type?: string;
  event?: { kind?: string; output?: unknown; diff?: unknown };
};

/** Shown once per chat: the newest copy is all a page needs. */
const STATE_KINDS = new Set(["configOptions", "availableCommands", "contextUsage"]);

function kindOf(msg: unknown): string | undefined {
  const m = msg as Msg;
  return m?.type === "event" ? m.event?.kind : undefined;
}

/** A prompt: where a turn of the chat starts (also used by the phone's page to trim itself). */
export function isTurnStart(msg: unknown): boolean {
  return (msg as Msg)?.type === "userMessage" || kindOf(msg) === "userMessage";
}

/** A card still waiting for an answer: kept even when older than the cut. */
function isOpenCard(msg: unknown): boolean {
  const k = kindOf(msg);
  return k === "approvalRequest" || k === "question";
}

function diffSize(diff: unknown): number {
  const d = diff as { oldText?: unknown; newText?: unknown } | undefined;
  if (!d || typeof d !== "object") {
    return 0;
  }
  return (typeof d.oldText === "string" ? d.oldText.length : 0) + (typeof d.newText === "string" ? d.newText.length : 0);
}

/** The message as a phone gets it: long output cut to its end, huge diffs left out. Unchanged messages are returned as they are. */
export function lightenForRemote(msg: unknown): unknown {
  const m = msg as Msg;
  const ev = m?.type === "event" ? m.event : undefined;
  if (!ev || typeof ev !== "object") {
    return msg;
  }
  let out: Record<string, unknown> | undefined;
  const copy = (): Record<string, unknown> => (out ??= { ...(ev as Record<string, unknown>) });
  if (typeof ev.output === "string" && ev.output.length > OUTPUT_CHARS) {
    copy().output = "…(start cut)\n" + ev.output.slice(-OUTPUT_CHARS);
  }
  if (diffSize(ev.diff) > DIFF_CHARS) {
    delete copy().diff;
  }
  return out ? { ...(msg as Record<string, unknown>), event: out } : msg;
}

function stringify(msg: unknown): string | undefined {
  try {
    return JSON.stringify(msg);
  } catch {
    return undefined;
  }
}

/**
 * The chat for a new page, as JSON lines in order: `ready`, then the end of
 * the chat (from the start of a turn when one fits), then the latest state.
 * When older messages are left out, a notice says so.
 */
export function remoteSnapshot(msgs: readonly unknown[], limits: SnapshotLimits = { chars: SNAPSHOT_CHARS, messages: SNAPSHOT_MESSAGES }): string[] {
  const head: string[] = [];
  const tail: string[] = [];
  const body: Array<{ msg: unknown; json: string }> = [];
  for (const msg of msgs) {
    const json = stringify(lightenForRemote(msg));
    if (json === undefined) {
      continue;
    }
    if ((msg as Msg)?.type === "ready") {
      head.push(json);
    } else if (STATE_KINDS.has(kindOf(msg) ?? "")) {
      tail.push(json);
    } else {
      body.push({ msg, json });
    }
  }
  // Walk back from the end while the budget lasts; the newest message always goes.
  let cut = body.length;
  let chars = 0;
  while (cut > 0) {
    const size = body[cut - 1].json.length;
    if (cut < body.length && (chars + size > limits.chars || body.length - cut >= limits.messages)) {
      break;
    }
    chars += size;
    cut--;
  }
  if (cut > 0) {
    // Start at a prompt so the first turn shown is whole, when the kept part has one.
    const turn = body.findIndex((e, i) => i >= cut && isTurnStart(e.msg));
    if (turn > cut) {
      cut = turn;
    }
  }
  const kept = body.filter((e, i) => i >= cut || isOpenCard(e.msg)).map((e) => e.json);
  const note = cut > 0 ? [JSON.stringify({ type: "notice", text: EARLIER_NOTE })] : [];
  return [...head, ...note, ...kept, ...tail];
}

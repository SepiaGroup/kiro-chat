// What a phone gets of a chat. The Mac keeps up to 32 MB of a chat; a phone's
// page is kept far smaller so it stays quick: a new page gets only the end of
// the chat, and every message to a phone (snapshot and live) is limited in
// size. Pure (no vscode import). The webview bundles (remoteShim.js and
// webview.js) import from this file too, so it must stay free of Node APIs.

/** Most JSON characters a new page gets for the chat itself. */
export const SNAPSHOT_CHARS = 2 * 1024 * 1024;
/** Most messages a new page gets (streamed replies are many small ones). */
export const SNAPSHOT_MESSAGES = 3000;
/** A tool card shows the last 4000 characters of output; keep a little more. */
export const OUTPUT_CHARS = 8000;
/** Over this (old plus new text), a diff is left out; the card keeps its title. */
export const DIFF_CHARS = 256 * 1024;
/** Images of one prompt, in base64 characters, a phone gets. Over it, the prompt shows without them. */
export const IMAGE_CHARS = 1024 * 1024;
/** Prompt text a phone gets (the same as the longest prompt a phone may send). */
export const PROMPT_CHARS = 200_000;
/** Any message still bigger than this after the cuts above is not sent to a phone. */
export const MESSAGE_CHARS = 1024 * 1024;

/** Put before the end of an output that was cut (tool cards show the same). */
export const START_CUT = "…(start cut)\n";
export const EARLIER_NOTE = "Earlier messages are only shown on the Mac.";
export const TOO_BIG_NOTE = "A message too large for this page is only shown on the Mac.";

export interface SnapshotLimits {
  chars: number;
  messages: number;
}

type Msg = {
  type?: string;
  text?: unknown;
  images?: unknown;
  event?: { kind?: string; toolCallId?: unknown; status?: unknown; title?: unknown; output?: unknown; diff?: unknown };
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

/** A card still waiting for an answer: kept even when older than the cut, and never replaced. */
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

function imageChars(images: unknown): number {
  return Array.isArray(images) ? images.reduce((n: number, im) => n + (typeof im?.data === "string" ? im.data.length : 0), 0) : 0;
}

/** A prompt as a phone gets it: images over the limit and very long text left out, with a line saying so. */
function lightenPrompt(m: Msg): Msg {
  let text = typeof m.text === "string" ? m.text : "";
  let changed = false;
  if (text.length > PROMPT_CHARS) {
    text = text.slice(0, PROMPT_CHARS) + "\n…(the rest is only shown on the Mac)";
    changed = true;
  }
  let images = m.images;
  if (imageChars(images) > IMAGE_CHARS) {
    const n = (images as unknown[]).length;
    text += `\n(${n === 1 ? "The image is" : `${n} images are`} only shown on the Mac.)`;
    images = [];
    changed = true;
  }
  return changed ? { ...m, text, images } : m;
}

/** The message as a phone gets it: long output cut to its end, huge diffs and images left out. Unchanged messages are returned as they are. */
export function lightenForRemote(msg: unknown): unknown {
  const m = msg as Msg;
  if (m?.type === "userMessage") {
    return lightenPrompt(m);
  }
  const ev = m?.type === "event" ? m.event : undefined;
  if (!ev || typeof ev !== "object") {
    return msg;
  }
  let out: Record<string, unknown> | undefined;
  const copy = (): Record<string, unknown> => (out ??= { ...(ev as Record<string, unknown>) });
  if (typeof ev.output === "string" && ev.output.length > OUTPUT_CHARS) {
    copy().output = START_CUT + ev.output.slice(-OUTPUT_CHARS);
  }
  if (diffSize(ev.diff) > DIFF_CHARS) {
    delete copy().diff;
  }
  if (ev.kind === "userMessage" && typeof (ev as { text?: unknown }).text === "string" && ((ev as { text: string }).text.length > PROMPT_CHARS)) {
    copy().text = (ev as { text: string }).text.slice(0, PROMPT_CHARS) + "\n…(the rest is only shown on the Mac)";
  }
  return out ? { ...(msg as Record<string, unknown>), event: out } : msg;
}

/**
 * The JSON a phone gets for a message, or undefined when it cannot be sent
 * (it does not serialize). After `lightenForRemote`, a message still over
 * MESSAGE_CHARS (a field no rule above covers) is replaced: a tool event
 * keeps its id, status and title so its card still ends; anything else
 * becomes a notice. Waiting approvals and questions always go whole, so they
 * can be answered.
 */
export function remoteJson(msg: unknown): string | undefined {
  let json: string | undefined;
  try {
    json = JSON.stringify(lightenForRemote(msg));
  } catch {
    return undefined;
  }
  if (json === undefined || json.length <= MESSAGE_CHARS || isOpenCard(msg)) {
    return json;
  }
  const ev = (msg as Msg).event;
  if (ev && typeof ev.toolCallId === "string") {
    const { kind, toolCallId, status, title } = ev;
    return JSON.stringify({ type: "event", event: { kind, toolCallId, status, title } });
  }
  return JSON.stringify({ type: "notice", text: TOO_BIG_NOTE });
}

/**
 * The chat for a new page, as JSON lines in order: `ready`, then the end of
 * the chat, then the latest state. When older messages are left out, a
 * notice says so.
 *
 * The end is what fits the limits, walking back from the newest message
 * (which always goes). It then starts at the first prompt in it, so the
 * first turn shown is whole, but only when that prompt is in the older half
 * of what fits: otherwise most of the budget would be thrown away (a long
 * last turn), and the page starts in the middle of a reply instead.
 * `onBad` is called for each message that cannot be serialized (it is skipped).
 */
export function remoteSnapshot(
  msgs: readonly unknown[],
  limits: SnapshotLimits = { chars: SNAPSHOT_CHARS, messages: SNAPSHOT_MESSAGES },
  onBad?: () => void
): string[] {
  const head: string[] = [];
  const tail: string[] = [];
  const body: Array<{ msg: unknown; json: string }> = [];
  for (const msg of msgs) {
    const json = remoteJson(msg);
    if (json === undefined) {
      onBad?.();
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
    let skipped = 0;
    for (let i = cut; i < body.length && skipped <= chars / 2; i++) {
      if (isTurnStart(body[i].msg)) {
        cut = i;
        break;
      }
      skipped += body[i].json.length;
    }
  }
  const kept = body.filter((e, i) => i >= cut || isOpenCard(e.msg)).map((e) => e.json);
  const note = cut > 0 ? [JSON.stringify({ type: "notice", text: EARLIER_NOTE })] : [];
  return [...head, ...note, ...kept, ...tail];
}

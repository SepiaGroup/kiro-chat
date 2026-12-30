// The hold logic of the gate between the engine and Roslyn: LSP framing and
// when to hold the engine's messages. Pure; roslynGateMain.ts does the I/O.
//
// Why: Roslyn answers a lookup sent before its projects have loaded from a
// stand-in project made of the one open file, so the first find_references in
// a chat found 7 of 46 places in a real solution (probed). Lookups sent after
// it says `workspace/projectInitializationComplete` were complete every time.
// So after `initialized` the gate holds what the engine sends until that
// notification or a cap, then passes it on in order. Replies from the engine
// to Roslyn's own requests always go through: Roslyn waits for them before it
// loads anything (probed: holding them stalled the load until the cap).
// It also sorts references replies by file and position (ReferenceSorter).

/** One LSP message as it came off the wire, and its JSON when it parsed. */
export interface LspFrame {
  raw: Buffer;
  msg: LspMessage | undefined;
  /** A piece of a frame too big to read (over `MAX_PARSE_BYTES`): passed on as it arrives, never buffered whole. */
  partial?: boolean;
}

export interface LspMessage {
  id?: number | string | null;
  method?: string;
  [key: string]: unknown;
}

/** A frame bigger than this is passed on piece by piece without being read as JSON (no message the gate acts on is). */
export const MAX_PARSE_BYTES = 8 * 1024 * 1024;
/** Bytes without a header end beyond this are not LSP: passed on, so a stream without one can't fill memory. */
export const MAX_HEADER_BYTES = 64 * 1024;

/**
 * Splits a byte stream into `Content-Length` framed messages. Bytes that are not a frame are passed on as they
 * are. Memory stays bounded: a frame over `MAX_PARSE_BYTES` (also a bogus 2 GB `Content-Length`) is streamed
 * through, and a header that never ends is passed on after `MAX_HEADER_BYTES`.
 */
export class LspFramer {
  private buf: Buffer = Buffer.alloc(0);
  /** Bytes of an oversized frame still to pass on as they come. */
  private passRemaining = 0;

  push(chunk: Buffer): LspFrame[] {
    const out: LspFrame[] = [];
    if (this.passRemaining > 0) {
      const n = Math.min(this.passRemaining, chunk.length);
      out.push({ raw: chunk.subarray(0, n), msg: undefined, partial: true });
      this.passRemaining -= n;
      chunk = chunk.subarray(n);
      if (chunk.length === 0) {
        return out;
      }
    }
    this.buf = this.buf.length === 0 ? chunk : Buffer.concat([this.buf, chunk]);
    for (;;) {
      const headerEnd = this.buf.indexOf("\r\n\r\n");
      if (headerEnd < 0) {
        if (this.buf.length > MAX_HEADER_BYTES) {
          out.push({ raw: this.buf, msg: undefined });
          this.buf = Buffer.alloc(0);
        }
        return out;
      }
      const header = this.buf.subarray(0, headerEnd).toString("latin1");
      const m = /(?:^|\r\n)Content-Length: *(\d+)/i.exec(header);
      if (!m) {
        // Not LSP: hand it on unchanged rather than lose it.
        out.push({ raw: this.buf.subarray(0, headerEnd + 4), msg: undefined });
        this.buf = this.buf.subarray(headerEnd + 4);
        continue;
      }
      const length = Number(m[1]);
      const end = headerEnd + 4 + length;
      if (length > MAX_PARSE_BYTES) {
        const have = Math.min(this.buf.length, end);
        out.push({ raw: this.buf.subarray(0, have), msg: undefined, partial: true });
        this.passRemaining = end - have;
        this.buf = this.buf.subarray(have);
        if (this.passRemaining > 0) {
          return out;
        }
        continue;
      }
      if (this.buf.length < end) {
        return out;
      }
      const raw = this.buf.subarray(0, end);
      let msg: LspMessage | undefined;
      try {
        const parsed: unknown = JSON.parse(raw.subarray(headerEnd + 4).toString("utf8"));
        msg = typeof parsed === "object" && parsed !== null && !Array.isArray(parsed) ? (parsed as LspMessage) : undefined;
      } catch {
        msg = undefined;
      }
      out.push({ raw, msg });
      this.buf = this.buf.subarray(end);
    }
  }
}

/** Encodes a message as one LSP frame. */
export function encodeFrame(msg: LspMessage): Buffer {
  const body = Buffer.from(JSON.stringify(msg), "utf8");
  return Buffer.concat([Buffer.from(`Content-Length: ${body.length}\r\n\r\n`, "latin1"), body]);
}

interface Location {
  uri: string;
  range: { start: { line: number; character: number }; end: { line: number; character: number } };
}

function isPosition(v: unknown): v is { line: number; character: number } {
  const p = v as { line?: unknown; character?: unknown } | null;
  return typeof p === "object" && p !== null && typeof p.line === "number" && typeof p.character === "number";
}

function isLocation(v: unknown): v is Location {
  const l = v as { uri?: unknown; range?: { start?: unknown; end?: unknown } } | null;
  return (
    typeof l === "object" && l !== null && typeof l.uri === "string" &&
    typeof l.range === "object" && l.range !== null && isPosition(l.range.start) && isPosition(l.range.end)
  );
}

function compareLocations(a: Location, b: Location): number {
  if (a.uri !== b.uri) {
    return a.uri < b.uri ? -1 : 1;
  }
  return (
    a.range.start.line - b.range.start.line ||
    a.range.start.character - b.range.start.character ||
    a.range.end.line - b.range.end.line ||
    a.range.end.character - b.range.end.character
  );
}

/** Pending references requests remembered at most; ids whose reply never parsed would otherwise stay. */
const MAX_PENDING = 1000;

/**
 * Sorts Roslyn's replies to `textDocument/references` by file, then position. Roslyn returns references in the
 * order its parallel search finds them, the LSP spec sets no order, and the engine passes the list on as it is.
 * The agent then miscounted references per file in a 46-entry list (seen twice). A reply carries only the
 * request id, so the ids of the engine's references requests are remembered until the reply or a cancel.
 */
export class ReferenceSorter {
  private pending = new Set<string>();

  private static key(id: unknown): string | undefined {
    return typeof id === "number" || typeof id === "string" ? `${typeof id}:${id}` : undefined;
  }

  /** A message from the engine to Roslyn. */
  fromEngine(frame: LspFrame): void {
    const msg = frame.msg;
    if (msg?.method === "textDocument/references") {
      const key = ReferenceSorter.key(msg.id);
      if (key) {
        if (this.pending.size >= MAX_PENDING) {
          // Sets iterate in insertion order: drop the oldest.
          this.pending.delete(this.pending.values().next().value as string);
        }
        this.pending.add(key);
      }
    } else if (msg?.method === "$/cancelRequest") {
      const key = ReferenceSorter.key((msg.params as { id?: unknown } | undefined)?.id);
      if (key) {
        this.pending.delete(key);
      }
    }
  }

  /** A message from Roslyn to the engine. Returns the bytes to pass on: the frame as it was, or re-encoded sorted. */
  fromServer(frame: LspFrame): Buffer {
    const msg = frame.msg;
    if (!msg || msg.method !== undefined) {
      return frame.raw;
    }
    const key = ReferenceSorter.key(msg.id);
    if (!key || !this.pending.delete(key)) {
      return frame.raw;
    }
    const result = msg.result;
    if (!Array.isArray(result) || result.length < 2 || !result.every(isLocation)) {
      return frame.raw;
    }
    const sorted = [...result].sort(compareLocations);
    if (sorted.every((l, i) => l === result[i])) {
      return frame.raw;
    }
    return encodeFrame({ ...msg, result: sorted });
  }

  /** How many references replies are awaited (for tests). */
  get pendingCount(): number {
    return this.pending.size;
  }
}

/** How long the gate holds at most. Below the engine's request timeout (`request_timeout_secs` in lsp.json). */
export const HOLD_CAP_MS = 45_000;

export type GateState = "open" | "holding" | "released";

/**
 * Decides, per message, what goes on now. `hold` false (no project under the folder, so Roslyn never says it
 * is done) makes it a plain relay.
 */
export class GateLogic {
  private stateNow: GateState = "open";
  private held: Buffer[] = [];

  constructor(private readonly hold: boolean) {}

  get state(): GateState {
    return this.stateNow;
  }

  /**
   * A message from the engine. Returns the frames to send to Roslyn now (none while holding), and whether the
   * hold just started (the caller starts the cap timer then).
   */
  fromEngine(frame: LspFrame): { send: Buffer[]; holdStarted: boolean } {
    const method = frame.msg?.method;
    if (this.stateNow === "holding") {
      if (method === "shutdown" || method === "exit") {
        // Keep the order: what was held goes first.
        return { send: [...this.release(), frame.raw], holdStarted: false };
      }
      if (frame.partial) {
        // Too big to hold (it would have to be buffered whole): end the hold here so the order is kept. A
        // first lookup after it may be answered before the projects loaded; a file over 8 MB is rare.
        return { send: [...this.release(), frame.raw], holdStarted: false };
      }
      if (typeof method === "string" || frame.msg === undefined) {
        // Requests and notifications, and anything unreadable: held, so nothing overtakes what came earlier.
        this.held.push(frame.raw);
        return { send: [], holdStarted: false };
      }
      // A reply to Roslyn's own request: never held, Roslyn waits for it before loading.
      return { send: [frame.raw], holdStarted: false };
    }
    if (this.stateNow === "open" && method === "initialized") {
      this.stateNow = this.hold ? "holding" : "released";
      return { send: [frame.raw], holdStarted: this.hold };
    }
    return { send: [frame.raw], holdStarted: false };
  }

  /** A message from Roslyn. Returns the held frames to send to Roslyn now (when it says its projects loaded). */
  fromServer(frame: LspFrame): Buffer[] {
    return frame.msg?.method === "workspace/projectInitializationComplete" ? this.release() : [];
  }

  /** End the hold (the notification, the cap, shutdown, or an oversized frame) and hand back what was held, in order. */
  release(): Buffer[] {
    if (this.stateNow === "released") {
      return [];
    }
    this.stateNow = "released";
    const out = this.held;
    this.held = [];
    return out;
  }
}

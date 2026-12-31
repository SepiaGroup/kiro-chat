import { test } from "node:test";
import assert from "node:assert/strict";
import { GateLogic, LspFramer, MAX_HEADER_BYTES, MAX_PARSE_BYTES, ReferenceSorter, type LspFrame } from "./roslynGate";

function frame(msg: object): Buffer {
  const body = Buffer.from(JSON.stringify(msg), "utf8");
  return Buffer.concat([Buffer.from(`Content-Length: ${body.length}\r\n\r\n`, "latin1"), body]);
}
const one = (msg: object): LspFrame => new LspFramer().push(frame(msg))[0];

test("LspFramer splits joined frames and waits for a split one", () => {
  const f = new LspFramer();
  const a = frame({ jsonrpc: "2.0", id: 1, method: "initialize" });
  const b = frame({ jsonrpc: "2.0", method: "initialized", params: { text: "héllo" } });
  const both = Buffer.concat([a, b]);
  const first = f.push(both.subarray(0, a.length + 5));
  assert.equal(first.length, 1);
  assert.equal(first[0].msg?.method, "initialize");
  assert.deepEqual(first[0].raw, a);
  const second = f.push(both.subarray(a.length + 5));
  assert.equal(second.length, 1);
  assert.equal(second[0].msg?.method, "initialized");
  assert.deepEqual(second[0].raw, b);
});

test("LspFramer passes on a frame it cannot parse, and bytes without a length", () => {
  const f = new LspFramer();
  const bad = Buffer.from("Content-Length: 3\r\n\r\n{x}", "latin1");
  const junk = Buffer.from("hello\r\n\r\n", "latin1");
  const out = f.push(Buffer.concat([bad, junk]));
  assert.equal(out.length, 2);
  assert.equal(out[0].msg, undefined);
  assert.deepEqual(out[0].raw, bad);
  assert.deepEqual(out[1].raw, junk);
});

test("GateLogic holds the engine's messages after initialized until projects load, in order", () => {
  const g = new GateLogic(true);
  assert.equal(g.fromEngine(one({ id: 0, method: "initialize" })).send.length, 1);
  const init = g.fromEngine(one({ method: "initialized" }));
  assert.equal(init.send.length, 1);
  assert.equal(init.holdStarted, true);
  const open = one({ method: "textDocument/didOpen" });
  const refs = one({ id: 1, method: "textDocument/references" });
  assert.deepEqual(g.fromEngine(open).send, []);
  assert.deepEqual(g.fromEngine(refs).send, []);
  // A reply to Roslyn's workspace/configuration goes through at once.
  const reply = one({ id: 7, result: [null] });
  assert.deepEqual(g.fromEngine(reply).send, [reply.raw]);
  assert.deepEqual(g.fromServer(one({ method: "window/logMessage" })), []);
  assert.deepEqual(g.fromServer(one({ method: "workspace/projectInitializationComplete" })), [open.raw, refs.raw]);
  assert.equal(g.state, "released");
  // Afterwards everything goes straight through.
  const later = one({ id: 2, method: "textDocument/definition" });
  assert.deepEqual(g.fromEngine(later).send, [later.raw]);
  assert.deepEqual(g.fromServer(one({ method: "workspace/projectInitializationComplete" })), []);
});

test("GateLogic without a project never holds", () => {
  const g = new GateLogic(false);
  const init = g.fromEngine(one({ method: "initialized" }));
  assert.equal(init.holdStarted, false);
  const refs = one({ id: 1, method: "textDocument/references" });
  assert.deepEqual(g.fromEngine(refs).send, [refs.raw]);
});

test("GateLogic release (the cap) flushes once; shutdown flushes first", () => {
  const g = new GateLogic(true);
  g.fromEngine(one({ method: "initialized" }));
  const refs = one({ id: 1, method: "textDocument/references" });
  g.fromEngine(refs);
  assert.deepEqual(g.release(), [refs.raw]);
  assert.deepEqual(g.release(), []);

  const h = new GateLogic(true);
  h.fromEngine(one({ method: "initialized" }));
  const held = one({ id: 1, method: "textDocument/references" });
  h.fromEngine(held);
  const shutdown = one({ id: 2, method: "shutdown" });
  assert.deepEqual(h.fromEngine(shutdown).send, [held.raw, shutdown.raw]);
});


const loc = (uri: string, line: number, character: number) => ({
  uri,
  range: { start: { line, character }, end: { line, character: character + 14 } },
});
const body = (buf: Buffer): { id?: unknown; result?: unknown; error?: unknown } =>
  new LspFramer().push(buf)[0].msg as { id?: unknown; result?: unknown };

test("ReferenceSorter sorts a references reply by file, line and column", () => {
  const s = new ReferenceSorter();
  s.fromEngine(one({ id: 5, method: "textDocument/references", params: {} }));
  assert.equal(s.pendingCount, 1);
  const reply = one({
    jsonrpc: "2.0",
    id: 5,
    result: [loc("file:///b.cs", 3, 0), loc("file:///a.cs", 9, 4), loc("file:///a.cs", 9, 1), loc("file:///a.cs", 2, 0)],
  });
  const out = s.fromServer(reply);
  assert.deepEqual(body(out).result, [
    loc("file:///a.cs", 2, 0),
    loc("file:///a.cs", 9, 1),
    loc("file:///a.cs", 9, 4),
    loc("file:///b.cs", 3, 0),
  ]);
  assert.equal(body(out).id, 5);
  assert.equal(s.pendingCount, 0);
  // The same id again is no longer a references reply.
  assert.equal(s.fromServer(reply), reply.raw);
});

test("ReferenceSorter leaves other replies, sorted lists and odd shapes as they are", () => {
  const s = new ReferenceSorter();
  // A reply to a request that was not a references request.
  s.fromEngine(one({ id: 1, method: "textDocument/definition" }));
  const def = one({ id: 1, result: [loc("file:///b.cs", 1, 0), loc("file:///a.cs", 1, 0)] });
  assert.equal(s.fromServer(def), def.raw);

  const cases: object[] = [
    { result: [loc("file:///a.cs", 1, 0), loc("file:///a.cs", 2, 0)] },
    { result: null },
    { error: { code: -32800, message: "cancelled" } },
    { result: [loc("file:///b.cs", 1, 0), { uri: "file:///a.cs" }] },
  ];
  cases.forEach((c, i) => {
    s.fromEngine(one({ id: `r${i}`, method: "textDocument/references" }));
    const reply = one({ id: `r${i}`, ...c });
    assert.equal(s.fromServer(reply), reply.raw);
  });
  // Roslyn's own request with an id the engine also used is not a reply.
  s.fromEngine(one({ id: 9, method: "textDocument/references" }));
  const own = one({ id: 9, method: "workspace/configuration", params: {} });
  assert.equal(s.fromServer(own), own.raw);
  assert.equal(s.pendingCount, 1);
});

test("ReferenceSorter forgets a cancelled request and keeps number and string ids apart", () => {
  const s = new ReferenceSorter();
  s.fromEngine(one({ id: 3, method: "textDocument/references" }));
  s.fromEngine(one({ method: "$/cancelRequest", params: { id: 3 } }));
  assert.equal(s.pendingCount, 0);
  s.fromEngine(one({ id: 4, method: "textDocument/references" }));
  const reply = one({ id: "4", result: [loc("file:///b.cs", 1, 0), loc("file:///a.cs", 1, 0)] });
  assert.equal(s.fromServer(reply), reply.raw);
  assert.equal(s.pendingCount, 1);
});


test("LspFramer streams a frame over the parse limit through in pieces, then frames again", () => {
  const f = new LspFramer();
  const body = Buffer.alloc(MAX_PARSE_BYTES + 10, 0x61);
  const big = Buffer.concat([Buffer.from(`Content-Length: ${body.length}\r\n\r\n`, "latin1"), body]);
  const next = frame({ id: 3, method: "textDocument/references" });
  const all = Buffer.concat([big, next]);
  const pieces = [...f.push(all.subarray(0, 1000)), ...f.push(all.subarray(1000, 5_000_000)), ...f.push(all.subarray(5_000_000))];
  const partial = pieces.filter((p) => p.partial);
  assert.equal(Buffer.concat(partial.map((p) => p.raw)).length, big.length);
  assert.ok(partial.every((p) => p.msg === undefined));
  const last = pieces[pieces.length - 1];
  assert.equal(last.partial, undefined);
  assert.equal(last.msg?.method, "textDocument/references");
});

test("LspFramer does not buffer a bogus length or a header that never ends", () => {
  const f = new LspFramer();
  const out = f.push(Buffer.from("Content-Length: 2000000000\r\n\r\n{", "latin1"));
  assert.equal(out.length, 1);
  assert.equal(out[0].partial, true);
  const g = new LspFramer();
  assert.deepEqual(g.push(Buffer.alloc(1000, 0x62)), []);
  const passed = g.push(Buffer.alloc(MAX_HEADER_BYTES, 0x62));
  assert.equal(passed.length, 1);
  assert.equal(passed[0].raw.length, MAX_HEADER_BYTES + 1000);
});

test("GateLogic holds unreadable frames in order, and an oversized frame ends the hold in order", () => {
  const g = new GateLogic(true);
  g.fromEngine(one({ method: "initialized" }));
  const open = one({ method: "textDocument/didOpen" });
  const junk = new LspFramer().push(Buffer.from("Content-Length: 3\r\n\r\n{x}", "latin1"))[0];
  assert.deepEqual(g.fromEngine(open).send, []);
  assert.deepEqual(g.fromEngine(junk).send, []);
  const piece: LspFrame = { raw: Buffer.from("piece"), msg: undefined, partial: true };
  assert.deepEqual(g.fromEngine(piece).send, [open.raw, junk.raw, piece.raw]);
  assert.equal(g.state, "released");
});

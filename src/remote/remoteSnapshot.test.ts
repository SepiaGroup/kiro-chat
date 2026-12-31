import { test } from "node:test";
import assert from "node:assert/strict";
import { DIFF_CHARS, EARLIER_NOTE, IMAGE_CHARS, lightenForRemote, MESSAGE_CHARS, OUTPUT_CHARS, PROMPT_CHARS, remoteJson, remoteSnapshot, START_CUT, TOO_BIG_NOTE } from "./remoteSnapshot";

const ev = (event: Record<string, unknown>) => ({ type: "event", event });
const user = (text: string) => ({ type: "userMessage", text });
const chunk = (text: string) => ev({ kind: "assistantChunk", text });
const parse = (lines: string[]) => lines.map((l) => JSON.parse(l));
const note = { type: "notice", text: EARLIER_NOTE };

test("a short chat goes whole, with no notice", () => {
  const msgs = [{ type: "ready" }, user("hi"), chunk("yo"), ev({ kind: "configOptions" })];
  assert.deepEqual(parse(remoteSnapshot(msgs)), msgs);
});

test("a long chat starts at the first whole turn that fits, after a notice", () => {
  const msgs = [{ type: "ready" }, user("one"), chunk("a".repeat(50)), user("two"), chunk("b".repeat(50)), user("three"), chunk("c"), ev({ kind: "contextUsage" })];
  const out = parse(remoteSnapshot(msgs, { chars: 250, messages: 100 }));
  assert.deepEqual(out, [{ type: "ready" }, note, user("two"), chunk("b".repeat(50)), user("three"), chunk("c"), ev({ kind: "contextUsage" })]);
});

test("the message limit cuts too", () => {
  const msgs = [user("one"), chunk("a"), chunk("b"), user("two"), chunk("c")];
  assert.deepEqual(parse(remoteSnapshot(msgs, { chars: 1e6, messages: 3 })), [note, user("two"), chunk("c")]);
});

test("a last turn bigger than the budget is cut inside; the newest message always goes", () => {
  const msgs = [user("one"), chunk("a".repeat(100)), chunk("b".repeat(100))];
  assert.deepEqual(parse(remoteSnapshot(msgs, { chars: 150, messages: 100 })), [note, chunk("b".repeat(100))]);
  assert.deepEqual(parse(remoteSnapshot(msgs, { chars: 10, messages: 100 })), [note, chunk("b".repeat(100))]);
});

test("a card still waiting for an answer is kept even when older than the cut", () => {
  const ask = ev({ kind: "approvalRequest", request: { toolCallId: "t" } });
  const msgs = [user("one"), ask, chunk("a".repeat(100)), user("two"), chunk("b")];
  assert.deepEqual(parse(remoteSnapshot(msgs, { chars: 100, messages: 100 })), [note, ask, user("two"), chunk("b")]);
});

test("long tool output keeps its end; huge diffs are left out; other messages are untouched", () => {
  const long = ev({ kind: "toolUpdate", toolCallId: "t", status: "completed", output: "x".repeat(OUTPUT_CHARS) + "END" });
  const cut = lightenForRemote(long) as { event: { output: string; status: string } };
  assert.ok(cut.event.output.startsWith(START_CUT));
  assert.ok(cut.event.output.endsWith("END"));
  assert.equal(cut.event.output.length, START_CUT.length + OUTPUT_CHARS);
  assert.equal(cut.event.status, "completed");
  assert.equal((long.event.output as string).length, OUTPUT_CHARS + 3, "the original is not changed");

  const diff = { path: "a", oldText: "o".repeat(DIFF_CHARS), newText: "n" };
  const big = lightenForRemote(ev({ kind: "toolCall", toolCallId: "t", title: "Edit", diff })) as { event: Record<string, unknown> };
  assert.equal(big.event.diff, undefined);
  assert.equal(big.event.title, "Edit");

  const small = ev({ kind: "toolUpdate", toolCallId: "t", status: "completed", output: "ok", diff: { path: "a", oldText: "o", newText: "n" } });
  assert.equal(lightenForRemote(small), small);
  const other = user("x".repeat(OUTPUT_CHARS * 2));
  assert.equal(lightenForRemote(other), other);
});

test("the start moves to a prompt only when that keeps at least half of what fits", () => {
  // The prompt is near the end of what fits: start mid-reply instead of dropping most of it.
  const msgs = [user("one"), chunk("a".repeat(100)), chunk("b".repeat(100)), user("two"), chunk("c")];
  assert.deepEqual(parse(remoteSnapshot(msgs, { chars: 260, messages: 100 })), [note, chunk("b".repeat(100)), user("two"), chunk("c")]);
});

test("a prompt with big images or very long text reaches a phone without them, and says so", () => {
  const img = { mimeType: "image/png", data: "A".repeat(IMAGE_CHARS) };
  const p = lightenForRemote({ type: "userMessage", text: "look", images: [img, img] }) as { text: string; images: unknown[] };
  assert.deepEqual(p.images, []);
  assert.equal(p.text, "look\n(2 images are only shown on the Mac.)");
  const small = { type: "userMessage", text: "look", images: [{ mimeType: "image/png", data: "AAAA" }] };
  assert.equal(lightenForRemote(small), small);
  const long = lightenForRemote({ type: "userMessage", text: "x".repeat(PROMPT_CHARS + 10) }) as { text: string };
  assert.ok(long.text.length < PROMPT_CHARS + 60);
  assert.match(long.text, /the rest is only shown on the Mac/);
});

test("remoteJson: a message too big after the cuts is replaced; waiting cards go whole; bad JSON is undefined", () => {
  const huge = "x".repeat(MESSAGE_CHARS);
  assert.deepEqual(JSON.parse(remoteJson(ev({ kind: "toolCall", toolCallId: "t", title: "Run", rawInput: huge })) as string), ev({ kind: "toolCall", toolCallId: "t", title: "Run" }));
  assert.deepEqual(JSON.parse(remoteJson({ type: "commandOutput", run: 1, segments: [{ text: huge }] }) as string), { type: "notice", text: TOO_BIG_NOTE });
  const ask = ev({ kind: "approvalRequest", request: { toolCallId: "t", question: huge } });
  assert.equal((remoteJson(ask) as string).length > MESSAGE_CHARS, true);
  const loop: Record<string, unknown> = {};
  loop.self = loop;
  assert.equal(remoteJson(loop), undefined);
  let bad = 0;
  assert.deepEqual(parse(remoteSnapshot([user("a"), loop], undefined, () => bad++)), [user("a")]);
  assert.equal(bad, 1);
  assert.ok(START_CUT.length > 0);
});

import { test } from "node:test";
import assert from "node:assert/strict";
import { DIFF_CHARS, EARLIER_NOTE, lightenForRemote, OUTPUT_CHARS, remoteSnapshot } from "./remoteSnapshot";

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
  assert.ok(cut.event.output.startsWith("…(start cut)\n"));
  assert.ok(cut.event.output.endsWith("END"));
  assert.equal(cut.event.output.length, "…(start cut)\n".length + OUTPUT_CHARS);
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

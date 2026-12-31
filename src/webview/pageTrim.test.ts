import { test } from "node:test";
import assert from "node:assert/strict";
import { atEndAfterScroll, ElementLike, PageBudget, removeOldestTurn, trimTurns, UpdateSizes } from "./pageTrim";

test("the budget trims the oldest group once over the limit, never the current prompt", () => {
  const b = new PageBudget(100, 200);
  b.add(10, false); // before any prompt
  b.add(50, true);
  assert.equal(b.shouldTrim(true), false);
  b.add(60, true);
  assert.equal(b.total, 120);
  assert.equal(b.shouldTrim(true), true);
  assert.equal(b.dropOldest(), true, "the group before the first prompt");
  assert.equal(b.total, 110);
  assert.equal(b.shouldTrim(true), true);
  assert.equal(b.dropOldest(), false);
  assert.equal(b.total, 60);
  assert.equal(b.shouldTrim(true), false);
  b.add(500, false); // one long reply: still the current prompt
  assert.equal(b.shouldTrim(true), false);
});

test("scrolled up, trimming waits for the hard limit", () => {
  const b = new PageBudget(100, 200);
  b.add(90, true);
  b.add(90, true);
  assert.equal(b.shouldTrim(false), false);
  assert.equal(b.shouldTrim(true), true);
  b.add(30, false);
  assert.equal(b.shouldTrim(false), true);
  b.reset();
  assert.equal(b.total, 0);
  assert.equal(b.shouldTrim(true), false);
});

class FakeEl implements ElementLike {
  constructor(
    readonly name: string,
    private readonly list: FakeEl[]
  ) {}
  classList = { contains: (c: string) => this.name.split(" ").includes(c) };
  remove(): void {
    this.list.splice(this.list.indexOf(this), 1);
  }
}

function page(...names: string[]): FakeEl[] {
  const list: FakeEl[] = [];
  list.push(...names.map((n) => new FakeEl(n, list)));
  return list;
}
const names = (list: FakeEl[]) => list.map((e) => e.name);

test("removeOldestTurn takes off the first prompt and its reply", () => {
  const p = page("msg user", "msg assistant", "tool", "msg user", "msg assistant");
  removeOldestTurn(p);
  assert.deepEqual(names(p), ["msg user", "msg assistant"]);
});

test("the group before the first prompt goes on its own, and may be nothing", () => {
  const p = page("msg system", "msg user", "msg assistant");
  removeOldestTurn(p, true);
  assert.deepEqual(names(p), ["msg user", "msg assistant"]);
  removeOldestTurn(p, true);
  assert.deepEqual(names(p), ["msg user", "msg assistant"], "nothing before the first prompt: nothing removed");
});

test("waiting cards, the spinner and the note stay", () => {
  const p = page("msg system earlier-note", "msg user", "approval", "cmd-confirm", "msg assistant", "msg user", "msg working");
  removeOldestTurn(p);
  assert.deepEqual(names(p), ["msg system earlier-note", "approval", "cmd-confirm", "msg user", "msg working"]);
});

test("budget and page stay in step from a real start: ready and settings draw nothing", () => {
  // What the stream sends, and what each message draws on the page (nothing for state messages).
  const b = new PageBudget(100, 1000);
  const p: FakeEl[] = [];
  const show = (size: number, prompt: boolean, el?: string) => {
    if (el) {
      p.push(new FakeEl(el, p));
    }
    b.add(size, prompt);
    trimTurns(b, p, true);
  };
  show(5, false); // ready
  show(5, false); // configOptions
  show(10, true, "msg user"); // prompt one
  show(40, false, "msg assistant one");
  show(10, true, "msg user"); // prompt two
  show(40, false, "msg assistant two");
  assert.deepEqual(names(p), ["msg user", "msg assistant one", "msg user", "msg assistant two"], "110: dropping the empty group is enough");
  assert.equal(b.total, 100);
  show(10, true, "msg user"); // prompt three
  assert.deepEqual(names(p), ["msg user", "msg assistant two", "msg user"], "prompt one leaves the page with its budget entry");
  assert.equal(b.total, 60);
});

test("a tool card's repeated updates count only what they add", () => {
  const s = new UpdateSizes();
  const up = (id: string) => ({ type: "event", event: { kind: "toolUpdate", toolCallId: id } });
  assert.equal(s.growth(up("a"), 100), 100);
  assert.equal(s.growth(up("a"), 150), 50);
  assert.equal(s.growth(up("a"), 120), 0, "a shorter update adds nothing");
  assert.equal(s.growth(up("b"), 30), 30);
  assert.equal(s.growth({ type: "event", event: { kind: "assistantChunk" } }, 70), 70);
  s.clear();
  assert.equal(s.growth(up("a"), 100), 100);
});

test("at the end after a scroll: only a move up leaves it", () => {
  assert.equal(atEndAfterScroll(false, true, 500, 100), true, "reached the end");
  assert.equal(atEndAfterScroll(true, false, 400, 500), false, "the user scrolled up");
  assert.equal(atEndAfterScroll(true, false, 600, 500), true, "our scroll to the end, then more content came before the event");
  assert.equal(atEndAfterScroll(false, false, 600, 500), false, "the user scrolled down but not to the end");
});

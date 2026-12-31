import { test } from "node:test";
import assert from "node:assert/strict";
import { ElementLike, PageBudget, removeOldestTurn } from "./pageTrim";

test("the budget trims the oldest prompt once over the limit, never the current one", () => {
  const b = new PageBudget(100, 200);
  b.add(10, false); // before any prompt
  b.add(50, true);
  assert.equal(b.shouldTrim(true), false);
  b.add(60, true);
  assert.equal(b.total, 120);
  assert.equal(b.shouldTrim(true), true);
  b.dropOldest();
  assert.equal(b.total, 110);
  assert.equal(b.shouldTrim(true), true);
  b.dropOldest();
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

test("what came before the first prompt goes first, on its own", () => {
  const p = page("msg system", "msg user", "msg assistant");
  removeOldestTurn(p);
  assert.deepEqual(names(p), ["msg user", "msg assistant"]);
});

test("waiting cards, the spinner and the note stay", () => {
  const p = page("msg system earlier-note", "msg user", "approval", "cmd-confirm", "msg assistant", "msg user", "msg working");
  removeOldestTurn(p);
  assert.deepEqual(names(p), ["msg system earlier-note", "approval", "cmd-confirm", "msg user", "msg working"]);
});

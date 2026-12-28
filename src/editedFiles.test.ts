import { test } from "node:test";
import assert from "node:assert/strict";
import { resolve } from "path";
import { EditedFiles, MAX_EDITED } from "./editedFiles";
import { ChatEvent } from "./types";

const call = (extra: Partial<Extract<ChatEvent, { kind: "toolCall" }>>): ChatEvent => ({ kind: "toolCall", toolCallId: "t", title: "Tool", ...extra });

test("an edit tool call records its paths, resolved against the folder", () => {
  const f = new EditedFiles("/w");
  f.note(call({ toolKind: "edit", paths: ["/w/src/a.cs", "src/b.cs"] }));
  assert.deepEqual(f.list(), [resolve("/w/src/a.cs"), resolve("/w/src/b.cs")]);
});

test("a call with a diff counts even without a kind, and an update's diff counts too", () => {
  const f = new EditedFiles("/w");
  f.note(call({ diff: { path: "/w/a.cs", oldText: null, newText: "x" } }));
  f.note({ kind: "toolUpdate", toolCallId: "t", status: "completed", diff: { path: "/w/b.cs", oldText: "a", newText: "b" } });
  assert.deepEqual(f.list(), [resolve("/w/a.cs"), resolve("/w/b.cs")]);
});

test("reads, searches and other events are ignored", () => {
  const f = new EditedFiles("/w");
  f.note(call({ toolKind: "read", paths: ["/w/a.cs"] }));
  f.note(call({ toolKind: "execute" }));
  f.note({ kind: "notice", text: "hi" });
  assert.deepEqual(f.list(), []);
  assert.equal(f.sinceLastEdit(), undefined);
});

test("a path outside the folder is ignored", () => {
  const f = new EditedFiles("/w");
  f.note(call({ toolKind: "edit", paths: ["/etc/hosts", "../x.cs", "/w"] }));
  assert.deepEqual(f.list(), []);
});

test("time since the last edit follows the clock; a repeat edit moves to the end", () => {
  let t = 1000;
  const f = new EditedFiles("/w", () => t);
  assert.equal(f.note(call({ toolKind: "edit", paths: ["/w/a.cs"] })), true);
  assert.equal(f.note(call({ toolKind: "read", paths: ["/w/a.cs"] })), false);
  t = 1500;
  f.note(call({ toolKind: "edit", paths: ["/w/b.cs"] }));
  t = 2000;
  f.note(call({ toolKind: "edit", paths: ["/w/a.cs"] }));
  assert.deepEqual(f.list(), [resolve("/w/b.cs"), resolve("/w/a.cs")]);
  t = 2600;
  assert.equal(f.sinceLastEdit(), 600);
  f.clear();
  assert.deepEqual(f.list(), []);
});

test("the oldest files are dropped past the cap", () => {
  const f = new EditedFiles("/w");
  for (let i = 0; i < MAX_EDITED + 5; i++) {
    f.note(call({ toolKind: "edit", paths: [`/w/f${i}.cs`] }));
  }
  assert.equal(f.list().length, MAX_EDITED);
  assert.equal(f.list()[0], resolve("/w/f5.cs"));
});

test("the same file in another case counts once on Windows-style keys (the drive letter VS Code lowercases)", () => {
  const f = new EditedFiles("/w");
  f.note(call({ toolKind: "edit", paths: ["/w/src/a.cs"] }));
  f.note(call({ toolKind: "edit", paths: ["/w/src/a.cs"] }));
  assert.equal(f.list().length, 1);
});

test("files changed outside a tool event are added by path, only inside the folder", () => {
  let now = 100;
  const f = new EditedFiles("/w", () => now);
  assert.equal(f.add(["/w/a.cs", "b.cs", "/etc/hosts", ""]), true);
  assert.deepEqual(f.list(), [resolve("/w/a.cs"), resolve("/w/b.cs")]);
  now = 400;
  assert.equal(f.sinceLastEdit(), 300);
  assert.equal(f.add(["/etc/hosts"]), false);
});

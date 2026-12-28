import { test } from "node:test";
import assert from "node:assert/strict";
import { join, resolve } from "path";
import { pathToFileURL } from "url";
import {
  checkRenamePlan,
  findSymbol,
  MAX_RENAME_EDITS,
  MAX_RENAME_FILES,
  NEARBY_LINES,
  parseRenameRequest,
  renameApproval,
  renameQuestion,
  renameRefusal,
  renameResult,
} from "./renameTool";

const CWD = resolve("/w");
const good = { path: "src/Greeter.cs", line: 2, character: 25, oldName: "Greet", newName: "SayHello" };

test("a good request becomes an absolute file, a relative path, and the numbers and names", () => {
  const r = parseRenameRequest({ ...good, _meta: { _isValid: true } }, CWD);
  assert.ok(r.ok);
  assert.deepEqual(r.request, {
    file: join(CWD, "src", "Greeter.cs"),
    relPath: join("src", "Greeter.cs"),
    line: 2,
    character: 25,
    oldName: "Greet",
    newName: "SayHello",
  });
});

test("an absolute path inside the folder works; one outside, or build output, is refused with a reason for the model", () => {
  assert.ok(parseRenameRequest({ ...good, path: join(CWD, "a.cs") }, CWD).ok);
  for (const path of ["../x.cs", "/etc/passwd", "obj/Debug/x.cs", "Form1.Designer.cs"]) {
    const r = parseRenameRequest({ ...good, path }, CWD);
    assert.equal(r.ok, false, path);
  }
});

test("bad values are refused: paths, numbers, names", () => {
  const cases: unknown[] = [
    null,
    "x",
    {},
    { ...good, path: "" },
    { ...good, path: "  " },
    { ...good, path: "a\nb.cs" },
    { ...good, path: "x".repeat(2000) },
    { ...good, path: 5 },
    { ...good, line: -1 },
    { ...good, line: 1.5 },
    { ...good, line: "2" },
    { ...good, character: 1e9 },
    { ...good, character: Number.NaN },
    { ...good, oldName: "" },
    { ...good, oldName: "two words" },
    { ...good, newName: "bad\u001b[31m" },
    { ...good, newName: "x".repeat(300) },
    { ...good, newName: 7 },
  ];
  for (const c of cases) {
    assert.equal(parseRenameRequest(c, CWD).ok, false, JSON.stringify(c));
  }
});

test("renaming to the same name is refused", () => {
  const r = parseRenameRequest({ ...good, newName: "Greet" }, CWD);
  assert.equal(r.ok, false);
  assert.match((r as { message: string }).message, /same as the old one/);
});

const lines = ["using System;", "", "public static class Greeter", "{", "    public static string Greet(string name) => $\"Hello {name}\";", "    // Greeting and Greet2 are other names", "}"];
const lineAt = (n: number): string | undefined => lines[n];

test("the exact position is found as it is", () => {
  assert.deepEqual(findSymbol(lineAt, 4, 25, "Greet"), { line: 4, character: 25 });
});

test("a character that is a bit off finds the nearest whole word on that line", () => {
  assert.deepEqual(findSymbol(lineAt, 4, 20, "Greet"), { line: 4, character: 25 });
  assert.deepEqual(findSymbol(lineAt, 4, 90, "Greet"), { line: 4, character: 25 });
});

test("a line that is off finds the symbol on a nearby line, nearer lines first", () => {
  assert.deepEqual(findSymbol(lineAt, 3, 4, "Greet"), { line: 4, character: 25 });
  assert.deepEqual(findSymbol(lineAt, 6, 0, "Greet"), { line: 4, character: 25 });
  assert.deepEqual(findSymbol(lineAt, 4 - NEARBY_LINES, 0, "Greet"), { line: 4, character: 25 }, "exactly the limit away still counts");
  assert.equal(findSymbol(lineAt, 4 + NEARBY_LINES + 1, 0, "Greet"), undefined, "more than " + NEARBY_LINES + " lines away is too far");
});

test("only whole words match: Greeting, Greet2 and Greeter are not Greet", () => {
  const text = ["class Greeter { void Greeting() {} int Greet2; }"];
  assert.equal(findSymbol((n) => text[n], 0, 0, "Greet"), undefined);
  assert.deepEqual(findSymbol((n) => text[n], 0, 0, "Greeter"), { line: 0, character: 6 });
  assert.equal(findSymbol(lineAt, 4, 25, "Missing"), undefined);
});

test("a line number past the end, or before the start, is not an error", () => {
  assert.equal(findSymbol(lineAt, 400, 0, "Greet"), undefined);
  assert.deepEqual(findSymbol(lineAt, -2, 0, "using"), { line: 0, character: 0 });
});

test("a plan inside the limits and the folder passes", () => {
  assert.equal(checkRenamePlan([{ file: join(CWD, "a.cs"), edits: 2 }], CWD), undefined);
});

test("a plan with nothing, too many files, too many edits, a file outside or generated is refused, naming the file", () => {
  assert.match(checkRenamePlan([], CWD) ?? "", /found nothing/);
  const many = Array.from({ length: MAX_RENAME_FILES + 1 }, (_, i) => ({ file: join(CWD, `f${i}.cs`), edits: 1 }));
  assert.match(checkRenamePlan(many, CWD) ?? "", /more than the limit/);
  assert.match(checkRenamePlan([{ file: join(CWD, "a.cs"), edits: MAX_RENAME_EDITS + 1 }], CWD) ?? "", /more than the limit/);
  assert.match(checkRenamePlan([{ file: join(CWD, "a.cs"), edits: 1 }, { file: resolve("/elsewhere/b.cs"), edits: 1 }], CWD) ?? "", /outside the workspace folder/);
  assert.match(checkRenamePlan([{ file: join(CWD, "obj", "x.cs"), edits: 1 }], CWD) ?? "", /generated/);
});

test("the card says what changes and lists the files, cutting a long list", () => {
  const req = { file: join(CWD, "a.cs"), relPath: "a.cs", line: 0, character: 0, oldName: "Greet", newName: "SayHello" };
  const q = renameQuestion(req, [{ file: join(CWD, "src", "Greeter.cs"), edits: 1 }, { file: join(CWD, "Program.cs"), edits: 3 }], CWD);
  assert.equal(q, `Rename Greet to SayHello\n2 files, 4 edits:\n  ${join("src", "Greeter.cs")} (1)\n  Program.cs (3)`);
  const many = Array.from({ length: 14 }, (_, i) => ({ file: join(CWD, `f${i}.cs`), edits: 1 }));
  const q2 = renameQuestion(req, many, CWD);
  assert.match(q2, /14 files, 14 edits/);
  assert.match(q2, /… and 4 more files$/);
  assert.equal(q2.split("\n").length, 2 + 10 + 1);
});

test("the approval card has Allow and Deny only, no rules, and carries the id it is answered by", () => {
  const a = renameApproval("kiro-chat-rename-1", "Rename A to B");
  assert.equal(a.toolCallId, "kiro-chat-rename-1");
  assert.deepEqual(a.options.map((o) => [o.optionId, o.kind]), [["allow", "allow_once"], ["deny", "reject_once"]]);
  assert.equal(a.capability, undefined);
  assert.equal(a.allowRules, undefined);
});

test("a refusal is an error result with the reason; an applied rename lists each file with its file:// URIs", () => {
  assert.deepEqual(renameRefusal("no"), { success: false, filesChanged: 0, editsApplied: 0, message: "no" });
  const req = { file: join(CWD, "a.cs"), relPath: "a.cs", line: 0, character: 0, oldName: "Greet", newName: "SayHello" };
  const copy = join(resolve("/tmp"), "kc", "0-Greeter.cs");
  const r = renameResult(req, [{ file: join(CWD, "src", "Greeter.cs"), edits: 1, copy }, { file: join(CWD, "Program.cs"), edits: 2, copy: copy + "2" }], CWD, "Heads up.");
  assert.equal(r.success, true);
  assert.equal(r.filesChanged, 2);
  assert.equal(r.editsApplied, 3);
  assert.match(r.message, /Renamed Greet to SayHello in 2 files \(3 edits\), saved\. Heads up\./);
  assert.deepEqual(r.fileChanges[0], {
    file: join("src", "Greeter.cs"),
    local: pathToFileURL(join(CWD, "src", "Greeter.cs")).href,
    original: pathToFileURL(copy).href,
  });
  assert.match(r.fileChanges[0].local, /^file:\/\//);
});

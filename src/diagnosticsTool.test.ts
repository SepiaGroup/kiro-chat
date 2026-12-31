import { test } from "node:test";
import assert from "node:assert/strict";
import { resolve } from "path";
import { RawDiagnostic } from "./diagnosticsContext";
import { buildToolResponse, MAX_TOOL_ITEMS_PER_FILE, MAX_TOOL_ITEMS_TOTAL, MAX_TOOL_PATHS, requestedPaths, ToolOptions } from "./diagnosticsTool";

const OPTS: ToolOptions = { includeSource: true, sources: [] };
const d = (file: string, line: number, message: string, extra: Partial<RawDiagnostic> = {}): RawDiagnostic => ({
  file,
  line,
  character: 4,
  severity: "error",
  message,
  ...extra,
});
// Paths are compared resolved: on Windows "/w/a.cs" becomes "C:\\w\\a.cs", as it does inside buildToolResponse.
const lookupIn = (all: RawDiagnostic[]) => (file: string): RawDiagnostic[] => all.filter((x) => resolve(x.file) === resolve(file));

test("only a list of strings is read from what the model sent", () => {
  assert.deepEqual(requestedPaths({ paths: ["a.cs", 3, null, "b.cs"] }), ["a.cs", "b.cs"]);
  assert.deepEqual(requestedPaths({ paths: "a.cs" }), []);
  assert.deepEqual(requestedPaths(null), []);
  assert.deepEqual(requestedPaths(undefined), []);
});

test("a relative path is answered under the key the agent used, with a 0-based range and the code first", () => {
  const all = [d("/w/src/A.cs", 5, "The name 'x' does not exist", { code: "CS0103", endLine: 5, endCharacter: 9 })];
  const r = buildToolResponse(["src/A.cs"], "/w", OPTS, lookupIn(all), () => "    return x;");
  assert.deepEqual(r.diagnostics["src/A.cs"], [
    {
      severity: "error",
      message: "CS0103: The name 'x' does not exist",
      range: { start: { line: 5, character: 4 }, end: { line: 5, character: 9 } },
      sourceLine: "return x;",
    },
  ]);
  assert.deepEqual(r.errors, {});
  assert.match(r.message, /1 error, 0 warnings in 1 file\./);
  assert.match(r.message, /not a build/);
  assert.match(r.message, /0-based/);
});

test("a file without problems has an empty list; an absolute path inside the folder works", () => {
  const r = buildToolResponse(["/w/ok.cs"], "/w", OPTS, () => []);
  assert.deepEqual(r.diagnostics, { "/w/ok.cs": [] });
});

test("errors come before warnings; info and hints are left out; end defaults to the start", () => {
  const all = [
    d("/w/a.cs", 1, "w", { severity: "warning" }),
    d("/w/a.cs", 9, "e"),
    d("/w/a.cs", 2, "i", { severity: "info" }),
    d("/w/a.cs", 3, "h", { severity: "hint" }),
  ];
  const r = buildToolResponse(["a.cs"], "/w", OPTS, lookupIn(all));
  assert.deepEqual(r.diagnostics["a.cs"].map((x) => x.severity), ["error", "warning"]);
  assert.deepEqual(r.diagnostics["a.cs"][0].range.end, { line: 9, character: 4 });
  assert.match(r.message, /1 error, 1 warning in 1 file/);
});

test("source lines only with the setting, and only when there is one", () => {
  const all = [d("/w/a.cs", 0, "e")];
  const off = buildToolResponse(["a.cs"], "/w", { ...OPTS, includeSource: false }, lookupIn(all), () => "code");
  assert.equal("sourceLine" in off.diagnostics["a.cs"][0], false);
  const none = buildToolResponse(["a.cs"], "/w", OPTS, lookupIn(all), () => undefined);
  assert.equal("sourceLine" in none.diagnostics["a.cs"][0], false);
});

test("the source filter applies", () => {
  const all = [d("/w/a.cs", 0, "roslyn", { source: "csharp" }), d("/w/a.cs", 1, "lint", { source: "eslint" })];
  const r = buildToolResponse(["a.cs"], "/w", { ...OPTS, sources: ["CSharp"] }, lookupIn(all));
  assert.deepEqual(r.diagnostics["a.cs"].map((x) => x.message), ["roslyn"]);
});

test("paths outside the folder, empty ones and ones with control characters are refused, not looked up", () => {
  let looked = 0;
  const r = buildToolResponse(["/etc/passwd", "../x.cs", "", "  ", "a\nb.cs", "a\u001b[31m.cs", "/w"], "/w", OPTS, () => {
    looked++;
    return [];
  });
  assert.equal(looked, 0);
  assert.deepEqual(r.diagnostics, {});
  assert.equal(r.errors["/etc/passwd"], "Not inside the workspace folder, so it was not checked.");
  assert.equal(r.errors["../x.cs"], "Not inside the workspace folder, so it was not checked.");
  assert.equal(r.errors["/w"], "Not inside the workspace folder, so it was not checked.");
  assert.equal(r.errors["(empty path)"], "Not a usable path.");
  assert.equal(r.errors["a?b.cs"], "Not a usable path."); // the newline shown as ?
  assert.equal(r.errors["a?[31m.cs"], "Not a usable path."); // the escape character never reaches the model or a terminal
  assert.equal(Object.keys(r.errors).some((k) => k.includes("\u001b")), false);
  assert.match(r.message, /0 errors, 0 warnings in 0 files/);
});

test("a very long path is refused and shown cut", () => {
  const r = buildToolResponse(["x".repeat(5000)], "/w", OPTS, () => {
    throw new Error("must not look up");
  });
  const [key] = Object.keys(r.errors);
  assert.ok(key.length <= 80);
  assert.equal(r.errors[key], "Not a usable path.");
});

test("a path named like a prototype property is an ordinary key", () => {
  const r = buildToolResponse(["__proto__", "constructor", "toString"], "/w", OPTS, () => []);
  assert.deepEqual(Object.keys(r.diagnostics).sort(), ["__proto__", "constructor", "toString"]);
  assert.equal(JSON.parse(JSON.stringify(r)).diagnostics["constructor"].length, 0);
});

test("the same path twice is answered once", () => {
  const r = buildToolResponse(["a.cs", "a.cs"], "/w", OPTS, () => [d("/w/a.cs", 0, "e")]);
  assert.equal(r.diagnostics["a.cs"].length, 1);
  assert.match(r.message, /1 error, 0 warnings in 1 file/);
});

test("more files than the limit: the rest are named in errors and not looked up", () => {
  const paths = Array.from({ length: MAX_TOOL_PATHS + 3 }, (_, i) => `f${i}.cs`);
  let looked = 0;
  const r = buildToolResponse(paths, "/w", OPTS, () => {
    looked++;
    return [];
  });
  assert.equal(looked, MAX_TOOL_PATHS);
  assert.equal(Object.keys(r.diagnostics).length, MAX_TOOL_PATHS);
  assert.deepEqual(Object.keys(r.errors), paths.slice(MAX_TOOL_PATHS));
  assert.match(r.errors[paths[MAX_TOOL_PATHS]], /at most 20/);
});

test("a file with too many problems is cut and the message says how many were left out", () => {
  const all = Array.from({ length: MAX_TOOL_ITEMS_PER_FILE + 7 }, (_, i) => d("/w/a.cs", i, `problem ${i}`));
  const r = buildToolResponse(["a.cs"], "/w", OPTS, lookupIn(all));
  assert.equal(r.diagnostics["a.cs"].length, MAX_TOOL_ITEMS_PER_FILE);
  assert.match(r.message, /7 more not shown \(at most 30 per file and 50 in all\)/);
});

test("a long message is cut and kept on one line", () => {
  const r = buildToolResponse(["a.cs"], "/w", OPTS, () => [d("/w/a.cs", 0, "a\n" + "b".repeat(1000))]);
  const m = r.diagnostics["a.cs"][0].message;
  assert.ok(m.length <= 300);
  assert.ok(m.endsWith("…"));
  assert.equal(m.includes("\n"), false);
});

test("one answer holds at most 50 problems in all; a file left out is named in errors, not shown as clean", () => {
  const all = ["a", "b", "c"].flatMap((f) => Array.from({ length: MAX_TOOL_ITEMS_PER_FILE }, (_, i) => d(`/w/${f}.cs`, i, `problem ${i}`)));
  const r = buildToolResponse(["a.cs", "b.cs", "c.cs"], "/w", OPTS, lookupIn(all));
  assert.equal(r.diagnostics["a.cs"].length, 30);
  assert.equal(r.diagnostics["b.cs"].length, MAX_TOOL_ITEMS_TOTAL - 30);
  assert.equal("c.cs" in r.diagnostics, false, "an empty list would read as no problems");
  assert.match(r.errors["c.cs"], /Not listed.*at most 50 problems in all/);
  assert.match(r.message, /40 more not shown/);
  assert.match(r.message, /50 errors, 0 warnings in 2 files/);
});

test("two spellings of one file are answered once, under both keys, and use one of the 20 slots", () => {
  let looked = 0;
  const all = [d("/w/src/a.cs", 3, "e")];
  const r = buildToolResponse(["src/a.cs", "/w/src/a.cs", "./src/a.cs"], "/w", OPTS, (f) => {
    looked++;
    return lookupIn(all)(f);
  });
  assert.equal(looked, 1);
  assert.deepEqual(Object.keys(r.diagnostics).sort(), ["./src/a.cs", "/w/src/a.cs", "src/a.cs"]);
  assert.equal(r.diagnostics["/w/src/a.cs"].length, 1);
  assert.match(r.message, /1 error, 0 warnings in 1 file\./);
  const many = Array.from({ length: MAX_TOOL_PATHS }, (_, i) => `f${i}.cs`);
  const r2 = buildToolResponse([...many, "./f0.cs"], "/w", OPTS, () => []);
  assert.deepEqual(r2.errors, {}, "the repeat of f0 is not a 21st file");
  assert.equal(Object.keys(r2.diagnostics).length, MAX_TOOL_PATHS + 1);
});

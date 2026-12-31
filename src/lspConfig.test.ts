import { test } from "node:test";
import assert from "node:assert/strict";
import { buildLspJson, CSHARP_PRESET, csharpPreset, planLspWrite } from "./lspConfig";

test("on Windows the entry runs the .cmd launcher through cmd; elsewhere the bare name", () => {
  assert.equal(csharpPreset(false), CSHARP_PRESET);
  const win = JSON.parse(buildLspJson(csharpPreset(true))).languages.csharp;
  assert.equal(win.command, "cmd");
  assert.deepEqual(win.args, ["/d", "/c", "kiro-roslyn"]);
  assert.equal(win.request_timeout_secs, 120);
});

test("buildLspJson writes the settled C# entry in the engine's key names", () => {
  const parsed = JSON.parse(buildLspJson(CSHARP_PRESET));
  assert.deepEqual(parsed, {
    languages: {
      csharp: {
        name: "Roslyn (C# extension, through Kiro Chat)",
        command: "kiro-roslyn",
        args: [],
        file_extensions: [".cs"],
        request_timeout_secs: 120,
        project_patterns: ["*.sln", "*.slnx", "*.csproj"],
        exclude_patterns: ["**/bin/**", "**/obj/**"],
        multi_workspace: false,
      },
    },
  });
  assert.ok(buildLspJson(CSHARP_PRESET).endsWith("\n"));
});

test("no file: create it", () => {
  const plan = planLspWrite(undefined, CSHARP_PRESET);
  assert.equal(plan.kind, "create");
  assert.equal(plan.kind === "create" && plan.text, buildLspJson(CSHARP_PRESET));
});

test("a file that has csharp is left alone", () => {
  assert.equal(planLspWrite('{"languages":{"csharp":{"command":"x"}}}', CSHARP_PRESET).kind, "configured");
});

test("another key that handles .cs counts as set up", () => {
  const text = '{"languages":{"omni":{"command":"omnisharp","file_extensions":["cs"]}}}';
  assert.equal(planLspWrite(text, CSHARP_PRESET).kind, "configured");
  const dotted = '{"languages":{"omni":{"command":"omnisharp","file_extensions":[".cs"]}}}';
  assert.equal(planLspWrite(dotted, CSHARP_PRESET).kind, "configured");
});

test("a file with other languages gets C# added, the rest kept", () => {
  const existing = '{\n    "languages": {\n        "go": { "command": "gopls" }\n    },\n    "extra": 1\n}\n';
  const plan = planLspWrite(existing, CSHARP_PRESET);
  assert.equal(plan.kind, "update");
  if (plan.kind === "update") {
    const parsed = JSON.parse(plan.text);
    assert.deepEqual(Object.keys(parsed), ["languages", "extra"]);
    assert.deepEqual(Object.keys(parsed.languages), ["go", "csharp"]);
    assert.deepEqual(parsed.languages.go, { command: "gopls" });
    assert.equal(parsed.languages.csharp.command, "kiro-roslyn");
    assert.match(plan.text, /^\{\n {4}"languages"/);
    assert.ok(plan.text.endsWith("}\n"));
    // Run again on the result: nothing more to do.
    assert.equal(planLspWrite(plan.text, CSHARP_PRESET).kind, "configured");
  }
  const flat = planLspWrite('{"languages":{"go":{}}}', CSHARP_PRESET);
  assert.ok(flat.kind === "update" && !flat.text.endsWith("\n"));
});

test("a file that is not JSON or has no languages is never replaced", () => {
  for (const text of ["", "{", "[]", "{}", '{"languages":[]}', "null"]) {
    assert.equal(planLspWrite(text, CSHARP_PRESET).kind, "merge", JSON.stringify(text));
  }
});

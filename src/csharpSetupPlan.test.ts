import { test } from "node:test";
import assert from "node:assert/strict";
import { planCSharpSetup, type SetupInputs } from "./csharpSetupPlan";

const base: SetupInputs = {
  folderName: "app",
  lsp: { kind: "configured" },
  command: "kiro-roslyn",
  steeringRelative: ".kiro/steering/kiro-cli-chat-extension.md",
  steeringPresent: true,
  steeringText: "STEERING",
};

test("nothing to do: no steps and no question", () => {
  assert.deepEqual(planCSharpSetup(base), { steps: [] });
});

test("a new folder: lsp.json and the steering file, both in one question", () => {
  const p = planCSharpSetup({ ...base, lsp: { kind: "create", text: "{}" }, steeringPresent: false });
  assert.deepEqual(p.steps.map((s) => s.kind), ["createLsp", "writeSteering"]);
  assert.equal(p.question?.title, "Set up the C# tools in app?");
  assert.equal(p.question?.lines.length, 2);
  assert.match(p.question?.lines[0] ?? "", /^Write \.kiro\/settings\/lsp\.json, so the Kiro engine starts "kiro-roslyn"/);
  assert.match(p.question?.lines[1] ?? "", /Semantic Rename/);
});

test("lsp.json with other languages: the update step; the steering file only when missing", () => {
  const p = planCSharpSetup({ ...base, lsp: { kind: "update", text: "{...}" } });
  assert.deepEqual(p.steps, [{ kind: "updateLsp", text: "{...}" }]);
  assert.match(p.question?.lines[0] ?? "", /^Add C# to/);
});

test("lsp.json that can't be changed: the clipboard step is asked about too, even with the steering file there", () => {
  const p = planCSharpSetup({ ...base, lsp: { kind: "merge", snippet: "SNIP", reason: "The existing file is not valid JSON." } });
  assert.deepEqual(p.steps, [{ kind: "pasteLsp", snippet: "SNIP", reason: "The existing file is not valid JSON." }]);
  assert.match(p.question?.lines[0] ?? "", /not valid JSON\. .*clipboard/);
});

test("the question has no em dashes", () => {
  const p = planCSharpSetup({ ...base, lsp: { kind: "merge", snippet: "", reason: "x." }, steeringPresent: false });
  assert.ok(p.question?.lines.every((l) => !l.includes("\u2014")));
});

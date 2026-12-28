import { test } from "node:test";
import assert from "node:assert/strict";
import { agentHintNotice, agentHintText, HINT_URI } from "./diagnosticsHint";

test("with the tool offered, the note names get_diagnostics and the build", () => {
  const t = agentHintText(true);
  assert.match(t, /get_diagnostics/);
  assert.match(t, /run the project's build/);
  assert.match(t, /first check .*get_diagnostics.* only then run the project's build, if it has one/, "the check comes before the build");
  assert.ok(t.length < 300, "stays short: it costs tokens once per chat");
});

test("without the tool, the note does not name it, but still asks for the build", () => {
  const t = agentHintText(false);
  assert.doesNotMatch(t, /get_diagnostics/);
  assert.match(t, /run the project's build, if it has one/);
});

test("the chat line says what was sent, and when the tool is missing says how to get it", () => {
  assert.match(agentHintNotice(true), /get_diagnostics and then build/);
  assert.match(agentHintNotice(false), /reload the window/);
  assert.equal(HINT_URI, "vscode-diagnostics-note");
});

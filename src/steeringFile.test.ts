import { test } from "node:test";
import assert from "node:assert/strict";
import * as path from "path";
import { STEERING_RELATIVE, steeringText } from "./steeringFile";

test("the steering file goes where the engine reads steering, and is always included", () => {
  assert.equal(STEERING_RELATIVE, path.join(".kiro", "steering", "kiro-cli-chat-extension.md"));
  assert.match(steeringText(), /^---\ninclusion: always\n---\n/);
});

test("the steering file names both tools, says not to cross-check with grep, and has no em dashes", () => {
  const t = steeringText();
  assert.match(t, /code intelligence tool/);
  assert.match(t, /Don't also run grep/);
  assert.match(t, /To rename a symbol, use the semantic_rename tool if you have it/);
  assert.doesNotMatch(t, /symbols and renames, use the code intelligence tool/);
  assert.match(t, /if you have the get_diagnostics tool/);
  assert.match(t, /run the project's build, if it has one/);
  assert.doesNotMatch(t, /\u2014/);
  assert.ok(t.endsWith("\n"));
});

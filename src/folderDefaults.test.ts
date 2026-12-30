import { test } from "node:test";
import assert from "node:assert/strict";
import { isAutoKey, parseAutoValue, resolveAuto } from "./folderDefaults";

test("parseAutoValue: on/off/auto, the old booleans, and anything else is auto", () => {
  assert.equal(parseAutoValue("on"), "on");
  assert.equal(parseAutoValue(true), "on");
  assert.equal(parseAutoValue("off"), "off");
  assert.equal(parseAutoValue(false), "off");
  for (const v of ["auto", undefined, null, "yes", 1, {}]) {
    assert.equal(parseAutoValue(v), "auto", JSON.stringify(v));
  }
});

test("resolveAuto: auto is on only in a trusted C# folder; on and off are kept everywhere", () => {
  assert.equal(resolveAuto("auto", true, true), true);
  assert.equal(resolveAuto("auto", false, true), false);
  assert.equal(resolveAuto("auto", true, false), false);
  assert.equal(resolveAuto("on", false, true), true);
  assert.equal(resolveAuto("on", false, false), true);
  assert.equal(resolveAuto("off", true, true), false);
});

test("isAutoKey covers the three settings only", () => {
  assert.ok(isAutoKey("shareDiagnostics") && isAutoKey("semanticRename") && isAutoKey("codeIntelligence"));
  assert.ok(!isAutoKey("diagnosticsIncludeWarnings") && !isAutoKey("constructor"));
});

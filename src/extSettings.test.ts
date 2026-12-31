import { test } from "node:test";
import assert from "node:assert/strict";
import { parseDiagnosticsArg, validateExtSetting } from "./extSettings";

test("only the allowed boolean settings pass", () => {
  assert.deepEqual(validateExtSetting("shareDiagnostics", true), { key: "shareDiagnostics", value: true });
  assert.deepEqual(validateExtSetting("diagnosticsIncludeSource", false), { key: "diagnosticsIncludeSource", value: false });
  assert.deepEqual(validateExtSetting("diagnosticsScope", "open"), { key: "diagnosticsScope", value: "open" });
  assert.deepEqual(validateExtSetting("diagnosticsScope", "workspace"), { key: "diagnosticsScope", value: "workspace" });
  assert.equal(validateExtSetting("diagnosticsScope", "everything"), undefined);
  assert.equal(validateExtSetting("diagnosticsScope", true), undefined);
  assert.equal(validateExtSetting("shareDiagnostics", "open"), undefined);
  assert.deepEqual(validateExtSetting("semanticRename", true), { key: "semanticRename", value: true });
  assert.equal(validateExtSetting("semanticRename", "yes"), undefined);
  assert.equal(validateExtSetting("autopilot", true), undefined);
  assert.equal(validateExtSetting("kiroCliPath", true), undefined);
  assert.equal(validateExtSetting("shareDiagnostics", "true"), undefined);
  assert.equal(validateExtSetting("shareDiagnostics", 1), undefined);
  assert.equal(validateExtSetting(undefined, true), undefined);
  assert.equal(validateExtSetting("__proto__", true), undefined);
  assert.equal(validateExtSetting("constructor", true), undefined);
});

test("/diagnostics arguments", () => {
  assert.deepEqual(parseDiagnosticsArg(""), { kind: "show" });
  assert.deepEqual(parseDiagnosticsArg(" show "), { kind: "show" });
  assert.deepEqual(parseDiagnosticsArg("on"), { kind: "set", key: "shareDiagnostics", value: true });
  assert.deepEqual(parseDiagnosticsArg("OFF"), { kind: "set", key: "shareDiagnostics", value: false });
  assert.deepEqual(parseDiagnosticsArg("warnings on"), { kind: "set", key: "diagnosticsIncludeWarnings", value: true });
  assert.deepEqual(parseDiagnosticsArg("source off"), { kind: "set", key: "diagnosticsIncludeSource", value: false });
  assert.deepEqual(parseDiagnosticsArg("scope open"), { kind: "set", key: "diagnosticsScope", value: "open" });
  assert.deepEqual(parseDiagnosticsArg("scope WORKSPACE"), { kind: "set", key: "diagnosticsScope", value: "workspace" });
  assert.deepEqual(parseDiagnosticsArg("scope"), { kind: "usage" });
  assert.deepEqual(parseDiagnosticsArg("scope on"), { kind: "usage" });
  assert.deepEqual(parseDiagnosticsArg("warnings open"), { kind: "usage" });
  assert.deepEqual(parseDiagnosticsArg("warnings"), { kind: "usage" });
  assert.deepEqual(parseDiagnosticsArg("warnings maybe"), { kind: "usage" });
  assert.deepEqual(parseDiagnosticsArg("on off"), { kind: "usage" });
  assert.deepEqual(parseDiagnosticsArg("constructor"), { kind: "usage" });
});

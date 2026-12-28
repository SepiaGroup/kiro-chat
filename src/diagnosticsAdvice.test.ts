import { test } from "node:test";
import assert from "node:assert/strict";
import { backgroundAnalysisAdvice } from "./diagnosticsAdvice";

test("no C# extension means nothing to say", () => {
  assert.equal(backgroundAnalysisAdvice({}), undefined);
});

test("both scopes on the whole solution means nothing to say", () => {
  assert.equal(backgroundAnalysisAdvice({ analyzer: "fullSolution", compiler: "fullSolution" }), undefined);
});

test("open files only, or one scope short, gets the advice naming both settings", () => {
  for (const s of [
    { analyzer: "openFiles", compiler: "openFiles" },
    { analyzer: "fullSolution", compiler: "openFiles" },
    { analyzer: "none", compiler: "fullSolution" },
    { analyzer: "fullSolution" },
  ]) {
    const m = backgroundAnalysisAdvice(s) ?? "";
    assert.match(m, /analyzerDiagnosticsScope/);
    assert.match(m, /compilerDiagnosticsScope/);
    assert.match(m, /fullSolution/);
  }
});

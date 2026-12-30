import { test } from "node:test";
import assert from "node:assert/strict";
import {
  buildGateConfig,
  launcherFile,
  parseGateConfig,
  parseRoslynVersion,
  roslynServerPath,
  runtimeVersionFrom,
  versionAtLeast,
} from "./roslynLauncher";

test("roslynServerPath prefers the program, then the dll, per platform", () => {
  const mac = "/ext/csharp-2.150.0/.roslyn/Microsoft.CodeAnalysis.LanguageServer";
  assert.equal(roslynServerPath("/ext/csharp-2.150.0/", false, (f) => f === mac), mac);
  assert.equal(roslynServerPath("/ext/csharp-2.150.0", false, (f) => f === `${mac}.dll`), `${mac}.dll`);
  const win = "C:\\ext\\csharp\\.roslyn\\Microsoft.CodeAnalysis.LanguageServer.exe";
  assert.equal(roslynServerPath("C:\\ext\\csharp", true, (f) => f === win), win);
  assert.equal(roslynServerPath("/ext/csharp", false, () => false), undefined);
});

test("parseRoslynVersion and versionAtLeast", () => {
  assert.equal(parseRoslynVersion("5.14.0-1.26561.8+ce55309b\nLanguage server child exited cleanly."), "5.14.0-1.26561.8");
  assert.equal(parseRoslynVersion("Expected either --stdio or --pipe <name>."), undefined);
  assert.equal(versionAtLeast("5.14.0-1.26561.8", "5.8.0"), true);
  assert.equal(versionAtLeast("5.8.0-1.26252.1", "5.8.0"), true);
  assert.equal(versionAtLeast("5.7.9", "5.8.0"), false);
  assert.equal(versionAtLeast("11.10.7", "2.142.0"), true);
  assert.equal(versionAtLeast("2.141.9", "2.142.0"), false);
});

test("runtimeVersionFrom reads the framework version", () => {
  assert.equal(runtimeVersionFrom('{"runtimeOptions":{"tfm":"net10.0","framework":{"name":"Microsoft.NETCore.App","version":"10.0.0"}}}'), "10.0.0");
  assert.equal(runtimeVersionFrom('{"runtimeOptions":{}}'), undefined);
  assert.equal(runtimeVersionFrom('{"runtimeOptions":{"framework":{"version":"10.0.0; rm -rf"}}}'), undefined);
  assert.equal(runtimeVersionFrom("{"), undefined);
});

test("gate config round-trips and rejects bad shapes", () => {
  const c = { server: "/a/Microsoft.CodeAnalysis.LanguageServer", dotnet: "/usr/local/share/dotnet/dotnet" };
  assert.deepEqual(parseGateConfig(buildGateConfig(c)), c);
  assert.deepEqual(parseGateConfig('{"server":"/a"}'), { server: "/a" });
  assert.equal(parseGateConfig('{"server":""}'), undefined);
  assert.equal(parseGateConfig('{"server":"/a","dotnet":3}'), undefined);
  assert.equal(parseGateConfig("nope"), undefined);
});

test("launcherFile quotes paths for sh, including a single quote", () => {
  const f = launcherFile(false, {
    node: "/Applications/Visual Studio Code.app/Contents/MacOS/Code Helper (Plugin)",
    gate: "/Users/o'neil/.vscode/extensions/kiro/dist/roslynGate.js",
    config: "/Users/o'neil/storage/roslyn-gate.json",
  });
  assert.equal(f?.name, "kiro-roslyn");
  assert.match(f?.text ?? "", /^#!\/bin\/sh\n/);
  assert.ok(f?.text.includes(`ELECTRON_RUN_AS_NODE=1 exec '/Applications/Visual Studio Code.app/Contents/MacOS/Code Helper (Plugin)' '/Users/o'\\''neil/.vscode/extensions/kiro/dist/roslynGate.js'`));
  assert.ok(f?.text.trimEnd().endsWith(`"$@"`));
});

test("launcherFile writes a .cmd on Windows and refuses paths cmd cannot quote", () => {
  const paths = { node: "C:\\Program Files\\Microsoft VS Code\\Code.exe", gate: "C:\\k\\roslynGate.js", config: "C:\\s\\g.json" };
  const f = launcherFile(true, paths);
  assert.equal(f?.name, "kiro-roslyn.cmd");
  assert.ok(f?.text.includes('"C:\\Program Files\\Microsoft VS Code\\Code.exe" "C:\\k\\roslynGate.js" "C:\\s\\g.json" %*'));
  assert.ok(f?.text.includes("\r\n"));
  assert.equal(launcherFile(true, { ...paths, config: "C:\\100%\\g.json" }), undefined);
  assert.equal(launcherFile(false, { ...paths, node: "/a\nb" }), undefined);
});

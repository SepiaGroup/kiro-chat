import { test } from "node:test";
import assert from "node:assert/strict";
import * as path from "path";
import { checkCSharpSetup, csharpSetupNotice, findProjectFile, type CheckDeps, type DirEntry, type Runner } from "./lspCheck";

const f = (name: string): DirEntry => ({ name, isDir: false });
const d = (name: string): DirEntry => ({ name, isDir: true });

const EXT = "/ext/ms-dotnettools.csharp-11.10.7";
const SERVER = `${EXT}/.roslyn/Microsoft.CodeAnalysis.LanguageServer`;
const ROSLYN_OUT = "5.14.0-1.26561.8+ce55309b\nLanguage server child exited cleanly.\n";

interface Ran {
  command: string;
  args: string[];
  env?: Record<string, string>;
}

function deps(over: {
  programs?: Record<string, string>;
  tree?: Record<string, DirEntry[]>;
  files?: string[];
  ext?: { version: string; path: string } | null;
  dotnet?: string;
  ran?: Ran[];
}): CheckDeps {
  const programs = over.programs ?? {};
  const run: Runner = async (command, args, env) => {
    over.ran?.push({ command, args, env });
    // A key with arguments ("dotnet --version") wins over the bare command.
    const key = [`${command} ${args.join(" ")}`, command].find((k) => k in programs);
    return key ? { ok: true, output: programs[key] } : { ok: false, output: "" };
  };
  return {
    run,
    listDir: (dir) => over.tree?.[dir] ?? [],
    fileExists: (file) => (over.files ?? [SERVER]).includes(file),
    csharpExtension: over.ext === null ? undefined : (over.ext ?? { version: "11.10.7", path: EXT }),
    dotnet: over.dotnet,
    folder: "/w",
    windows: false,
  };
}
const sln = { "/w": [f("App.sln")] };
const allPrograms = { dotnet: "10.0.405\n", [SERVER]: ROSLYN_OUT };

test("everything present: ready, Roslyn's version checked with --stdio --version", async () => {
  const ran: Ran[] = [];
  const r = await checkCSharpSetup(deps({ programs: allPrograms, tree: sln, ran }));
  assert.equal(r.ready, true);
  assert.equal(r.server, SERVER);
  assert.deepEqual(r.items.map((i) => [i.id, i.ok]), [["csharp-extension", true], ["roslyn", true], ["dotnet", true], ["project", true]]);
  assert.match(r.items[1].detail, /Roslyn 5\.14\.0-1\.26561\.8/);
  assert.deepEqual(ran.find((x) => x.command === SERVER)?.args, ["--stdio", "--version"]);
});

test("the .NET the C# extension uses is passed to Roslyn as DOTNET_ROOT", async () => {
  const ran: Ran[] = [];
  await checkCSharpSetup(deps({ programs: allPrograms, tree: sln, ran, dotnet: "/store/dotnet-10/dotnet" }));
  assert.deepEqual(ran.find((x) => x.command === SERVER)?.env, { DOTNET_ROOT: "/store/dotnet-10", DOTNET_MULTILEVEL_LOOKUP: "0" });
});

test("no C# extension: says to install it, Roslyn is not tried", async () => {
  const ran: Ran[] = [];
  const r = await checkCSharpSetup(deps({ programs: allPrograms, tree: sln, ext: null, ran }));
  assert.equal(r.ready, false);
  assert.equal(r.items[0].id, "csharp-extension");
  assert.match(r.items[0].detail, /not installed/);
  assert.equal(r.items.some((i) => i.id === "roslyn"), false);
  assert.equal(ran.some((x) => x.command === SERVER), false);
  assert.match(csharpSetupNotice(r, { kind: "configured" }, true) ?? "", /C# extension is missing or too old/);
});

test("a C# extension older than 2.142.0 is too old", async () => {
  const r = await checkCSharpSetup(deps({ programs: allPrograms, tree: sln, ext: { version: "2.141.3", path: EXT } }));
  assert.equal(r.items[0].ok, false);
  assert.match(r.items[0].detail, /2\.142\.0 or newer/);
});

test("Roslyn missing from the extension, failing to start, or too old", async () => {
  const gone = await checkCSharpSetup(deps({ programs: allPrograms, tree: sln, files: [] }));
  assert.match(gone.items[1].detail, /no Roslyn language server/);
  const broken = await checkCSharpSetup(deps({ programs: { dotnet: "10.0.405" }, tree: sln }));
  assert.equal(broken.items[1].ok, false);
  assert.match(broken.items[1].detail, /did not start/);
  assert.equal(broken.server, undefined);
  const old = await checkCSharpSetup(deps({ programs: { dotnet: "10.0.405", [SERVER]: "5.7.0-1.26226.5+abc" }, tree: sln }));
  assert.match(old.items[1].detail, /too old/);
  assert.match(csharpSetupNotice(old, { kind: "configured" }, true) ?? "", /Roslyn language server does not start/);
});

test("a Roslyn .dll runs with the .NET the C# extension found, and needs one", async () => {
  const dll = `${SERVER}.dll`;
  const none = await checkCSharpSetup(deps({ programs: allPrograms, tree: sln, files: [dll] }));
  assert.match(none.items[1].detail, /No \.NET runtime/);
  const ran: Ran[] = [];
  const dotnet = "/store/dotnet";
  const r = await checkCSharpSetup(deps({ programs: { ...allPrograms, [dotnet]: ROSLYN_OUT }, tree: sln, files: [dll], dotnet, ran }));
  assert.equal(r.items[1].ok, true);
  assert.equal(r.server, dll);
  assert.deepEqual(ran.find((x) => x.command === dotnet)?.args, [dll, "--stdio", "--version"]);
});

test("no .NET SDK: not ready and says what to do", async () => {
  const r = await checkCSharpSetup(deps({ programs: { [SERVER]: ROSLYN_OUT }, tree: sln }));
  assert.equal(r.ready, false);
  const sdk = r.items.find((i) => i.id === "dotnet");
  assert.equal(sdk?.ok, false);
  assert.match(sdk?.detail ?? "", /Install it/);
  assert.match(csharpSetupNotice(r, { kind: "configured" }, true) ?? "", /\.NET SDK is not installed/);
});

test("the SDK is checked with the .NET the gate uses first, with its environment, and the detail says which", async () => {
  const ran: Ran[] = [];
  const dotnet = "/store/dotnet-10/dotnet";
  const viaFound = await checkCSharpSetup(deps({ programs: { ...allPrograms, [`${dotnet} --version`]: "10.0.405\n" }, tree: sln, dotnet, ran }));
  const item = viaFound.items.find((i) => i.id === "dotnet");
  assert.equal(item?.ok, true);
  assert.match(item?.detail ?? "", /10\.0\.405 \(\/store\/dotnet-10\/dotnet\)/);
  assert.deepEqual(ran.find((x) => x.command === dotnet)?.env, { DOTNET_ROOT: "/store/dotnet-10", DOTNET_MULTILEVEL_LOOKUP: "0" });
  assert.equal(ran.some((x) => x.command === "dotnet"), false);
  // A runtime-only install (no SDK): the PATH's dotnet is asked next.
  const runtimeOnly = await checkCSharpSetup(deps({ programs: allPrograms, tree: sln, dotnet }));
  assert.match(runtimeOnly.items.find((i) => i.id === "dotnet")?.detail ?? "", /dotnet on the PATH/);
});

test("dotnet output that is not a version does not count", async () => {
  const r = await checkCSharpSetup(deps({ programs: { dotnet: "command not found", [SERVER]: ROSLYN_OUT } }));
  assert.equal(r.items.find((i) => i.id === "dotnet")?.ok, false);
});

test("no project file: not ready", async () => {
  const r = await checkCSharpSetup(deps({ programs: allPrograms, tree: { "/w": [f("README.md"), d("src")] } }));
  assert.equal(r.ready, false);
  assert.equal(r.items.find((i) => i.id === "project")?.ok, false);
});

const configured = { kind: "configured" } as const;
const create = { kind: "create", text: "{}" } as const;

test("notice: a C# project with no lsp.json entry says to set up", async () => {
  const ready = await checkCSharpSetup(deps({ programs: allPrograms, tree: sln }));
  assert.match(csharpSetupNotice(ready, create, true) ?? "", /lsp\.json has no C# entry/);
  assert.match(csharpSetupNotice(ready, { kind: "merge", snippet: "", reason: "" }, true) ?? "", /lsp\.json has no C# entry/);
});

test("notice: a ready folder without the steering file says to set up; the lsp.json entry is named first", async () => {
  const ready = await checkCSharpSetup(deps({ programs: allPrograms, tree: sln }));
  assert.match(csharpSetupNotice(ready, configured, false) ?? "", /no Kiro Chat steering file/);
  assert.match(csharpSetupNotice(ready, create, false) ?? "", /lsp\.json has no C# entry/);
  const noProject = await checkCSharpSetup(deps({ tree: { "/w": [f("package.json")] } }));
  assert.equal(csharpSetupNotice(noProject, configured, false), undefined);
});

test("notice: nothing when all is ready, and nothing in a folder without a C# project", async () => {
  const ready = await checkCSharpSetup(deps({ programs: allPrograms, tree: sln }));
  assert.equal(csharpSetupNotice(ready, configured, true), undefined);
  const noProject = await checkCSharpSetup(deps({ tree: { "/w": [f("package.json")] } }));
  assert.equal(csharpSetupNotice(noProject, create, true), undefined);
});

test("findProjectFile looks one folder down and skips build output and dot folders", () => {
  const tree: Record<string, DirEntry[]> = {
    "/w": [d(".git"), d("bin"), d("node_modules"), d("src")],
    [path.join("/w", ".git")]: [f("x.sln")],
    [path.join("/w", "bin")]: [f("y.csproj")],
    [path.join("/w", "node_modules")]: [f("z.csproj")],
    [path.join("/w", "src")]: [f("App.slnx")],
  };
  assert.equal(findProjectFile((dir) => tree[dir] ?? [], "/w"), "src/App.slnx");
  delete tree[path.join("/w", "src")];
  assert.equal(findProjectFile((dir) => tree[dir] ?? [], "/w"), undefined);
});

test("a folder named like a project file is not a project file", () => {
  const tree: Record<string, DirEntry[]> = { "/w": [d("App.sln")] };
  assert.equal(findProjectFile((dir) => tree[dir] ?? [], "/w"), undefined);
});

test("findProjectFile finds a solution three folders down, not four", () => {
  const tree: Record<string, DirEntry[]> = {
    "/w": [d("src")],
    [path.join("/w", "src")]: [d("Backend")],
    [path.join("/w", "src", "Backend")]: [d("Api")],
    [path.join("/w", "src", "Backend", "Api")]: [f("Api.csproj"), d("Deep")],
    [path.join("/w", "src", "Backend", "Api", "Deep")]: [f("Deep.sln")],
  };
  assert.equal(findProjectFile((dir) => tree[dir] ?? [], "/w"), "src/Backend/Api/Api.csproj");
  tree[path.join("/w", "src", "Backend", "Api")] = [d("Deep")];
  assert.equal(findProjectFile((dir) => tree[dir] ?? [], "/w"), undefined);
});

test("findProjectFile prefers the shallowest file, and a solution over a project on the same level", () => {
  const tree: Record<string, DirEntry[]> = {
    "/w": [d("a"), d("b")],
    [path.join("/w", "a")]: [f("A.csproj")],
    [path.join("/w", "b")]: [f("B.sln"), d("c")],
    [path.join("/w", "b", "c")]: [f("C.sln")],
  };
  assert.equal(findProjectFile((dir) => tree[dir] ?? [], "/w"), "b/B.sln");
});

test("findProjectFile stops after reading the folder limit", () => {
  let reads = 0;
  const wide = (dir: string): DirEntry[] => {
    reads++;
    return dir === "/w" ? Array.from({ length: 1000 }, (_, i) => d(`d${i}`)) : [];
  };
  assert.equal(findProjectFile(wide, "/w"), undefined);
  assert.ok(reads <= 400, String(reads));
});

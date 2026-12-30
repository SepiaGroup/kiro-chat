import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn, type ChildProcessWithoutNullStreams } from "child_process";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { pathToFileURL } from "url";
import { sanitizedEnv } from "./cli";
import { csharpPreset } from "./lspConfig";
import { buildGateConfig, launcherFile } from "./roslynLauncher";

// The gate as the engine runs it: the launcher Kiro Chat writes, started the way the engine starts a language
// server (`spawn(command, args, { cwd, detached })` with no shell, the lsp.json entry for this platform, the
// launcher folder first on the PATH), in front of a fake Roslyn. It runs in the Windows CI job too, where it
// checks the `cmd` + `.cmd` path.

const windows = process.platform === "win32";
const GATE = path.join(__dirname, "roslynGateMain.js");

// The fake Roslyn: asks the client one workspace/configuration and loads "projects" only after the answer,
// like Roslyn. A references request before the load gets an error. It writes its pid and its parent's.
const FAKE = `
const fs = require("fs");
fs.writeFileSync(process.env.KIRO_TEST_PIDS, JSON.stringify({ server: process.pid, gate: process.ppid }));
let buf = Buffer.alloc(0), loaded = false;
const send = (m) => { const b = Buffer.from(JSON.stringify({ jsonrpc: "2.0", ...m })); process.stdout.write("Content-Length: " + b.length + "\\r\\n\\r\\n"); process.stdout.write(b); };
const loc = (f, l) => ({ uri: "file:///w/" + f, range: { start: { line: l, character: 0 }, end: { line: l, character: 5 } } });
process.stdin.on("data", (c) => {
  buf = Buffer.concat([buf, c]);
  for (;;) {
    const h = buf.indexOf("\\r\\n\\r\\n"); if (h < 0) return;
    const len = Number(/Content-Length: *(\\d+)/i.exec(buf.subarray(0, h).toString())[1]);
    if (buf.length < h + 4 + len) return;
    const m = JSON.parse(buf.subarray(h + 4, h + 4 + len).toString()); buf = buf.subarray(h + 4 + len);
    if (m.method === "initialize") send({ id: m.id, result: { capabilities: {} } });
    else if (m.method === "initialized") send({ id: "cfg", method: "workspace/configuration", params: { items: [{}] } });
    else if (m.id === "cfg" && !m.method) setTimeout(() => { loaded = true; send({ method: "workspace/projectInitializationComplete" }); }, 300);
    else if (m.method === "textDocument/references") send(loaded ? { id: m.id, result: [loc("b.cs", 1), loc("a.cs", 9), loc("a.cs", 2)] } : { id: m.id, error: { code: -1, message: "too early" } });
    else if (m.method === "shutdown") send({ id: m.id, result: null });
  }
});
process.stdin.on("end", () => process.exit(0));
`;

function setup(withProject: boolean): { dir: string; folder: string; bin: string; pids: string } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kiro-gate-"));
  const folder = path.join(dir, "work");
  const bin = path.join(dir, "bin");
  fs.mkdirSync(folder);
  fs.mkdirSync(bin);
  if (withProject) {
    fs.writeFileSync(path.join(folder, "App.csproj"), "<Project />");
  }
  // A `.dll` server runs through the configured `dotnet`; here that is this Node, so the fake needs no .NET.
  const server = path.join(dir, "fake-roslyn.dll");
  fs.writeFileSync(server, FAKE);
  const config = path.join(dir, "roslyn-gate.json");
  fs.writeFileSync(config, buildGateConfig({ server, dotnet: process.execPath }));
  const launcher = launcherFile(windows, { node: process.execPath, gate: GATE, config });
  assert.ok(launcher);
  fs.writeFileSync(path.join(bin, launcher.name), launcher.text, { mode: 0o755 });
  return { dir, folder, bin, pids: path.join(dir, "pids.json") };
}

/** A minimal LSP client in the engine's place. */
function client(child: ChildProcessWithoutNullStreams) {
  let buf = Buffer.alloc(0);
  const waiting = new Map<unknown, (m: Record<string, unknown>) => void>();
  const send = (m: object): void => {
    const b = Buffer.from(JSON.stringify({ jsonrpc: "2.0", ...m }));
    child.stdin.write(`Content-Length: ${b.length}\r\n\r\n`);
    child.stdin.write(b);
  };
  child.stdout.on("data", (c: Buffer) => {
    buf = Buffer.concat([buf, c]);
    for (;;) {
      const h = buf.indexOf("\r\n\r\n");
      if (h < 0) return;
      const len = Number(/Content-Length: *(\d+)/i.exec(buf.subarray(0, h).toString())?.[1]);
      if (buf.length < h + 4 + len) return;
      const m = JSON.parse(buf.subarray(h + 4, h + 4 + len).toString()) as Record<string, unknown>;
      buf = buf.subarray(h + 4 + len);
      if (typeof m.method === "string" && m.id !== undefined) {
        send({ id: m.id, result: [null] });
      } else if (m.method === undefined) {
        waiting.get(m.id)?.(m);
        waiting.delete(m.id);
      }
    }
  });
  const request = (id: number, method: string, params: unknown): Promise<Record<string, unknown>> =>
    new Promise((resolve) => {
      waiting.set(id, resolve);
      send({ id, method, params });
    });
  return { send, request };
}

function start(folder: string, bin: string, pids: string): ChildProcessWithoutNullStreams {
  const preset = csharpPreset(windows);
  return spawn(preset.command, preset.args, {
    cwd: folder,
    stdio: ["pipe", "pipe", "pipe"],
    detached: !windows,
    env: { ...sanitizedEnv(process.env, process.platform, [bin]), KIRO_TEST_PIDS: pids },
  });
}

const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

async function gone(pid: number, ms: number): Promise<boolean> {
  for (const until = Date.now() + ms; Date.now() < until; ) {
    if (!alive(pid)) return true;
    await new Promise((r) => setTimeout(r, 100));
  }
  return !alive(pid);
}

test("through the launcher: the first lookup waits for the load, comes back sorted, and nothing is left after the engine stops it", { timeout: 30_000 }, async () => {
  const { dir, folder, bin, pids } = setup(true);
  const child = start(folder, bin, pids);
  try {
    const c = client(child);
    await c.request(1, "initialize", { processId: process.pid, rootUri: pathToFileURL(folder).href, capabilities: {} });
    c.send({ method: "initialized", params: {} });
    // Sent at once, before the fake has loaded: the gate holds it until projectInitializationComplete.
    const refs = await c.request(2, "textDocument/references", { textDocument: { uri: "file:///w/a.cs" }, position: { line: 0, character: 0 }, context: { includeDeclaration: true } });
    assert.equal(refs.error, undefined, "the lookup was held until the projects loaded");
    const result = refs.result as Array<{ uri: string; range: { start: { line: number } } }>;
    assert.deepEqual(result.map((l) => `${l.uri.split("/").pop()}:${l.range.start.line}`), ["a.cs:2", "a.cs:9", "b.cs:1"]);

    // How the engine stops a server: shutdown, exit, then kill().
    const { server, gate } = JSON.parse(fs.readFileSync(pids, "utf8")) as { server: number; gate: number };
    await c.request(3, "shutdown", null);
    c.send({ method: "exit" });
    child.kill();
    assert.ok(await gone(server, 10_000), "the language server exited");
    assert.ok(await gone(gate, 10_000), "the gate exited");
  } finally {
    child.kill();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("through the launcher, in a folder without a project: no hold", { timeout: 30_000 }, async () => {
  const { dir, folder, bin, pids } = setup(false);
  const child = start(folder, bin, pids);
  try {
    const c = client(child);
    await c.request(1, "initialize", { processId: process.pid, rootUri: pathToFileURL(folder).href, capabilities: {} });
    c.send({ method: "initialized", params: {} });
    const refs = await c.request(2, "textDocument/references", { textDocument: { uri: "file:///w/a.cs" }, position: { line: 0, character: 0 }, context: { includeDeclaration: true } });
    assert.equal((refs.error as { message?: string } | undefined)?.message, "too early", "answered at once, before any load");
    // The engine going away (stdin closed) also ends both.
    const { server, gate } = JSON.parse(fs.readFileSync(pids, "utf8")) as { server: number; gate: number };
    child.stdin.end();
    assert.ok(await gone(server, 10_000), "the language server exited");
    assert.ok(await gone(gate, 10_000), "the gate exited");
  } finally {
    child.kill();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

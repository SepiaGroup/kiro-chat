// The gate the engine starts as its C# language server (`kiro-roslyn` in
// lsp.json, through the launcher Kiro Chat writes). Not pure: it starts the C#
// extension's Roslyn and relays stdio both ways, holding the engine's messages
// until Roslyn's projects have loaded and sorting references replies (see
// roslynGate.ts). Bundled on its own
// to dist/roslynGate.js and run by VS Code's own Node (ELECTRON_RUN_AS_NODE),
// so it must not import vscode.
//
// Usage: node roslynGate.js <config.json> [extra Roslyn arguments]

import { spawn } from "child_process";
import * as fs from "fs";
import * as path from "path";
import { findProjectFile } from "./lspCheck";
import { GateLogic, HOLD_CAP_MS, LspFramer, ReferenceSorter } from "./roslynGate";
import { parseGateConfig } from "./roslynLauncher";

function fail(message: string): never {
  process.stderr.write(`kiro-roslyn: ${message}\n`);
  process.exit(1);
}

function main(): void {
  const [configFile, ...extra] = process.argv.slice(2);
  let config;
  try {
    config = parseGateConfig(fs.readFileSync(configFile ?? "", "utf8"));
  } catch (err) {
    fail(`cannot read the gate config (${err instanceof Error ? err.message : String(err)}). Reload the VS Code window.`);
  }
  if (!config) {
    fail("the gate config is not valid. Reload the VS Code window.");
  }
  if (!fs.existsSync(config.server)) {
    fail(`Roslyn is not at ${config.server}. The C# extension may have been updated or removed. Reload the VS Code window.`);
  }

  const env: NodeJS.ProcessEnv = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  if (config.dotnet) {
    // What the C# extension does for its own Roslyn: use exactly this .NET.
    env.DOTNET_ROOT = path.dirname(config.dotnet);
    env.DOTNET_MULTILEVEL_LOOKUP = "0";
  }
  const dll = /\.dll$/i.test(config.server);
  if (dll && !config.dotnet) {
    fail("this C# extension ships Roslyn as a .dll and no .NET runtime was found to run it. Install the .NET SDK.");
  }
  const command = dll ? (config.dotnet as string) : config.server;
  const args = [...(dll ? [config.server] : []), "--stdio", "--autoLoadProjects", ...extra];

  // With no project under the folder Roslyn never says it has loaded, so there is nothing to wait for.
  const listDir = (dir: string) => {
    try {
      return fs.readdirSync(dir, { withFileTypes: true }).map((e) => ({ name: e.name, isDir: e.isDirectory() }));
    } catch {
      return [];
    }
  };
  const gate = new GateLogic(findProjectFile(listDir, process.cwd()) !== undefined);
  const sorter = new ReferenceSorter();

  const server = spawn(command, args, { env, stdio: ["pipe", "pipe", "inherit"], windowsHide: true });
  server.on("error", (err) => fail(`could not start Roslyn (${err.message}).`));
  server.on("exit", (code, signal) => process.exit(code ?? (signal ? 1 : 0)));
  // The engine may close our stdout or Roslyn's stdin first; neither must crash the relay.
  server.stdin.on("error", () => undefined);
  process.stdout.on("error", () => undefined);

  let cap: NodeJS.Timeout | undefined;
  const send = (frames: Buffer[]): void => {
    for (const f of frames) {
      server.stdin.write(f);
    }
  };
  const release = (): void => {
    if (cap) {
      clearTimeout(cap);
      cap = undefined;
    }
    send(gate.release());
  };

  const fromEngine = new LspFramer();
  process.stdin.on("data", (chunk: Buffer) => {
    for (const frame of fromEngine.push(chunk)) {
      sorter.fromEngine(frame);
      const { send: now, holdStarted } = gate.fromEngine(frame);
      send(now);
      if (holdStarted) {
        cap = setTimeout(release, HOLD_CAP_MS);
      }
    }
  });
  process.stdin.on("end", () => {
    release();
    server.stdin.end();
  });

  const fromServer = new LspFramer();
  server.stdout.on("data", (chunk: Buffer) => {
    for (const frame of fromServer.push(chunk)) {
      process.stdout.write(sorter.fromServer(frame));
      const flush = gate.fromServer(frame);
      if (flush.length > 0 || gate.state === "released") {
        if (cap) {
          clearTimeout(cap);
          cap = undefined;
        }
        send(flush);
      }
    }
  });

  for (const sig of ["SIGTERM", "SIGINT", "SIGHUP"] as const) {
    process.on(sig, () => {
      server.kill();
      process.exit(0);
    });
  }
}

main();

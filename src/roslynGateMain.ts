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
import { fsListDir } from "./fsListDir";
import { GateLogic, HOLD_CAP_MS, LspFramer, ReferenceSorter } from "./roslynGate";
import { parseGateConfig } from "./roslynLauncher";

/** How long Roslyn may take to exit after its stdin ends before it is stopped. */
const EXIT_GRACE_MS = 5000;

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

  // With no project under the folder Roslyn never says it has loaded, so there is nothing to wait for. The
  // engine starts its servers in the chat's folder (`spawn(command, args, { cwd: workspaceRoot })`, read in
  // the engine's bundle), the same folder extension.ts checks.
  const gate = new GateLogic(findProjectFile(fsListDir, process.cwd()) !== undefined);
  const sorter = new ReferenceSorter();

  const server = spawn(command, args, { env, stdio: ["pipe", "pipe", "inherit"], windowsHide: true });
  server.on("error", (err) => fail(`could not start Roslyn (${err.message}).`));
  // "close", not "exit": Roslyn's stdout is read to the end first, so its last reply is not cut off.
  server.on("close", (code, signal) => {
    const status = code ?? (signal ? 1 : 0);
    process.stdout.write("", () => process.exit(status));
  });
  // The engine may close our stdout or Roslyn's stdin first; neither must crash the relay.
  server.stdin.on("error", () => undefined);
  process.stdout.on("error", () => undefined);

  let cap: NodeJS.Timeout | undefined;
  const send = (frames: Buffer[]): void => {
    for (const f of frames) {
      server.stdin.write(f);
    }
  };
  const stopCap = (): void => {
    if (cap && gate.state === "released") {
      clearTimeout(cap);
      cap = undefined;
    }
  };
  const release = (): void => {
    send(gate.release());
    stopCap();
  };
  let ending = false;
  const endServer = (): void => {
    if (ending) {
      return;
    }
    ending = true;
    server.stdin.end();
    // Roslyn exits when its stdin ends; one that lingers is stopped so nothing is left behind.
    setTimeout(() => server.kill(), EXIT_GRACE_MS).unref();
  };

  const fromEngine = new LspFramer();
  process.stdin.on("data", (chunk: Buffer) => {
    for (const frame of fromEngine.push(chunk)) {
      sorter.fromEngine(frame);
      const { send: now, holdStarted } = gate.fromEngine(frame);
      send(now);
      stopCap();
      if (holdStarted) {
        cap = setTimeout(() => {
          // Shown in the engine's log: the first lookups go on now and may come from the open file only.
          process.stderr.write(
            `kiro-roslyn: Roslyn did not say its projects loaded within ${HOLD_CAP_MS / 1000} s. Lookups go on now; the first answers may be incomplete.\n`
          );
          release();
        }, HOLD_CAP_MS);
      }
      if (frame.msg?.method === "exit") {
        // After shutdown and exit Roslyn replies but keeps running while its stdin is open (probed).
        endServer();
      }
    }
  });
  process.stdin.on("end", () => {
    release();
    endServer();
  });

  const fromServer = new LspFramer();
  server.stdout.on("data", (chunk: Buffer) => {
    for (const frame of fromServer.push(chunk)) {
      process.stdout.write(sorter.fromServer(frame));
      const flush = gate.fromServer(frame);
      if (flush.length > 0) {
        send(flush);
      }
      stopCap();
    }
  });

  // The engine stops a server with shutdown, exit, then `kill()` (SIGTERM on macOS). Roslyn and its BuildHost
  // go with it (probed: nothing left). On Windows there are no such signals: the engine's kill ends the process
  // it started, our stdin then ends, and Roslyn follows its stdin.
  for (const sig of ["SIGTERM", "SIGINT", "SIGHUP"] as const) {
    process.on(sig, () => {
      server.kill();
      process.exit(0);
    });
  }
}

main();

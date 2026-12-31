// The prerequisite check for the engine's C# language server: Roslyn from the
// C# extension, run through Kiro Chat's gate. Pure: the code that runs
// programs and looks at the disk is passed in, so a test can fake it. Nothing
// here installs anything.

import * as path from "path";
import type { LspWritePlan } from "./lspConfig";
import {
  CSHARP_EXTENSION_ID,
  MIN_CSHARP_EXTENSION_VERSION,
  MIN_ROSLYN_VERSION,
  parseRoslynVersion,
  roslynServerPath,
  versionAtLeast,
} from "./roslynLauncher";

export const DOTNET_DOWNLOAD_URL = "https://dotnet.microsoft.com/download";

export interface CommandResult {
  ok: boolean;
  output: string;
}
/** Runs a program with arguments (no shell), with extra environment variables, and never throws. */
export type Runner = (command: string, args: string[], env?: Record<string, string>) => Promise<CommandResult>;

export interface DirEntry {
  name: string;
  isDir: boolean;
}

export interface CheckDeps {
  run: Runner;
  /** What is in a folder, or an empty list when it can't be read. */
  listDir: (dir: string) => DirEntry[];
  fileExists: (file: string) => boolean;
  /** The installed C# extension, or undefined. */
  csharpExtension: { version: string; path: string } | undefined;
  /** The `dotnet` program the .NET Install Tool found for the C# extension, when it found one. */
  dotnet?: string;
  folder: string;
  windows: boolean;
}

export interface CheckItem {
  id: "csharp-extension" | "roslyn" | "dotnet" | "project";
  ok: boolean;
  /** One line: what was found, or what is missing. */
  detail: string;
}

export interface CheckResult {
  items: CheckItem[];
  ready: boolean;
  /** Roslyn's program (or `.dll`) inside the C# extension, when it started. */
  server?: string;
}

const PROJECT_FILE = /\.(sln|slnx|csproj)$/i;
const SKIP_DIR = /^(\.|node_modules$|bin$|obj$)/i;

/** How deep to look below the folder, and how many folders to read at most (a big repo must not stall a chat). */
export const PROJECT_SEARCH_DEPTH = 3;
export const PROJECT_SEARCH_MAX_DIRS = 400;

/**
 * The first solution or project file in the folder or up to three folders down, relative to it with `/`,
 * or undefined. Level by level, so the file nearest the top wins; solutions before projects on a level.
 * Skips dot folders, bin, obj and node_modules.
 */
export function findProjectFile(listDir: CheckDeps["listDir"], folder: string): string | undefined {
  let level: string[] = [""];
  let read = 0;
  for (let depth = 0; depth <= PROJECT_SEARCH_DEPTH && level.length > 0; depth++) {
    const next: string[] = [];
    const found: string[] = [];
    for (const rel of level) {
      if (read >= PROJECT_SEARCH_MAX_DIRS) {
        break;
      }
      read++;
      for (const e of listDir(rel ? path.join(folder, ...rel.split("/")) : folder)) {
        const relName = rel ? `${rel}/${e.name}` : e.name;
        if (!e.isDir && PROJECT_FILE.test(e.name)) {
          found.push(relName);
        } else if (e.isDir && !SKIP_DIR.test(e.name)) {
          next.push(relName);
        }
      }
    }
    const solution = found.find((f) => /\.slnx?$/i.test(f));
    if (solution ?? found[0]) {
      return solution ?? found[0];
    }
    level = next;
  }
  return undefined;
}

/** The environment Roslyn gets: the .NET the C# extension uses, the way it sets it for its own Roslyn. */
export function dotnetEnv(dotnet: string | undefined): Record<string, string> {
  return dotnet ? { DOTNET_ROOT: path.dirname(dotnet), DOTNET_MULTILEVEL_LOOKUP: "0" } : {};
}

async function checkRoslyn(deps: CheckDeps, extPath: string): Promise<{ item: CheckItem; server?: string }> {
  const server = roslynServerPath(extPath, deps.windows, deps.fileExists);
  if (!server) {
    return {
      item: { id: "roslyn", ok: false, detail: "The C# extension has no Roslyn language server in it. Reinstall or update the C# extension." },
    };
  }
  const dll = /\.dll$/i.test(server);
  if (dll && !deps.dotnet) {
    return {
      item: {
        id: "roslyn",
        ok: false,
        detail: "No .NET runtime was found to run the C# extension's Roslyn. Open a C# file once so the C# extension sets up .NET, then try again.",
      },
    };
  }
  // `--stdio` is needed even for `--version`; it prints the version and exits.
  const started = await deps.run(dll ? (deps.dotnet as string) : server, [...(dll ? [server] : []), "--stdio", "--version"], dotnetEnv(deps.dotnet));
  const version = started.ok ? parseRoslynVersion(started.output) : undefined;
  if (!version) {
    return {
      item: {
        id: "roslyn",
        ok: false,
        detail: "The C# extension's Roslyn did not start. Open a C# file once so the C# extension sets up .NET, then try again. The Kiro Chat output has the details.",
      },
    };
  }
  if (!versionAtLeast(version, MIN_ROSLYN_VERSION)) {
    return {
      item: { id: "roslyn", ok: false, detail: `Roslyn ${version} is too old (${MIN_ROSLYN_VERSION} or newer is needed). Update the C# extension.` },
    };
  }
  return { item: { id: "roslyn", ok: true, detail: `Roslyn ${version} from the C# extension` }, server };
}

export async function checkCSharpSetup(deps: CheckDeps): Promise<CheckResult> {
  const items: CheckItem[] = [];
  let server: string | undefined;

  const ext = deps.csharpExtension;
  if (!ext) {
    items.push({
      id: "csharp-extension",
      ok: false,
      detail: `The C# extension (${CSHARP_EXTENSION_ID}) is not installed. Install it, then try again.`,
    });
  } else if (!versionAtLeast(ext.version, MIN_CSHARP_EXTENSION_VERSION)) {
    items.push({
      id: "csharp-extension",
      ok: false,
      detail: `The C# extension is version ${ext.version}. Kiro Chat needs ${MIN_CSHARP_EXTENSION_VERSION} or newer. Update it, then try again.`,
    });
  } else {
    items.push({ id: "csharp-extension", ok: true, detail: `C# extension ${ext.version}` });
    const roslyn = await checkRoslyn(deps, ext.path);
    items.push(roslyn.item);
    server = roslyn.server;
  }

  // Roslyn loads projects with the .NET SDK's MSBuild, so a runtime alone is not enough. First the `dotnet`
  // the gate gives Roslyn (with the same environment), then the one on the PATH; the detail says which.
  const versionOf = (r: CommandResult): string | undefined => {
    const v = r.output.trim().split(/\r?\n/)[0] ?? "";
    return r.ok && /^\d+\.\d+/.test(v) ? v : undefined;
  };
  const found = deps.dotnet ? versionOf(await deps.run(deps.dotnet, ["--version"], dotnetEnv(deps.dotnet))) : undefined;
  const onPath = found ? undefined : versionOf(await deps.run("dotnet", ["--version"]));
  items.push(
    found || onPath
      ? { id: "dotnet", ok: true, detail: `.NET SDK ${found ?? onPath} (${found ? deps.dotnet : "dotnet on the PATH"})` }
      : { id: "dotnet", ok: false, detail: "The .NET SDK was not found. Roslyn needs it to load projects. Install it, then try again." }
  );

  const project = findProjectFile(deps.listDir, deps.folder);
  items.push(
    project
      ? { id: "project", ok: true, detail: `Found ${project}.` }
      : {
          id: "project",
          ok: false,
          detail: "No .sln, .slnx or .csproj in the folder or up to three folders down. Open the folder that holds the solution.",
        }
  );

  return { items, ready: items.every((i) => i.ok), server };
}

/**
 * The one-line warning for a folder that has a C# project but is not ready for the engine's code lookups, or
 * undefined when it is ready or has no C# project. `plan` is what the folder's lsp.json needs; "configured"
 * means it already names a C# server. `steeringPresent`: the folder has Kiro Chat's steering file.
 */
export function csharpSetupNotice(check: CheckResult, plan: LspWritePlan, steeringPresent: boolean): string | undefined {
  if (!check.items.find((i) => i.id === "project")?.ok) {
    return undefined;
  }
  const missing = check.items.find((i) => !i.ok);
  if (!missing && plan.kind === "configured") {
    return steeringPresent
      ? undefined
      : "Code intelligence is on for this C# folder, but it has no Kiro Chat steering file, so the agent may also run text searches to check the code tool's results and skip checking its changes. Set it up now?";
  }
  const what =
    missing?.id === "csharp-extension"
      ? "the C# extension is missing or too old"
      : missing?.id === "roslyn"
        ? "the C# extension's Roslyn language server does not start"
        : missing?.id === "dotnet"
          ? "the .NET SDK is not installed"
          : ".kiro/settings/lsp.json has no C# entry";
  return `Code intelligence is on for this C# folder, but ${what}, so the agent's code lookups will fail. Set it up now?`;
}

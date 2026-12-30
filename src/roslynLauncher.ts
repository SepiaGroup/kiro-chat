// Where the C# extension keeps Roslyn, the minimum versions, and the small
// launcher the engine runs as `kiro-roslyn`. Pure: the caller writes the files.
//
// The engine finds a language server by its bare name on its PATH, and
// `.kiro/settings/lsp.json` is shared with the team, so lsp.json says only
// `kiro-roslyn`. Kiro Chat writes the launcher into its own storage folder on
// every start (the C# extension's folder changes with each update) and puts
// that folder first on the engine's PATH.

export const LAUNCHER_COMMAND = "kiro-roslyn";
export const CSHARP_EXTENSION_ID = "ms-dotnettools.csharp";

/** `--autoLoadProjects`, which loads the solution without the C# extension's own client, came with Roslyn 5.8.0. */
export const MIN_ROSLYN_VERSION = "5.8.0";
/** The first C# extension line whose builds all bundle Roslyn 5.8 or newer (its changelog; 2.141.x still had 5.7). */
export const MIN_CSHARP_EXTENSION_VERSION = "2.142.0";

/** What the gate reads at start. */
export interface GateConfig {
  /** Roslyn: the C# extension's `Microsoft.CodeAnalysis.LanguageServer` program, or its `.dll`. */
  server: string;
  /** The `dotnet` program the C# extension's .NET Install Tool found, when there is one. */
  dotnet?: string;
}

export function buildGateConfig(config: GateConfig): string {
  return JSON.stringify(config, null, 2) + "\n";
}

export function parseGateConfig(text: string): GateConfig | undefined {
  let v: unknown;
  try {
    v = JSON.parse(text);
  } catch {
    return undefined;
  }
  if (typeof v !== "object" || v === null) {
    return undefined;
  }
  const { server, dotnet } = v as Record<string, unknown>;
  if (typeof server !== "string" || server === "" || (dotnet !== undefined && typeof dotnet !== "string")) {
    return undefined;
  }
  return dotnet ? { server, dotnet } : { server };
}

/**
 * Roslyn inside the C# extension, the way the C# extension finds it: the program next to `.roslyn`
 * (`.exe` on Windows), else the `.dll`. Undefined when neither is there.
 */
export function roslynServerPath(
  extensionPath: string,
  windows: boolean,
  exists: (file: string) => boolean
): string | undefined {
  const sep = windows ? "\\" : "/";
  const base = `${extensionPath.replace(/[\\/]+$/, "")}${sep}.roslyn${sep}Microsoft.CodeAnalysis.LanguageServer`;
  return [windows ? `${base}.exe` : base, `${base}.dll`].find(exists);
}

/**
 * The .NET runtime version Roslyn asks for, from its `.runtimeconfig.json` (`runtimeOptions.framework.version`),
 * so the runtime lookup follows the C# extension when it moves to a newer .NET. Undefined when unreadable.
 */
export function runtimeVersionFrom(runtimeConfig: string): string | undefined {
  try {
    const v = (JSON.parse(runtimeConfig) as { runtimeOptions?: { framework?: { version?: unknown } } }).runtimeOptions?.framework?.version;
    return typeof v === "string" && /^\d+\.\d+(\.\d+)?$/.test(v) ? v : undefined;
  } catch {
    return undefined;
  }
}

/** `5.14.0-1.26561.8+ce55…` → `5.14.0-1.26561.8`, from `--stdio --version` output. */
export function parseRoslynVersion(output: string): string | undefined {
  return /\b(\d+\.\d+\.\d+(?:-[0-9A-Za-z.]+)?)/.exec(output)?.[1];
}

/** Compares the numeric `major.minor.patch` part only (a preview of 5.8.0 counts as 5.8.0). */
export function versionAtLeast(version: string, min: string): boolean {
  const nums = (v: string): number[] => (v.split(/[-+]/)[0] ?? "").split(".").map((n) => Number.parseInt(n, 10) || 0);
  const a = nums(version);
  const b = nums(min);
  for (let i = 0; i < 3; i++) {
    if ((a[i] ?? 0) !== (b[i] ?? 0)) {
      return (a[i] ?? 0) > (b[i] ?? 0);
    }
  }
  return true;
}

export interface LauncherPaths {
  /** VS Code's own program (`process.execPath`), run as Node. */
  node: string;
  /** dist/roslynGate.js inside Kiro Chat. */
  gate: string;
  /** The gate config file. */
  config: string;
}

/**
 * The launcher file for this platform: a shell script on macOS (and Linux), a `.cmd` on Windows. Undefined
 * when a path holds a character the script could not quote safely (a `%` or `"` for cmd, a newline anywhere).
 */
export function launcherFile(windows: boolean, paths: LauncherPaths): { name: string; text: string } | undefined {
  const all = [paths.node, paths.gate, paths.config];
  if (all.some((p) => p === "" || /[\r\n\0]/.test(p))) {
    return undefined;
  }
  if (windows) {
    if (all.some((p) => /[%"]/.test(p))) {
      return undefined;
    }
    const q = (p: string): string => `"${p}"`;
    return {
      name: `${LAUNCHER_COMMAND}.cmd`,
      text: [
        "@echo off",
        "rem Written by Kiro Chat on every start. The Kiro engine runs this as its C# language server.",
        "set ELECTRON_RUN_AS_NODE=1",
        `${q(paths.node)} ${q(paths.gate)} ${q(paths.config)} %*`,
        "",
      ].join("\r\n"),
    };
  }
  const q = (p: string): string => `'${p.replace(/'/g, `'\\''`)}'`;
  return {
    name: LAUNCHER_COMMAND,
    text: [
      "#!/bin/sh",
      "# Written by Kiro Chat on every start. The Kiro engine runs this as its C# language server.",
      `ELECTRON_RUN_AS_NODE=1 exec ${q(paths.node)} ${q(paths.gate)} ${q(paths.config)} "$@"`,
      "",
    ].join("\n"),
  };
}

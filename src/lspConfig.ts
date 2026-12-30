// What goes into the engine's `.kiro/settings/lsp.json`, and the plan for
// writing it without touching a file that is already there. Pure.
//
// The engine starts these language servers itself for its Code Intelligence
// tool. The file names a command to run, so the caller writes it only after the
// user said yes, and the command never comes from chat or webview input.

import { LAUNCHER_COMMAND } from "./roslynLauncher";

export interface LspPreset {
  /** The key in `languages`. */
  language: string;
  /** Shown in the engine's status. */
  name: string;
  /** A bare name the engine finds on its PATH: the file is shared, so no machine's paths go in. */
  command: string;
  args: string[];
  fileExtensions: string[];
  /** A cold solution load can take a while; the engine's default is 60 s. */
  requestTimeoutSecs: number;
  /** Files that mark a project root. */
  projectPatterns: string[];
  excludePatterns: string[];
}

/**
 * Roslyn from the C# extension, started through Kiro Chat's gate (`kiro-roslyn`, which adds `--stdio
 * --autoLoadProjects`). Settled by live probes with kiro-cli 2.24.1 (see docs/LSP-PLAN.md).
 */
export const CSHARP_PRESET: LspPreset = {
  language: "csharp",
  name: "Roslyn (C# extension, through Kiro Chat)",
  command: LAUNCHER_COMMAND,
  args: [],
  fileExtensions: [".cs"],
  requestTimeoutSecs: 120,
  projectPatterns: ["*.sln", "*.slnx", "*.csproj"],
  excludePatterns: ["**/bin/**", "**/obj/**"],
};

/**
 * The entry for this machine. On Windows the engine starts servers with Node's `spawn` and no shell
 * (read in its bundle), which finds only `.exe` and `.com` programs and refuses `.cmd` files, so the
 * launcher `kiro-roslyn.cmd` is run through `cmd`, which finds it on the PATH. Its `where.exe` check
 * passes for `cmd`. A folder shared between macOS and Windows needs the entry of one of them.
 */
export function csharpPreset(windows: boolean): LspPreset {
  return windows ? { ...CSHARP_PRESET, command: "cmd", args: ["/d", "/c", LAUNCHER_COMMAND] } : CSHARP_PRESET;
}

function entry(preset: LspPreset): Record<string, unknown> {
  return {
    name: preset.name,
    command: preset.command,
    args: preset.args,
    file_extensions: preset.fileExtensions,
    request_timeout_secs: preset.requestTimeoutSecs,
    project_patterns: preset.projectPatterns,
    exclude_patterns: preset.excludePatterns,
    multi_workspace: false,
  };
}

/** The whole file for a folder that has none. */
export function buildLspJson(preset: LspPreset): string {
  return JSON.stringify({ languages: { [preset.language]: entry(preset) } }, null, 2) + "\n";
}

export type LspWritePlan =
  /** No file yet: write `text`. */
  | { kind: "create"; text: string }
  /** The file already sets this language up: leave it alone. */
  | { kind: "configured" }
  /** The file has other languages: `text` is the same file with this language added (the rest kept as it was). */
  | { kind: "update"; text: string }
  /** The file can't be changed safely (not JSON, or no "languages"): the user merges `snippet` by hand. */
  | { kind: "merge"; snippet: string; reason: string };

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

/** Decide what to do with the folder's `lsp.json` (`existing` is its text, or undefined when there is no file). */
export function planLspWrite(existing: string | undefined, preset: LspPreset): LspWritePlan {
  if (existing === undefined) {
    return { kind: "create", text: buildLspJson(preset) };
  }
  const snippet = JSON.stringify({ [preset.language]: entry(preset) }, null, 2);
  let parsed: unknown;
  try {
    parsed = JSON.parse(existing);
  } catch {
    return { kind: "merge", snippet, reason: "The existing file is not valid JSON." };
  }
  const languages = isRecord(parsed) ? parsed.languages : undefined;
  if (!isRecord(languages)) {
    return { kind: "merge", snippet, reason: 'The existing file has no "languages" object.' };
  }
  const covers = Object.entries(languages).some(([key, value]) => {
    if (key === preset.language) {
      return true;
    }
    const exts = isRecord(value) && Array.isArray(value.file_extensions) ? value.file_extensions : [];
    return preset.fileExtensions.some((e) => exts.includes(e) || exts.includes(e.replace(/^\./, "")));
  });
  if (covers) {
    return { kind: "configured" };
  }
  // JSON.parse accepted it, so it has no comments to lose. Keys keep their order and the file its indent.
  // A file without "languages" is not changed: adding one would turn off the engine's built-in servers.
  const indent = /\n([ \t]+)\S/.exec(existing)?.[1] ?? 2;
  const next = { ...(parsed as Record<string, unknown>), languages: { ...languages, [preset.language]: entry(preset) } };
  return { kind: "update", text: JSON.stringify(next, null, indent) + (existing.endsWith("\n") ? "\n" : "") };
}

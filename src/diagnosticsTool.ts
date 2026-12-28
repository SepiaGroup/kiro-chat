// The answer to the engine's `_kiro/tool/get_diagnostics` request: the agent
// asks for the errors in some files while it works (for example right after an
// edit) and gets what VS Code shows for them. Pure: the vscode side supplies
// the lookup and the source-line reader. Everything in `params` comes from the
// model, so paths are checked and every size is capped.

import { resolve } from "path";
import { oneLine, RawDiagnostic } from "./diagnosticsContext";
import { inside, pathKey } from "./editorContext";

/** Most files answered per call; the rest get an error entry saying so. */
export const MAX_TOOL_PATHS = 20;
/** Most diagnostics returned per file. */
export const MAX_TOOL_ITEMS_PER_FILE = 30;
/** Most diagnostics returned in one answer, however many files: it all goes into the model's context. */
export const MAX_TOOL_ITEMS_TOTAL = 50;
const MAX_PATH_LENGTH = 1000;
// eslint-disable-next-line no-control-regex
const CONTROL_CHARS = /[\x00-\x1f\x7f]/;
// eslint-disable-next-line no-control-regex
const CONTROL_CHARS_ALL = /[\x00-\x1f\x7f]/g;
const MAX_MESSAGE = 300;
const MAX_SOURCE_LINE = 160;

interface Position {
  line: number;
  character: number;
}

export interface ToolDiagnostic {
  /** `error` or `warning`. */
  severity: string;
  /** The code, when there is one ("CS0103: …"), then the message. */
  message: string;
  /** 0-based, as in LSP. */
  range: { start: Position; end: Position };
  /** The code at the start of the range, when source lines are on. */
  sourceLine?: string;
}

export interface ToolResponse {
  /** By the path as the agent wrote it. A file with no problems has an empty list. */
  diagnostics: Record<string, ToolDiagnostic[]>;
  /** By path: why a file was not checked. */
  errors: Record<string, string>;
  message: string;
}

export interface ToolOptions {
  /** Warnings are sent too: the agent asked, and the tool promises what the user sees. Info and hints never are. */
  includeSource: boolean;
  /** Only these sources (case-insensitive); empty means all. */
  sources: string[];
}

/** What the model sent, reduced to a list of strings; anything else is an empty list. */
export function requestedPaths(params: unknown): string[] {
  const paths = (params as { paths?: unknown } | null)?.paths;
  return Array.isArray(paths) ? paths.filter((p): p is string => typeof p === "string") : [];
}

/**
 * The response for the requested paths (relative to `cwd`, or absolute inside
 * it). `lookup` gives VS Code's diagnostics for one absolute path.
 */
export function buildToolResponse(
  requested: string[],
  cwd: string,
  opts: ToolOptions,
  lookup: (file: string) => RawDiagnostic[],
  readLine?: (file: string, line: number) => string | undefined
): ToolResponse {
  const diagnostics: Record<string, ToolDiagnostic[]> = Object.create(null);
  const errors: Record<string, string> = Object.create(null);
  const sources = opts.sources.map((s) => s.toLowerCase());
  let checked = 0;
  let errorCount = 0;
  let warningCount = 0;
  let omitted = 0;
  let budget = MAX_TOOL_ITEMS_TOTAL;
  /** The files already answered: `pathKey` -> the spelling the answer is under. */
  const answered = new Map<string, string>();

  for (const given of requested) {
    if (given in diagnostics || given in errors) {
      continue; // the same path twice
    }
    // The path as the agent wrote it is the key, so it finds its answer. An unusable one
    // (empty, huge, or with control characters that could mess up a terminal) is shown cleaned and cut.
    if (!given.trim() || given.length > MAX_PATH_LENGTH || CONTROL_CHARS.test(given)) {
      errors[oneLine(given.replace(CONTROL_CHARS_ALL, "?"), 80) || "(empty path)"] = "Not a usable path.";
      continue;
    }
    // Always resolved: an absolute path comes back normalized (and with its drive on Windows), so two spellings of one file get one key.
    const abs = resolve(cwd, given);
    if (!inside(cwd, abs)) {
      errors[given] = "Not inside the workspace folder, so it was not checked.";
      continue;
    }
    // "src/a.cs" and "/abs/src/a.cs" are one file: answer it once, under both spellings, counting it once.
    const first = answered.get(pathKey(abs));
    if (first !== undefined) {
      if (first in diagnostics) {
        diagnostics[given] = diagnostics[first];
      } else {
        errors[given] = errors[first];
      }
      continue;
    }
    if (checked >= MAX_TOOL_PATHS) {
      errors[given] = `Too many files in one call (at most ${MAX_TOOL_PATHS}). Ask again for this one.`;
      continue;
    }
    answered.set(pathKey(abs), given);
    checked++;
    const list = lookup(abs)
      .filter((d) => d.severity === "error" || d.severity === "warning")
      .filter((d) => sources.length === 0 || (d.source !== undefined && sources.includes(d.source.toLowerCase())))
      .sort((a, b) => Number(b.severity === "error") - Number(a.severity === "error") || a.line - b.line || a.character - b.character);
    if (budget === 0 && list.length > 0) {
      // An empty list would read as "no problems", so say why this file is missing.
      errors[given] = `Not listed: an answer holds at most ${MAX_TOOL_ITEMS_TOTAL} problems in all. Ask for this file on its own.`;
      omitted += list.length;
      checked--;
      continue;
    }
    const kept = list.slice(0, Math.min(MAX_TOOL_ITEMS_PER_FILE, budget));
    budget -= kept.length;
    omitted += list.length - kept.length;
    diagnostics[given] = kept.map((d) => {
      if (d.severity === "error") {
        errorCount++;
      } else {
        warningCount++;
      }
      const src = opts.includeSource ? readLine?.(abs, d.line) : undefined;
      const line = src === undefined ? "" : oneLine(src, MAX_SOURCE_LINE);
      return {
        severity: d.severity,
        message: `${d.code ? d.code + ": " : ""}${oneLine(d.message, MAX_MESSAGE)}`,
        range: {
          start: { line: d.line, character: d.character },
          end: { line: d.endLine ?? d.line, character: d.endCharacter ?? d.character },
        },
        ...(line ? { sourceLine: line } : {}),
      };
    });
  }

  const parts = [
    `${errorCount} error${errorCount === 1 ? "" : "s"}, ${warningCount} warning${warningCount === 1 ? "" : "s"} in ${checked} file${checked === 1 ? "" : "s"}.`,
    "These are the editor's diagnostics, not a build. Lines and characters in range are 0-based.",
  ];
  if (omitted > 0) {
    parts.push(`${omitted} more not shown (at most ${MAX_TOOL_ITEMS_PER_FILE} per file and ${MAX_TOOL_ITEMS_TOTAL} in all).`);
  }
  return { diagnostics: { ...diagnostics }, errors: { ...errors }, message: parts.join(" ") };
}

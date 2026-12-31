// What the engine's `_kiro/tool/semantic_rename` request needs from this side:
// checking what the model sent, finding the symbol, checking what a rename would
// change, the text of the approval card and the answer. Pure: VS Code's rename
// provider and the editor are behind `RenameSource` (config.ts implements it).
// Everything in the request comes from the model, so it is validated and capped.

import { relative, resolve } from "path";
import { pathToFileURL } from "url";
import { isGeneratedPath } from "./diagnosticsContext";
import { inside } from "./editorContext";
import type { ApprovalRequest } from "./types";

export const MAX_RENAME_FILES = 50;
export const MAX_RENAME_EDITS = 500;
/** How many lines either side of the given one are searched for the symbol, as the engine's tool text promises. */
export const NEARBY_LINES = 5;
const MAX_NAME = 200;
const MAX_PATH = 1000;
const MAX_POSITION = 1_000_000;
/** Files listed on the approval card; the rest are counted. */
const CARD_FILES = 10;

export interface RenameRequest {
  /** Absolute path of the file that holds the symbol. */
  file: string;
  /** The path relative to the chat's folder, for messages. */
  relPath: string;
  line: number;
  character: number;
  oldName: string;
  newName: string;
}

export interface RenameFile {
  /** Absolute path. */
  file: string;
  edits: number;
}

/** What a rename would change, before anything is changed. `token` is the provider's own edit, kept for `apply`. */
export interface RenamePlan {
  files: RenameFile[];
  token: unknown;
}

export interface ChangedFile extends RenameFile {
  /** A copy of the file as it was, which the engine puts back if the user rejects the review. */
  copy: string;
}

/** What the engine side needs from the editor; the vscode side implements it (config.ts). */
export interface RenameSource {
  /** The setting is on. Read at each start of a chat. */
  enabled(): boolean;
  /** Ask the language server what renaming would change. Changes nothing. */
  plan(req: RenameRequest): Promise<RenamePlan | { error: string }>;
  /** Apply the plan and save the files, after making a copy of each. Refuses if a file changed since `plan`. */
  apply(plan: RenamePlan, req: RenameRequest): Promise<{ files: ChangedFile[]; warning?: string } | { error: string }>;
  /** The chat is closing: remove the copies. */
  release(): void;
}

export type ParsedRename = { ok: true; request: RenameRequest } | { ok: false; message: string };

// eslint-disable-next-line no-control-regex
const BAD_CHARS = /[\x00-\x20\x7f\x9b]/;

function integer(v: unknown): number | undefined {
  return typeof v === "number" && Number.isSafeInteger(v) && v >= 0 && v <= MAX_POSITION ? v : undefined;
}

function name(v: unknown): string | undefined {
  return typeof v === "string" && v.length > 0 && v.length <= MAX_NAME && !BAD_CHARS.test(v) ? v : undefined;
}

/** Check what the model sent. The messages are written for the model: they say what to fix. */
export function parseRenameRequest(params: unknown, cwd: string): ParsedRename {
  const p = (typeof params === "object" && params !== null ? params : {}) as Record<string, unknown>;
  const given = p.path;
  // eslint-disable-next-line no-control-regex
  if (typeof given !== "string" || !given.trim() || given.length > MAX_PATH || /[\x00-\x1f\x7f]/.test(given)) {
    return { ok: false, message: "The path is missing or not usable. Give the file's path relative to the workspace folder." };
  }
  const file = resolve(cwd, given);
  if (!inside(cwd, file)) {
    return { ok: false, message: "That file is not inside the workspace folder, so it can't be renamed through this tool." };
  }
  if (isGeneratedPath(file)) {
    return { ok: false, message: "That is build output or generated code. Rename the symbol in the source file instead." };
  }
  const line = integer(p.line);
  const character = integer(p.character);
  if (line === undefined || character === undefined) {
    return { ok: false, message: "line and character must be whole numbers, counted from 0." };
  }
  const oldName = name(p.oldName);
  const newName = name(p.newName);
  if (!oldName || !newName) {
    return { ok: false, message: "oldName and newName must each be one name without spaces." };
  }
  if (oldName === newName) {
    return { ok: false, message: "The new name is the same as the old one." };
  }
  return { ok: true, request: { file, relPath: relative(cwd, file), line, character, oldName, newName } };
}

const IDENT = /[\p{L}\p{N}_$]/u;

/** Where `name` starts in `text` as a whole word (not inside a longer identifier). */
function occurrences(text: string, wanted: string): number[] {
  const found: number[] = [];
  for (let at = text.indexOf(wanted); at >= 0; at = text.indexOf(wanted, at + 1)) {
    const before = at > 0 ? text[at - 1] : "";
    const after = text[at + wanted.length] ?? "";
    if (!(before && IDENT.test(before)) && !(after && IDENT.test(after))) {
      found.push(at);
    }
  }
  return found;
}

/**
 * The symbol named `oldName` at, or near, the given position. The model's line and
 * character are usually exact, but it may be a line or a few characters off, so the
 * nearest whole-word match is used: first on that line, then on the lines around it.
 */
export function findSymbol(
  lineAt: (n: number) => string | undefined,
  line: number,
  character: number,
  oldName: string
): { line: number; character: number } | undefined {
  for (let d = 0; d <= NEARBY_LINES; d++) {
    for (const n of d === 0 ? [line] : [line - d, line + d]) {
      const text = n >= 0 ? lineAt(n) : undefined;
      if (text === undefined) {
        continue;
      }
      const hits = occurrences(text, oldName);
      if (hits.length > 0) {
        const nearest = hits.reduce((best, at) => (Math.abs(at - character) < Math.abs(best - character) ? at : best));
        return { line: n, character: nearest };
      }
    }
  }
  return undefined;
}

/** A reason this rename must not go ahead, or undefined. Looks only at what the provider would change. */
export function checkRenamePlan(files: RenameFile[], cwd: string): string | undefined {
  if (files.length === 0) {
    return "The language server found nothing to rename.";
  }
  const edits = files.reduce((sum, f) => sum + f.edits, 0);
  if (files.length > MAX_RENAME_FILES || edits > MAX_RENAME_EDITS) {
    return `This rename would change ${files.length} files and ${edits} places, more than the limit of ${MAX_RENAME_FILES} files and ${MAX_RENAME_EDITS} places. Nothing was changed. Rename it in smaller steps or edit the files directly.`;
  }
  const outside = files.find((f) => !inside(cwd, f.file));
  if (outside) {
    return `This rename would also change ${relative(cwd, outside.file) || outside.file}, outside the workspace folder. Nothing was changed.`;
  }
  const generated = files.find((f) => isGeneratedPath(f.file));
  if (generated) {
    return `This rename would also change ${relative(cwd, generated.file)}, which is build output or generated code. Nothing was changed.`;
  }
  return undefined;
}

function plural(n: number, one: string): string {
  return `${n} ${one}${n === 1 ? "" : "s"}`;
}

/** The text of the approval card: what would change, with the files listed (the first ones). */
export function renameQuestion(req: RenameRequest, files: RenameFile[], cwd: string): string {
  const edits = files.reduce((sum, f) => sum + f.edits, 0);
  const shown = files.slice(0, CARD_FILES).map((f) => `  ${relative(cwd, f.file)} (${f.edits})`);
  const more = files.length > CARD_FILES ? [`  … and ${plural(files.length - CARD_FILES, "more file")}`] : [];
  return [`Rename ${req.oldName} to ${req.newName}`, `${plural(files.length, "file")}, ${plural(edits, "edit")}:`, ...shown, ...more].join("\n");
}

/** The approval card the extension makes itself (the engine sends none before this tool in Supervised mode). */
export function renameApproval(id: string, question: string): ApprovalRequest {
  return {
    toolCallId: id,
    question,
    tool: "Semantic Rename",
    options: [
      { optionId: "allow", name: "Allow", kind: "allow_once" },
      { optionId: "deny", name: "Deny", kind: "reject_once" },
    ],
  };
}

/** The engine's answer shape for a rename that did not happen (an error result, with the reason for the model). */
export function renameRefusal(message: string): { success: false; filesChanged: 0; editsApplied: 0; message: string } {
  return { success: false, filesChanged: 0, editsApplied: 0, message };
}

/** The engine's answer for a rename that was applied. `fileChanges` lets the engine put the files back if the user rejects the review. */
export function renameResult(
  req: RenameRequest,
  changed: ChangedFile[],
  cwd: string,
  warning?: string
): {
  success: true;
  filesChanged: number;
  editsApplied: number;
  message: string;
  fileChanges: Array<{ file: string; local: string; original: string }>;
} {
  const edits = changed.reduce((sum, f) => sum + f.edits, 0);
  return {
    success: true,
    filesChanged: changed.length,
    editsApplied: edits,
    message: `Renamed ${req.oldName} to ${req.newName} in ${plural(changed.length, "file")} (${plural(edits, "edit")}), saved.${warning ? ` ${warning}` : ""}`,
    fileChanges: changed.map((f) => ({ file: relative(cwd, f.file), local: pathToFileURL(f.file).href, original: pathToFileURL(f.copy).href })),
  };
}

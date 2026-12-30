// VS Code configuration and editor state. Imports vscode (extension-host only).

import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import * as vscode from "vscode";
import {
  buildDiagnosticsReport,
  DiagnosticSeverity,
  DiagnosticsInput,
  DiagnosticsSettings,
  DiagnosticsSource,
  RawDiagnostic,
} from "./diagnosticsContext";
import { backgroundAnalysisAdvice } from "./diagnosticsAdvice";
import { buildToolResponse } from "./diagnosticsTool";
import { EditorSnapshot, inside, insideReal, pathKey, pickEditorContext } from "./editorContext";
import { DIAGNOSTICS_SCOPES, DiagnosticsScope, ExtSettingChange, ExtSettings } from "./extSettings";
import { AutoKey, isAutoKey, parseAutoValue, resolveAuto } from "./folderDefaults";
import { findProjectFile } from "./lspCheck";
import { ChangedFile, findSymbol, RenamePlan, RenameRequest, RenameSource } from "./renameTool";
import { EngineSetting, InteractionMode } from "./types";

export interface RawConfig {
  cliPath: string;
  engine: EngineSetting;
  model: string;
  interactionMode: InteractionMode;
  autopilot: boolean;
  enterToSend: boolean;
  shareEditorContext: boolean;
  diagnosticsIncludeWarnings: boolean;
  diagnosticsIncludeSource: boolean;
  diagnosticsScope: DiagnosticsScope;
  diagnosticsSources: string[];
}

export function readConfig(): RawConfig {
  const c = vscode.workspace.getConfiguration("kiroChat");
  return {
    cliPath: c.get<string>("kiroCliPath", ""),
    engine: c.get<EngineSetting>("defaultEngine", "auto"),
    model: c.get<string>("defaultModel", "auto"),
    interactionMode: c.get<InteractionMode>("interactionMode", "persistent"),
    autopilot: c.get<boolean>("autopilot", false),
    enterToSend: c.get<boolean>("enterToSend", true),
    shareEditorContext: c.get<boolean>("shareEditorContext", false),
    diagnosticsIncludeWarnings: c.get<boolean>("diagnosticsIncludeWarnings", false),
    diagnosticsIncludeSource: c.get<boolean>("diagnosticsIncludeSource", true),
    diagnosticsScope: DIAGNOSTICS_SCOPES.find((s) => s === c.get<string>("diagnosticsScope", "workspace")) ?? "workspace",
    diagnosticsSources: c.get<unknown[]>("diagnosticsSources", []).filter((s): s is string => typeof s === "string"),
  };
}

// --- settings that default to on in C# folders (auto) ---

const projectCache = new Map<string, { at: number; file: string | undefined }>();
const PROJECT_CACHE_MS = 30_000;

/** The C# solution or project in `cwd` or up to three folders down (relative), cached briefly: it is asked per prompt. */
export function csharpProjectIn(cwd: string): string | undefined {
  const hit = projectCache.get(cwd);
  if (hit && Date.now() - hit.at < PROJECT_CACHE_MS) {
    return hit.file;
  }
  const file = findProjectFile((dir) => {
    try {
      return fs.readdirSync(dir, { withFileTypes: true }).map((e) => ({ name: e.name, isDir: e.isDirectory() }));
    } catch {
      return [];
    }
  }, cwd);
  projectCache.set(cwd, { at: Date.now(), file });
  return file;
}

/** The settings as they apply to `cwd`: a folder's own value wins over the user's (multi-root aware). */
function folderConfig(cwd: string): vscode.WorkspaceConfiguration {
  return vscode.workspace.getConfiguration("kiroChat", vscode.Uri.file(cwd));
}

/**
 * The C# project that makes `auto` on for a chat in `cwd`: only in an open folder (or inside one). A chat with
 * no folder runs in the home folder, and a project somewhere below it says nothing about this chat.
 */
export function autoCSharpProject(cwd: string): string | undefined {
  const open = (vscode.workspace.workspaceFolders ?? []).some((f) => pathKey(f.uri.fsPath) === pathKey(cwd) || inside(f.uri.fsPath, cwd));
  return open ? csharpProjectIn(cwd) : undefined;
}

/** Whether `kiroChat.<key>` (auto, on or off) is on for a chat in `cwd`. */
export function featureOn(key: AutoKey, cwd: string): boolean {
  const value = parseAutoValue(folderConfig(cwd).get<unknown>(key, "auto"));
  return resolveAuto(value, value === "auto" ? autoCSharpProject(cwd) !== undefined : false, vscode.workspace.isTrusted);
}

/** The settings that the Settings panel and /diagnostics change, as they apply to a chat in `cwd`. */
export function extSettings(cwd: string): ExtSettings {
  const c = readConfig();
  return {
    shareDiagnostics: featureOn("shareDiagnostics", cwd),
    diagnosticsIncludeWarnings: c.diagnosticsIncludeWarnings,
    diagnosticsIncludeSource: c.diagnosticsIncludeSource,
    diagnosticsScope: c.diagnosticsScope,
    semanticRename: featureOn("semanticRename", cwd),
    codeIntelligence: codeIntelligenceEnabled(cwd),
    csharpProject: autoCSharpProject(cwd),
  };
}

/**
 * Write one of those settings (the caller has checked the key and value). The auto settings are saved as
 * on or off for the chat's folder (its `.vscode/settings.json`), so a change in one folder does not turn
 * them on or off everywhere; outside any folder they go to the user's settings. The others go where the
 * value lives now: a workspace value would win over a user value and the change would not show.
 */
export async function writeExtSetting(change: ExtSettingChange, cwd: string): Promise<void> {
  if (isAutoKey(change.key)) {
    const folder = vscode.workspace.getWorkspaceFolder(vscode.Uri.file(cwd));
    const value = change.value ? "on" : "off";
    if (folder) {
      await vscode.workspace.getConfiguration("kiroChat", folder.uri).update(change.key, value, vscode.ConfigurationTarget.WorkspaceFolder);
    } else {
      await vscode.workspace.getConfiguration("kiroChat").update(change.key, value, vscode.ConfigurationTarget.Global);
    }
    return;
  }
  const config = vscode.workspace.getConfiguration("kiroChat");
  const target =
    config.inspect(change.key)?.workspaceValue !== undefined ? vscode.ConfigurationTarget.Workspace : vscode.ConfigurationTarget.Global;
  await config.update(change.key, change.value, target);
}

export function diagnosticsSettings(): DiagnosticsSettings {
  const c = readConfig();
  return { warnings: c.diagnosticsIncludeWarnings, includeSource: c.diagnosticsIncludeSource, sources: c.diagnosticsSources, scope: c.diagnosticsScope };
}

let lastActiveFile: string | undefined;

/** Remember the last text editor that was active (a chat tab itself is not one). */
export function trackActiveEditor(context: vscode.ExtensionContext): void {
  const take = (e: vscode.TextEditor | undefined): void => {
    if (e?.document.uri.scheme === "file") {
      lastActiveFile = e.document.uri.fsPath;
    }
  };
  take(vscode.window.activeTextEditor);
  context.subscriptions.push(vscode.window.onDidChangeActiveTextEditor(take));
}

function editorSnapshot(): EditorSnapshot {
  const open = vscode.window.tabGroups.all
    .flatMap((g) => g.tabs)
    .flatMap((t) => (t.input instanceof vscode.TabInputText && t.input.uri.scheme === "file" ? [t.input.uri.fsPath] : []));
  return { active: lastActiveFile && open.includes(lastActiveFile) ? lastActiveFile : undefined, open };
}

/** What to tell the engine about the editor for a chat in `cwd`; empty while the setting is off. */
export function editorContextFor(cwd: string): () => EditorSnapshot {
  return () => (readConfig().shareEditorContext ? pickEditorContext(editorSnapshot(), cwd) : { open: [] });
}


// --- diagnostics ---

// A function, not a table built at load time: the enum is only read when a prompt asks for diagnostics.
function severityOf(s: vscode.DiagnosticSeverity): DiagnosticSeverity {
  switch (s) {
    case vscode.DiagnosticSeverity.Error:
      return "error";
    case vscode.DiagnosticSeverity.Warning:
      return "warning";
    case vscode.DiagnosticSeverity.Information:
      return "info";
    default:
      return "hint";
  }
}

function codeText(code: vscode.Diagnostic["code"]): string | undefined {
  const v = typeof code === "object" && code !== null ? code.value : code;
  return v === undefined || v === "" ? undefined : String(v);
}

/** Largest file read from disk for a source line; bigger ones show no source line. */
const MAX_SOURCE_FILE_BYTES = 1_000_000;

/** Source lines for one report: from the open editor if the file is open, else from disk, each file read once. */
function sourceLineReader(cwd: string): (file: string, line: number) => string | undefined {
  const files = new Map<string, (line: number) => string | undefined>();
  const open = (file: string): ((line: number) => string | undefined) => {
    const doc = vscode.workspace.textDocuments.find((d) => d.uri.scheme === "file" && pathKey(d.uri.fsPath) === pathKey(file));
    if (doc) {
      return (n) => (n >= 0 && n < doc.lineCount ? doc.lineAt(n).text : undefined);
    }
    try {
      // A link inside the folder that points outside it must not make a file elsewhere readable.
      if (!insideReal(cwd, file, fs.realpathSync) || fs.statSync(file).size > MAX_SOURCE_FILE_BYTES) {
        return () => undefined;
      }
      const lines = fs.readFileSync(file, "utf8").split(/\r?\n/);
      return (n) => lines[n];
    } catch {
      return () => undefined;
    }
  };
  return (file, line) => {
    let read = files.get(file);
    if (!read) {
      read = open(file);
      files.set(file, read);
    }
    return read(line);
  };
}

/** Errors and warnings only. Roslyn publishes many info and hint diagnostics (unused usings, style) that are never sent, so drop them before anything is built from them. */
function reportable(list: readonly vscode.Diagnostic[]): vscode.Diagnostic[] {
  return list.filter((d) => d.severity === vscode.DiagnosticSeverity.Error || d.severity === vscode.DiagnosticSeverity.Warning);
}

/** Whether a file is still there. A file that is open but unsaved counts: it is not on disk yet. */
function fileExists(file: string): boolean {
  if (vscode.workspace.textDocuments.some((d) => d.uri.scheme === "file" && pathKey(d.uri.fsPath) === pathKey(file))) {
    return true;
  }
  try {
    fs.statSync(file);
    return true;
  } catch {
    return false;
  }
}

/** One of VS Code's diagnostics as a plain record. */
function rawDiagnostic(file: string, d: vscode.Diagnostic): RawDiagnostic {
  return {
    file,
    line: d.range.start.line,
    character: d.range.start.character,
    endLine: d.range.end.line,
    endCharacter: d.range.end.character,
    severity: severityOf(d.severity),
    message: d.message,
    source: d.source,
    code: codeText(d.code),
  };
}

/**
 * The diagnostics VS Code has, as plain records: every file for the `workspace`
 * scope (what the Problems panel lists), or only the open files for `open`.
 * Files outside `cwd` are left out here and again in the report.
 */
function diagnosticsInput(cwd: string, edited: string[], scope: DiagnosticsScope): DiagnosticsInput {
  const open = editorSnapshot().open;
  const diagnostics: RawDiagnostic[] =
    scope === "workspace"
      ? vscode.languages
          .getDiagnostics()
          .flatMap(([uri, list]) => (uri.scheme === "file" && inside(cwd, uri.fsPath) ? reportable(list).map((d) => rawDiagnostic(uri.fsPath, d)) : []))
      : [...new Set(open)]
          .filter((f) => inside(cwd, f))
          .flatMap((file) => reportable(vscode.languages.getDiagnostics(vscode.Uri.file(file))).map((d) => rawDiagnostic(file, d)));
  return { diagnostics, open, edited, exists: fileExists };
}

/** What a chat in `cwd` tells the engine about the editor's diagnostics. */
export function diagnosticsSourceFor(cwd: string): DiagnosticsSource {
  return {
    enabled: () => featureOn("shareDiagnostics", cwd),
    report: (edited) => buildDiagnosticsReport(diagnosticsInput(cwd, edited, diagnosticsSettings().scope), diagnosticsSettings(), cwd, sourceLineReader(cwd)),
    forFiles: (paths) => {
      const settings = diagnosticsSettings();
      return buildToolResponse(
        paths,
        cwd,
        { includeSource: settings.includeSource, sources: settings.sources },
        (file) => vscode.languages.getDiagnostics(vscode.Uri.file(file)).map((d) => rawDiagnostic(file, d)),
        sourceLineReader(cwd)
      );
    },
    onChange: (listener) => vscode.languages.onDidChangeDiagnostics((e) => listener(e.uris.filter((u) => u.scheme === "file").map((u) => u.fsPath))),
  };
}

/** What the next prompt would carry (for `/diagnostics`), ignoring the on/off setting. */
export function diagnosticsPreview(cwd: string, edited: string[]): string | undefined {
  return buildDiagnosticsReport(diagnosticsInput(cwd, edited, diagnosticsSettings().scope), diagnosticsSettings(), cwd, sourceLineReader(cwd)).text;
}

const HIDE_ADVICE_KEY = "kiroChat.hideBackgroundAnalysisAdvice";
let advised = false;

/**
 * With diagnostics on and the C# extension analyzing only open files, say
 * once per window what to change (and offer to open the settings). The
 * extension never changes those settings itself.
 */
export function adviseBackgroundAnalysis(context: vscode.ExtensionContext, cwd: string | undefined): void {
  if (advised || !cwd || !featureOn("shareDiagnostics", cwd) || context.globalState.get<boolean>(HIDE_ADVICE_KEY)) {
    return;
  }
  const dotnet = vscode.workspace.getConfiguration("dotnet");
  const message = backgroundAnalysisAdvice({
    analyzer: dotnet.get<string>("backgroundAnalysis.analyzerDiagnosticsScope"),
    compiler: dotnet.get<string>("backgroundAnalysis.compilerDiagnosticsScope"),
  });
  if (!message) {
    return;
  }
  advised = true;
  void vscode.window.showInformationMessage(message, "Open settings", "Don't show again").then((pick) => {
    if (pick === "Open settings") {
      void vscode.commands.executeCommand("workbench.action.openSettings", "dotnet.backgroundAnalysis");
    } else if (pick === "Don't show again") {
      void context.globalState.update(HIDE_ADVICE_KEY, true);
    }
  });
}

// --- semantic rename ---

/** Where the copies of renamed files go (the engine reads them to put the files back if the user rejects the review). */
const RENAME_COPIES = path.join(os.tmpdir(), "kiro-chat-rename");

/** Copies from earlier runs that nobody removed (a window that crashed): remove the ones over a day old. */
export function cleanStaleRenameCopies(): void {
  try {
    for (const name of fs.readdirSync(RENAME_COPIES)) {
      const dir = path.join(RENAME_COPIES, name);
      if (Date.now() - fs.statSync(dir).mtimeMs > 24 * 3600 * 1000) {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    }
  } catch {
    // Nothing there yet, or already gone.
  }
}

/**
 * Whether the engine's Code Intelligence tool is turned on for a new chat. Not in an untrusted folder: the
 * engine runs the commands that `.kiro/settings/lsp.json` names, and that file comes with the folder.
 */
export function codeIntelligenceEnabled(cwd: string): boolean {
  return featureOn("codeIntelligence", cwd) && vscode.workspace.isTrusted;
}

let csharpLauncherDir: string | undefined;

/** The folder with Kiro Chat's `kiro-roslyn` launcher; extension.ts sets it when the C# extension's Roslyn is there. */
export function setCSharpLauncherDir(dir: string | undefined): void {
  csharpLauncherDir = dir;
}

/**
 * Folders put first on the engine's PATH for a chat in `cwd`: the launcher, so `kiro-roslyn` in lsp.json is
 * found. Only with Code intelligence on, since nothing else uses it.
 */
export function enginePathFirst(cwd: string): string[] {
  return csharpLauncherDir && codeIntelligenceEnabled(cwd) ? [csharpLauncherDir] : [];
}

/** Renaming through VS Code's rename provider (the language server, for example Roslyn), for a chat in `cwd`. */
export function renameSourceFor(cwd: string): RenameSource {
  const made: string[] = [];
  return {
    enabled: () => featureOn("semanticRename", cwd),

    plan: async (req: RenameRequest): Promise<RenamePlan | { error: string }> => {
      let doc: vscode.TextDocument;
      try {
        doc = await vscode.workspace.openTextDocument(vscode.Uri.file(req.file));
      } catch {
        return { error: `Could not open ${req.relPath}.` };
      }
      if (doc.isDirty) {
        return { error: `${req.relPath} has unsaved changes in VS Code. Save or revert it, then ask again. Nothing was changed.` };
      }
      const at = findSymbol((n) => (n < doc.lineCount ? doc.lineAt(n).text : undefined), req.line, req.character, req.oldName);
      if (!at) {
        return { error: `Could not find "${req.oldName}" near line ${req.line + 1} of ${req.relPath}. Check the position and the name.` };
      }
      let edit: vscode.WorkspaceEdit | undefined;
      try {
        edit = await vscode.commands.executeCommand<vscode.WorkspaceEdit | undefined>(
          "vscode.executeDocumentRenameProvider",
          vscode.Uri.file(req.file),
          new vscode.Position(at.line, at.character),
          req.newName
        );
      } catch (err) {
        return { error: `The language server can't rename this: ${err instanceof Error ? err.message : String(err)}` };
      }
      if (!edit) {
        return { error: "No language server can rename this symbol. For C#, check that the C# extension has finished loading the project." };
      }
      const entries = edit.entries();
      if (entries.some(([uri]) => uri.scheme !== "file")) {
        return { error: "This rename would change something that is not a file on disk, so it was not done." };
      }
      const files = entries.map(([uri, edits]) => ({ file: uri.fsPath, edits: edits.length }));
      const before = new Map<string, string>();
      for (const f of files) {
        if (!insideReal(cwd, f.file, fs.realpathSync)) {
          return { error: `This rename would also change ${path.relative(cwd, f.file) || f.file}, outside the workspace folder. Nothing was changed.` };
        }
        const other = await vscode.workspace.openTextDocument(vscode.Uri.file(f.file));
        if (other.isDirty) {
          return { error: `${path.relative(cwd, f.file)} has unsaved changes in VS Code. Save or revert it, then ask again. Nothing was changed.` };
        }
        before.set(f.file, other.getText());
      }
      return { files, token: { edit, before } };
    },

    apply: async (plan: RenamePlan, req: RenameRequest): Promise<{ files: ChangedFile[]; warning?: string } | { error: string }> => {
      const { edit, before } = plan.token as { edit: vscode.WorkspaceEdit; before: Map<string, string> };
      // The card may have waited a while: the files must be as they were when the rename was worked out.
      for (const [file, text] of before) {
        const doc = await vscode.workspace.openTextDocument(vscode.Uri.file(file));
        if (doc.isDirty || doc.getText() !== text) {
          return { error: `${path.relative(cwd, file)} changed while waiting. Nothing was changed. Ask for the rename again.` };
        }
      }
      // A copy of each file as it is on disk: the engine puts it back if the user rejects the review.
      fs.mkdirSync(RENAME_COPIES, { recursive: true });
      const dir = fs.mkdtempSync(path.join(RENAME_COPIES, "r-"));
      made.push(dir);
      const changed: ChangedFile[] = [];
      let n = 0;
      for (const f of plan.files) {
        const copy = path.join(dir, `${n++}-${path.basename(f.file)}`);
        fs.copyFileSync(f.file, copy);
        changed.push({ ...f, copy });
      }
      if (!(await vscode.workspace.applyEdit(edit))) {
        return { error: `VS Code could not apply the rename of ${req.oldName}. Nothing was changed.` };
      }
      // Saved, so the files on disk are the renamed ones and the engine's undo (it writes the copies back) meets clean documents.
      const unsaved: string[] = [];
      for (const f of changed) {
        const doc = await vscode.workspace.openTextDocument(vscode.Uri.file(f.file));
        if (doc.isDirty && !(await doc.save())) {
          unsaved.push(path.relative(cwd, f.file));
        }
      }
      return {
        files: changed,
        ...(unsaved.length ? { warning: `VS Code could not save ${unsaved.join(", ")}: the rename is in the editor but not on disk. Save it or undo it.` } : {}),
      };
    },

    release: () => {
      for (const dir of made.splice(0)) {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    },
  };
}

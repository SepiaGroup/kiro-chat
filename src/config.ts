// VS Code configuration and editor state. Imports vscode (extension-host only).

import * as fs from "fs";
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
import { EngineSetting, InteractionMode } from "./types";

export interface RawConfig {
  cliPath: string;
  engine: EngineSetting;
  model: string;
  interactionMode: InteractionMode;
  autopilot: boolean;
  enterToSend: boolean;
  shareEditorContext: boolean;
  shareDiagnostics: boolean;
  diagnosticsIncludeWarnings: boolean;
  diagnosticsIncludeSource: boolean;
  diagnosticsScope: DiagnosticsScope;
  diagnosticsSources: string[];
  diagnosticsAgentHint: boolean;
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
    shareDiagnostics: c.get<boolean>("shareDiagnostics", false),
    diagnosticsIncludeWarnings: c.get<boolean>("diagnosticsIncludeWarnings", false),
    diagnosticsIncludeSource: c.get<boolean>("diagnosticsIncludeSource", true),
    diagnosticsScope: DIAGNOSTICS_SCOPES.find((s) => s === c.get<string>("diagnosticsScope", "workspace")) ?? "workspace",
    diagnosticsAgentHint: c.get<boolean>("diagnosticsAgentHint", true),
    diagnosticsSources: c.get<unknown[]>("diagnosticsSources", []).filter((s): s is string => typeof s === "string"),
  };
}

/** The settings that the Settings panel and /diagnostics change. */
export function extSettings(): ExtSettings {
  const c = readConfig();
  return {
    shareDiagnostics: c.shareDiagnostics,
    diagnosticsIncludeWarnings: c.diagnosticsIncludeWarnings,
    diagnosticsIncludeSource: c.diagnosticsIncludeSource,
    diagnosticsScope: c.diagnosticsScope,
  };
}

/** Write one of those settings to the user's settings (the caller has checked the key and value). */
export async function writeExtSetting(change: ExtSettingChange): Promise<void> {
  const config = vscode.workspace.getConfiguration("kiroChat");
  // Where the value lives now: a workspace value would win over a user value and the change would not show.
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
    enabled: () => readConfig().shareDiagnostics,
    agentHint: () => readConfig().diagnosticsAgentHint,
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
export function adviseBackgroundAnalysis(context: vscode.ExtensionContext): void {
  if (advised || !readConfig().shareDiagnostics || context.globalState.get<boolean>(HIDE_ADVICE_KEY)) {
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

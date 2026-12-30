// Extension entry point.

import { execFile } from "child_process";
import * as fs from "fs";
import * as path from "path";
import * as vscode from "vscode";
import { fsListDir } from "./fsListDir";
import { ChatViewProvider } from "./chatViewProvider";
import {
  adviseBackgroundAnalysis,
  cleanStaleRenameCopies,
  codeIntelligenceEnabled,
  featureOn,
  setCSharpLauncherDir,
  trackActiveEditor,
  writeExtSetting,
} from "./config";
import { csharpPreset, planLspWrite } from "./lspConfig";
import { STEERING_RELATIVE, steeringText } from "./steeringFile";
import { LSP_JSON_RELATIVE, planCSharpSetup } from "./csharpSetupPlan";
import { checkCSharpSetup, csharpSetupNotice, DOTNET_DOWNLOAD_URL, type CommandResult } from "./lspCheck";
import {
  buildGateConfig,
  CSHARP_EXTENSION_ID,
  LAUNCHER_COMMAND,
  launcherFile,
  MIN_CSHARP_EXTENSION_VERSION,
  parseGateConfig,
  roslynServerPath,
  runtimeVersionFrom,
  versionAtLeast,
} from "./roslynLauncher";
import { RemoteController } from "./remote/remoteController";
import { shortcutLabel } from "./shortcut";
import { TerminalChat } from "./terminal/terminalChat";
import { TerminalChats } from "./terminal/terminalRemote";

/** The lsp.json entry for this machine (Windows runs the launcher through cmd). */
const CSHARP_PRESET = csharpPreset(process.platform === "win32");

export function activate(context: vscode.ExtensionContext): void {
  // `log: true` also persists the channel to the extension's log folder, which
  // makes field diagnostics (e.g. drag-and-drop) readable after the fact.
  const output = vscode.window.createOutputChannel("Kiro Chat", { log: true });
  context.subscriptions.push(output);
  trackActiveEditor(context);
  cleanStaleRenameCopies();
  const provider = new ChatViewProvider(context, output);
  let reloadAdvised = false;

  // The folder the chats run in: every chat tab and terminal chat runs in the window's first folder
  // (`workspaceCwd` in chatSession.ts, `cwd` in terminalChat.ts), so that is the folder the advice checks.
  const chatFolder = (): string | undefined => vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;

  // Diagnostics for closed files need the C# extension to analyze the whole solution; say so once.
  adviseBackgroundAnalysis(context, chatFolder());
  // The engine's C# server is the C# extension's Roslyn behind Kiro Chat's gate; its path changes with each
  // C# extension update, so the launcher is written now and again when extensions change.
  prepareCSharpLauncher(context, output);
  context.subscriptions.push(vscode.extensions.onDidChange(() => prepareCSharpLauncher(context, output)));
  void adviseCSharpSetup(output, false);
  context.subscriptions.push(
    vscode.workspace.onDidChangeConfiguration((e) => {
      const folder = chatFolder();
      if (e.affectsConfiguration("kiroChat.shareDiagnostics")) {
        adviseBackgroundAnalysis(context, folder);
      }
      // The engine is told at the start of a chat which tools it may use (Get Diagnostics, Semantic Rename), so a
      // chat that is already open gets one after a reload (tabs and the side bar chat reopen their session).
      // Said once per window: toggling a setting again changes nothing about the open chats.
      const turnedOn = (key: "shareDiagnostics" | "semanticRename" | "codeIntelligence"): boolean =>
        !!folder && e.affectsConfiguration(`kiroChat.${key}`) && featureOn(key, folder);
      const toolTurnedOn = turnedOn("shareDiagnostics") || turnedOn("semanticRename") || turnedOn("codeIntelligence");
      if (e.affectsConfiguration("kiroChat.codeIntelligence")) {
        void adviseCSharpSetup(output, true);
      }
      if (toolTurnedOn && provider.chats().length > 0 && !reloadAdvised) {
        reloadAdvised = true;
        void vscode.window
          .showInformationMessage(
            "A tool for the agent is on (Get Diagnostics, Semantic Rename or Code Intelligence). New chats have it now. Chat tabs and the side bar chat that are already open get it after a window reload, which reopens their session. Terminal chats are not reopened by a reload: start a new one.",
            "Reload Window"
          )
          .then((pick) => (pick ? vscode.commands.executeCommand("workbench.action.reloadWindow") : undefined));
      }
      if (e.affectsConfiguration("kiroChat")) {
        provider.pushExtSettings();
      }
    })
  );
  context.subscriptions.push(
    vscode.window.registerWebviewViewProvider(
      ChatViewProvider.viewType,
      provider,
      { webviewOptions: { retainContextWhenHidden: true } }
    )
  );
  context.subscriptions.push({ dispose: () => provider.dispose() });

  // Bring an open chat editor tab back after a window reload.
  context.subscriptions.push(
    vscode.window.registerWebviewPanelSerializer(ChatViewProvider.editorViewType, {
      deserializeWebviewPanel: async (panel: vscode.WebviewPanel, state: unknown) => {
        provider.adoptEditorPanel(panel, state as { sessionId?: string } | undefined);
      },
    })
  );

  const terminals = registerTerminalChat(context, output);

  const remote = new RemoteController(context, output, provider, terminals);
  context.subscriptions.push(
    remote,
    provider.setRemoteAccess(remote, remote.onDidChange),
    vscode.commands.registerCommand("kiroChat.startRemoteAccess", () => remote.start(true)),
    vscode.commands.registerCommand("kiroChat.stopRemoteAccess", () => remote.stop()),
    vscode.commands.registerCommand("kiroChat.showRemoteLink", () => remote.showLink()),
    vscode.commands.registerCommand("kiroChat.removeRemoteDevice", () => remote.removeDevice()),
    vscode.commands.registerCommand("kiroChat.remoteMenu", () => remote.menu())
  );
  void remote.startIfWanted();

  const openInPanel = async () => {
    await vscode.commands.executeCommand("kiroChat.chatView.focus");
  };
  // Open wherever the user prefers (kiroChat.openIn).
  const reveal = async () => {
    const where = vscode.workspace.getConfiguration("kiroChat").get<string>("openIn", "editor");
    if (where === "panel") {
      await openInPanel();
    } else {
      provider.openInEditor();
    }
  };

  // Always-visible entry point (the view itself can live in the panel or a
  // side bar, and may be closed, so this guarantees a way to reopen it).
  const statusItem = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 100);
  statusItem.text = "$(comment-discussion) Kiro Chat";
  const shortcut = shortcutLabel(context.extension.packageJSON?.contributes?.keybindings, "kiroChat.open");
  statusItem.tooltip = shortcut ? `Open Kiro Chat (${shortcut})` : "Open Kiro Chat";
  statusItem.command = "kiroChat.open";
  statusItem.show();
  context.subscriptions.push(statusItem);

  context.subscriptions.push(
    vscode.commands.registerCommand("kiroChat.open", reveal),
    vscode.commands.registerCommand("kiroChat.openInEditor", () => provider.openInEditor()),
    vscode.commands.registerCommand("kiroChat.newChatTab", () => provider.newTab()),
    vscode.commands.registerCommand("kiroChat.openInPanel", openInPanel),
    vscode.commands.registerCommand("kiroChat.newSession", async () => {
      await reveal();
      await provider.confirmNewSession();
    }),
    vscode.commands.registerCommand("kiroChat.resumeSession", async () => {
      await reveal();
      provider.openResumePanel();
    }),
    vscode.commands.registerCommand("kiroChat.restart", async () => {
      await provider.confirmRestart();
    }),
    // From a tab's context menu VS Code passes the tab's place: (resource, { groupId, editorIndex }).
    vscode.commands.registerCommand("kiroChat.renameChat", (_resource?: unknown, tab?: { editorIndex?: unknown }) =>
      provider.renameChat(typeof tab?.editorIndex === "number" ? tab.editorIndex : undefined)
    ),
    vscode.commands.registerCommand("kiroChat.setUpCSharpLsp", () => setUpCSharpLsp(output)),
    vscode.commands.registerCommand("kiroChat.login", async () => {
      await reveal();
      await provider.login();
    }),
    vscode.commands.registerCommand("kiroChat.attach", async () => {
      await reveal();
      await provider.pickAttachment();
    })
  );
}

export function deactivate(): void {
  // Subscriptions dispose automatically.
}

/**
 * Text-mode chats in the Terminal panel: a "Kiro Chat" terminal profile (shows
 * in the terminal "+" dropdown) and a command. Each terminal is independent.
 */
function registerTerminalChat(context: vscode.ExtensionContext, output: vscode.OutputChannel): TerminalChats {
  const terminals = new TerminalChats();
  let count = 0;
  const makeOptions = (initialPrompt?: string): vscode.ExtensionTerminalOptions => {
    count++;
    const name = count === 1 ? "Kiro Chat" : `Kiro Chat ${count}`;
    return {
      name,
      pty: new TerminalChat(output, name, { initialPrompt, spawn: openChat, remote: terminals }),
      iconPath: new vscode.ThemeIcon("comment-discussion"),
    };
  };
  // A new chat terminal in the panel (optionally starting with a task, for /spawn).
  function openChat(initialPrompt?: string): void {
    const terminal = vscode.window.createTerminal({
      ...makeOptions(initialPrompt),
      location: vscode.TerminalLocation.Panel,
    });
    terminal.show();
  }

  context.subscriptions.push(
    vscode.window.registerTerminalProfileProvider("kiroChat.terminal", {
      provideTerminalProfile: () => new vscode.TerminalProfile(makeOptions()),
    }),
    vscode.commands.registerCommand("kiroChat.newTerminalChat", () => openChat())
  );

  // Context key so Shift+Enter (→ newline) only applies to our terminals.
  const isChat = (t: vscode.Terminal | undefined): boolean =>
    !!t && (t.creationOptions as vscode.ExtensionTerminalOptions).pty instanceof TerminalChat;
  const update = (t: vscode.Terminal | undefined): void => {
    void vscode.commands.executeCommand("setContext", "kiroChat.terminalChatFocused", isChat(t));
  };
  update(vscode.window.activeTerminal);
  context.subscriptions.push(vscode.window.onDidChangeActiveTerminal(update));
  return terminals;
}

/** Runs a program (no shell) and never throws; a program that is missing or slow gives `ok: false`. */
function runProgram(command: string, args: string[], env?: Record<string, string>): Promise<CommandResult> {
  return new Promise((resolve) => {
    // The extension host runs with ELECTRON_RUN_AS_NODE; the gate removes it for Roslyn, so the check does too.
    const base = { ...process.env };
    delete base.ELECTRON_RUN_AS_NODE;
    execFile(command, args, { timeout: 20000, windowsHide: true, env: { ...base, ...env } }, (err, stdout, stderr) => {
      resolve({ ok: !err, output: `${stdout}${stderr}` });
    });
  });
}

/** The installed C# extension, as the check wants it. */
function csharpExtension(): { version: string; path: string } | undefined {
  const ext = vscode.extensions.getExtension(CSHARP_EXTENSION_ID);
  const version = ext?.packageJSON?.version;
  return ext && typeof version === "string" ? { version, path: ext.extensionPath } : undefined;
}

function withTimeout<T>(p: Thenable<T>, ms: number): Promise<T | undefined> {
  return Promise.race([Promise.resolve(p), new Promise<undefined>((r) => setTimeout(() => r(undefined), ms))]);
}

/**
 * The `dotnet` the C# extension runs its own Roslyn with, asked from the .NET Install Tool the same way
 * (`dotnet.findPath`, then the runtime it installed for the C# extension). Neither installs anything.
 * Undefined when the tool is not there or finds nothing: Roslyn then looks for .NET itself.
 */
async function findDotnet(extensionPath: string, requester: string): Promise<string | undefined> {
  const commands = await vscode.commands.getCommands(true);
  let runtime: string | undefined;
  try {
    runtime = runtimeVersionFrom(
      fs.readFileSync(path.join(extensionPath, ".roslyn", "Microsoft.CodeAnalysis.LanguageServer.runtimeconfig.json"), "utf8")
    );
  } catch {
    runtime = undefined;
  }
  const ask = async (command: string, arg: unknown): Promise<string | undefined> => {
    if (!commands.includes(command)) {
      return undefined;
    }
    try {
      const r = await withTimeout(vscode.commands.executeCommand<{ dotnetPath?: unknown } | undefined>(command, arg), 15000);
      return typeof r?.dotnetPath === "string" && fs.existsSync(r.dotnetPath) ? r.dotnetPath : undefined;
    } catch {
      return undefined;
    }
  };
  const version = runtime ?? "10.0.0";
  return (
    (await ask("dotnet.findPath", {
      acquireContext: { version, requestingExtensionId: requester, architecture: process.arch, mode: "runtime" },
      versionSpecRequirement: "greater_than_or_equal",
      rejectPreviews: true,
    })) ??
    (await ask("dotnet.acquireStatus", { version: version.split(".").slice(0, 2).join("."), requestingExtensionId: CSHARP_EXTENSION_ID, mode: "runtime" }))
  );
}

let dotnetLookup: Promise<string | undefined> = Promise.resolve(undefined);
let launcherRun = 0;
/** What the launcher was last written for; an extension change that leaves it the same rewrites nothing. */
let launcherKey: string | undefined;

/**
 * Write a file whole or not at all: a gate starting while the config is rewritten must never read half of it.
 * Rename over the old file; if that fails (on Windows a file in use can't be replaced), write it in place.
 */
function writeAtomic(file: string, text: string, mode?: number): void {
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, text, mode === undefined ? undefined : { mode });
  try {
    fs.renameSync(tmp, file);
  } catch {
    fs.rmSync(tmp, { force: true });
    fs.writeFileSync(file, text, mode === undefined ? undefined : { mode });
  }
}

/**
 * Writes the `kiro-roslyn` launcher and the gate's config into Kiro Chat's storage and tells the chats to put
 * that folder first on the engine's PATH. Without a usable C# extension there is no launcher, and lsp.json's
 * `kiro-roslyn` then gives the engine's "not installed" answer (no hang). Runs at activation and on every
 * extension change; it does nothing when the C# extension, Roslyn and Kiro Chat's paths are unchanged.
 */
function prepareCSharpLauncher(context: vscode.ExtensionContext, output: vscode.OutputChannel): void {
  const windows = process.platform === "win32";
  const ext = csharpExtension();
  const server = ext && versionAtLeast(ext.version, MIN_CSHARP_EXTENSION_VERSION) ? roslynServerPath(ext.path, windows, fs.existsSync) : undefined;
  const gate = context.asAbsolutePath(path.join("dist", "roslynGate.js"));
  const key = JSON.stringify([ext?.version, ext?.path, server, process.execPath, gate]);
  if (key === launcherKey) {
    return;
  }
  launcherKey = key;
  const run = ++launcherRun;
  if (!ext || !server) {
    setCSharpLauncherDir(undefined);
    dotnetLookup = Promise.resolve(undefined);
    return;
  }
  const storage = context.globalStorageUri.fsPath;
  const dir = path.join(storage, "bin");
  if (dir.includes(path.delimiter)) {
    // The engine's PATH would split it in two, so the launcher could not be found.
    output.appendLine(`[lsp] cannot use the C# launcher: its folder has a "${path.delimiter}" in its path (${dir}).`);
    setCSharpLauncherDir(undefined);
    dotnetLookup = Promise.resolve(undefined);
    return;
  }
  const configFile = path.join(storage, "roslyn-gate.json");
  const launcher = launcherFile(windows, { node: process.execPath, gate, config: configFile });
  if (!launcher) {
    output.appendLine(`[lsp] cannot write the C# launcher: a path has a character the ${windows ? "cmd" : "shell"} script cannot quote (${storage}).`);
    setCSharpLauncherDir(undefined);
    dotnetLookup = Promise.resolve(undefined);
    return;
  }
  // Until the .NET lookup answers, keep the `dotnet` of the last config for the same Roslyn, so a chat that
  // starts meanwhile gets the same DOTNET_ROOT as before. Only the very first run has none for a moment;
  // Roslyn then finds .NET itself, as it does when the .NET Install Tool finds none.
  let previous: string | undefined;
  try {
    const old = parseGateConfig(fs.readFileSync(configFile, "utf8"));
    previous = old?.server === server && old.dotnet && fs.existsSync(old.dotnet) ? old.dotnet : undefined;
  } catch {
    previous = undefined;
  }
  const writeConfig = (dotnet: string | undefined): void => {
    writeAtomic(configFile, buildGateConfig(dotnet ? { server, dotnet } : { server }));
  };
  try {
    fs.mkdirSync(dir, { recursive: true });
    writeConfig(previous);
    const file = path.join(dir, launcher.name);
    writeAtomic(file, launcher.text, 0o755);
    fs.chmodSync(file, 0o755);
  } catch (err) {
    output.appendLine(`[lsp] cannot write the C# launcher (${err instanceof Error ? err.message : String(err)}).`);
    setCSharpLauncherDir(undefined);
    launcherKey = undefined;
    return;
  }
  setCSharpLauncherDir(dir);
  output.appendLine(`[lsp] C# launcher ready: ${path.join(dir, launcher.name)} runs ${server}`);
  dotnetLookup = findDotnet(ext.path, context.extension.id).then((dotnet) => {
    if (run !== launcherRun) {
      return dotnet;
    }
    if (dotnet !== previous) {
      try {
        writeConfig(dotnet);
      } catch {
        // The config written above stays.
      }
    }
    output.appendLine(dotnet ? `[lsp] Roslyn uses .NET from ${dotnet}` : "[lsp] The .NET Install Tool found no .NET; Roslyn looks for it itself.");
    return dotnet;
  });
}

async function runCSharpCheck(root: string): ReturnType<typeof checkCSharpSetup> {
  return checkCSharpSetup({
    run: runProgram,
    listDir: fsListDir,
    fileExists: (file) => fs.existsSync(file),
    csharpExtension: csharpExtension(),
    dotnet: await dotnetLookup,
    folder: root,
    windows: process.platform === "win32",
  });
}

function readLspJson(root: string): string | undefined {
  try {
    return fs.readFileSync(path.join(root, ".kiro", "settings", "lsp.json"), "utf8");
  } catch {
    return undefined;
  }
}

/**
 * With Code intelligence on in a C# folder that is not set up for it, warn once per window with a Set Up
 * button. `justTurnedOn`: the user just changed the setting, so also say when it is ready, or why it stays
 * off in an untrusted folder. A folder without C# gets no message (the ⚙ panel notes it).
 */
let csharpAdvised = false;
async function adviseCSharpSetup(output: vscode.OutputChannel, justTurnedOn: boolean): Promise<void> {
  // The chats' folder (see `chatFolder` in activate): a C# project in a later folder of a multi-root window is
  // not where any chat runs.
  const root = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
  if (!root || (csharpAdvised && !justTurnedOn)) {
    return;
  }
  if (!vscode.workspace.isTrusted) {
    if (justTurnedOn && featureOn("codeIntelligence", root)) {
      void vscode.window.showWarningMessage("Code intelligence stays off in an untrusted folder. Trust the folder to use it.");
    }
    return;
  }
  if (!codeIntelligenceEnabled(root)) {
    return;
  }
  const check = await runCSharpCheck(root);
  if (!check.items.find((i) => i.id === "project")?.ok) {
    return;
  }
  const notice = csharpSetupNotice(check, planLspWrite(readLspJson(root), CSHARP_PRESET), fs.existsSync(path.join(root, STEERING_RELATIVE)));
  if (!notice) {
    if (justTurnedOn) {
      void vscode.window.showInformationMessage("Code intelligence is on and the C# language server is set up. New chats use it.");
    }
    return;
  }
  if (csharpAdvised && !justTurnedOn) {
    return;
  }
  csharpAdvised = true;
  output.appendLine(`[lsp setup] ${notice}`);
  if (await vscode.window.showWarningMessage(notice, "Set Up C# Language Server")) {
    await vscode.commands.executeCommand("kiroChat.setUpCSharpLsp");
  }
}

/**
 * "Kiro Chat: Set Up C# Language Server". Checks what the engine's C# language server needs (the C# extension
 * with its Roslyn, the .NET SDK, a solution), says what is missing, and when all is there offers to write
 * `.kiro/settings/lsp.json`, the steering file (`steeringFile.ts`) and to turn on Code Intelligence. It installs
 * nothing by itself, changes lsp.json only to add C#, and never replaces an existing steering file.
 */
async function setUpCSharpLsp(output: vscode.OutputChannel): Promise<void> {
  const folders = vscode.workspace.workspaceFolders ?? [];
  if (folders.length === 0) {
    void vscode.window.showWarningMessage("Open the folder that holds your C# solution first.");
    return;
  }
  if (!vscode.workspace.isTrusted) {
    void vscode.window.showWarningMessage("Trust this folder first. The engine starts the language server that .kiro/settings/lsp.json names.");
    return;
  }
  const folder =
    folders.length === 1
      ? folders[0]
      : await vscode.window.showWorkspaceFolderPick({ placeHolder: "Folder to set up the C# language server for" });
  if (!folder) {
    return;
  }
  const root = folder.uri.fsPath;

  const result = await vscode.window.withProgress(
    { location: vscode.ProgressLocation.Notification, title: "Checking for the C# language server…" },
    () => runCSharpCheck(root)
  );
  for (const item of result.items) {
    output.appendLine(`[lsp setup] ${item.ok ? "ok     " : "MISSING"} ${item.id}: ${item.detail}`);
  }

  const missing = result.items.find((i) => !i.ok);
  if (missing) {
    const action =
      missing.id === "csharp-extension"
        ? "Show C# Extension"
        : missing.id === "dotnet"
          ? "Open Download Page"
          : missing.id === "roslyn"
            ? "Show Output"
            : undefined;
    const pick = await vscode.window.showWarningMessage(missing.detail, ...(action ? [action] : []));
    if (pick === "Show C# Extension") {
      void vscode.commands.executeCommand("workbench.extensions.action.showExtensionsWithIds", [CSHARP_EXTENSION_ID]);
    } else if (pick === "Open Download Page") {
      void vscode.env.openExternal(vscode.Uri.parse(DOTNET_DOWNLOAD_URL));
    } else if (pick === "Show Output") {
      output.show();
    }
    return;
  }

  const file = path.join(root, ...LSP_JSON_RELATIVE.split("/"));
  const steeringFile = path.join(root, STEERING_RELATIVE);
  const setup = planCSharpSetup({
    folderName: folder.name,
    lsp: planLspWrite(readLspJson(root), CSHARP_PRESET),
    command: LAUNCHER_COMMAND,
    steeringRelative: STEERING_RELATIVE.split(path.sep).join("/"),
    steeringPresent: fs.existsSync(steeringFile),
    steeringText: steeringText(),
  });
  if (setup.question) {
    const ok = await vscode.window.showWarningMessage(
      setup.question.title,
      { modal: true, detail: setup.question.lines.map((l) => `• ${l}`).join("\n\n") },
      "Set Up"
    );
    if (ok !== "Set Up") {
      return;
    }
  }

  for (const step of setup.steps) {
    if (step.kind === "updateLsp") {
      // Unsaved edits in an open editor would be lost or clash with the change on disk.
      if (vscode.workspace.textDocuments.some((d) => d.isDirty && d.uri.scheme === "file" && path.resolve(d.uri.fsPath) === path.resolve(file))) {
        void vscode.window.showWarningMessage("lsp.json has unsaved changes. Save or undo them, then run this command again. Nothing was changed.");
        return;
      }
      // Read again: the file may have changed while the question was open.
      const fresh = planLspWrite(readLspJson(root), CSHARP_PRESET);
      if (fresh.kind !== "update") {
        void vscode.window.showWarningMessage("lsp.json changed while you were asked. Run this command again. Nothing was changed.");
        return;
      }
      try {
        fs.writeFileSync(file, fresh.text);
      } catch (err) {
        void vscode.window.showErrorMessage(`Could not update ${LSP_JSON_RELATIVE} (${err instanceof Error ? err.message : String(err)}). Nothing was changed.`);
        return;
      }
      output.appendLine(`[lsp setup] added csharp to ${file}`);
    } else if (step.kind === "createLsp") {
      try {
        fs.mkdirSync(path.dirname(file), { recursive: true });
        // `wx`: fail instead of replacing a file that appeared since we looked.
        fs.writeFileSync(file, step.text, { flag: "wx" });
      } catch (err) {
        void vscode.window.showErrorMessage(`Could not write ${LSP_JSON_RELATIVE} (${err instanceof Error ? err.message : String(err)}). Nothing was changed.`);
        return;
      }
      output.appendLine(`[lsp setup] wrote ${file}`);
    } else if (step.kind === "writeSteering") {
      try {
        fs.mkdirSync(path.dirname(steeringFile), { recursive: true });
        // `wx`: never replace a steering file the user has, even one that appeared since we looked.
        fs.writeFileSync(steeringFile, step.text, { flag: "wx" });
        output.appendLine(`[lsp setup] wrote ${steeringFile}`);
      } catch (err) {
        void vscode.window.showErrorMessage(`Could not write ${STEERING_RELATIVE} (${err instanceof Error ? err.message : String(err)}).`);
      }
    }
  }
  const paste = setup.steps.find((st) => st.kind === "pasteLsp");
  if (paste?.kind === "pasteLsp") {
    // Not safe to change by code: open the real file and hand over the entry to paste (the user agreed above).
    await vscode.env.clipboard.writeText(paste.snippet);
    await vscode.window.showTextDocument(vscode.Uri.file(file), { preview: false });
    void vscode.window.showInformationMessage(
      `The C# entry is on the clipboard: paste it into "languages" in lsp.json and save, then turn on "Code intelligence" in the chat settings.`
    );
    return;
  }

  if (!codeIntelligenceEnabled(root)) {
    const pick = await vscode.window.showInformationMessage(
      "The C# language server is set up. Turn on Code intelligence so the agent can use it? New chats get it at once; open ones after a window reload.",
      "Turn On"
    );
    if (pick === "Turn On") {
      await writeExtSetting({ key: "codeIntelligence", value: true }, root);
    }
  } else {
    void vscode.window.showInformationMessage("The C# language server is set up. New chats use it; open ones after a window reload.");
  }
}

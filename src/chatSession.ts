// One chat conversation: its own engine process, transcript and state, shown
// in one webview at a time (an editor tab or the side bar view).

import * as vscode from "vscode";
import { AcpClient } from "./acpClient";
import { OneShotRunner } from "./oneShotRunner";
import { codeIntelligenceEnabled, diagnosticsSourceFor, editorContextFor, enginePathFirst, extSettings, readConfig, renameSourceFor, writeExtSetting } from "./config";
import { validateExtSetting } from "./extSettings";
import {
  checkAuth,
  listModels,
  listSessions,
  resolveEngine,
} from "./detect";
import * as path from "path";
import { randomUUID } from "crypto";
import { resolveCliPath } from "./cli";
import { terminalLaunch } from "./shellCommand";
import { imageMimeForPath, sniffImageMime } from "./terminal/imagePaths";
import { resetPreparedEngine } from "./enginePrep";
import { approvalAnswerFromMessage } from "./approvalRules";
import { ApprovalAnswer, ChatEvent, EngineVersion, PromptImage, RpcId } from "./types";
import { ChatTranscript } from "./chatTranscript";
import { ansiSegments } from "./ansiSegments";
import { ConversationLog } from "./conversationLog";
import { style } from "./terminal/ansi";
import { LocalCommands } from "./terminal/localCommands";
import { TerminalCommands, type ChatHost } from "./terminal/terminalCommands";
import { routeSlash, tabHelp, type SlashRoute } from "./webCommands";
import { describeError } from "./errorAdvice";
import { errorMessage } from "./format";
import { pickSessions } from "./sessionList";
import type { RemoteChat } from "./remote/remoteServer";
import type { Permission, RemoteMessage } from "./remote/remotePolicy";
import { deliver, UiTarget, UiTargets } from "./uiTargets";
import { webviewHtml } from "./webviewHtml";
import { cleanAnswer, cleanSteer, MAX_IMAGE_BYTES, MAX_IMAGES, sanitizeImages } from "./webviewInput";

type Transport =
  | { mode: "persistent"; client: AcpClient }
  | { mode: "one-shot"; runner: OneShotRunner };

/** What a chat needs from the manager that owns it. */
export interface ChatSessionHooks {
  /** The user interacted with this chat (it becomes the target of commands). */
  onActive(chat: ChatSession): void;
  /** The ＋ button: open another chat tab. */
  newTab(): void;
  /** Something remote access lists changed (a reply started or ended). */
  changed?(chat: ChatSession): void;
  /** The remote access switch, for the Settings panel (set once the extension has made it). */
  remoteAccess?(): RemoteAccessControl | undefined;
  /** The chat was renamed: show `title` on its tab or view (undefined: back to its own name). */
  renamed?(chat: ChatSession, title: string | undefined): void;
}

/** What the Settings panel needs from remote access (the desktop page only; remote devices cannot reach it). */
export interface RemoteAccessControl {
  readonly running: boolean;
  start(showLink: boolean): Promise<unknown>;
  stop(): Promise<void>;
  showLink(): Promise<unknown>;
}

/** Where a message from a screen came from. Remote ones are checked before they get here; `device` is its name. */
export type MessageOrigin = { kind: "desktop" } | { kind: "remote"; device: string; /** What the device may do (the commands it runs are checked against it). */ granted?: readonly Permission[] };

/** A screen that only exists to be a source in `onMessage` (remote messages have no page to answer). */
const NO_PAGE: UiTarget = { postMessage: () => undefined };

export class ChatSession implements RemoteChat {
  /** Stable for the life of the tab (the engine's session id can change). */
  readonly id = randomUUID();
  // The VS Code webview of this tab or view; remote screens are in `targets` too.
  private host?: vscode.Webview;
  private hostSub?: vscode.Disposable;
  private readonly targets = new UiTargets();
  private transport?: Transport;
  private resolvedEngine?: EngineVersion;
  private cliPath?: string;
  private startPromise?: Promise<void>;
  // Session to reopen on first start (a tab restored after a window reload).
  private resumeSessionId?: string;
  // Map ACP server-request id -> approval toolCallId, for persistent mode.
  private pendingApprovals = new Map<string, RpcId>();
  // Same for the agent's questions: toolCallId -> ACP server-request id.
  private pendingQuestions = new Map<string, RpcId>();
  // What the chat shows, replayed into a re-created webview.
  private readonly transcript = new ChatTranscript();
  private disposed = false;
  // A request (from a command) to deliver once the desktop webview is ready.
  private pendingUiMessage?: unknown;
  // A name given with /title or Rename Chat (the label is the name it opened with).
  private customTitle?: string;
  /** The name the engine's session was last given (Resume lists it). */
  private engineTitle?: string;

  // Slash commands: the terminal chat's own code, with output shown as a card in the chat.
  private readonly conv = new ConversationLog();
  private readonly tabCommands = new TerminalCommands(this.commandHost());
  private readonly localCommands = new LocalCommands({
    ...this.commandHost(),
    commands: () => this.tabCommands,
    config: () => this.conv.config,
    engine: () => this.resolvedEngine,
    toolGroups: () => this.conv.toolGroups,
    updatePrompt: () => undefined,
    resetConversationState: () => this.conv.reset(),
    newConversation: () => this.newSession(),
    restart: () => this.confirmRestart(), // a remote device's /restart is handled in runSlash
    login: () => this.runLogin(),
    remoteAccess: async (action) => {
      // Not run for a remote device (routeSlash tells it so); this is the Mac's own.
      const id = { start: "startRemoteAccess", link: "showRemoteLink", stop: "stopRemoteAccess" }[action];
      const result = await vscode.commands.executeCommand<boolean | undefined>(`kiroChat.${id}`);
      return action === "stop" || result === true;
    },
    clearScreen: () => undefined,
    exit: () => undefined,
  });
  /** The command whose card output goes to; a command runs one at a time. */
  private commandRun = 0;
  private commandBusy = false;
  private confirmSeq = 0;
  /** How long a Yes/No question waits for an answer (then it counts as No). */
  private confirmTimeoutMs = 5 * 60_000;
  /** y/n questions a command asked (`/knowledge clear`, an existing file in `/chat save`). */
  private readonly confirms = new Map<number, (yes: boolean) => void>();
  private cancelRequested = false;

  constructor(
    private readonly context: vscode.ExtensionContext,
    private readonly output: vscode.OutputChannel,
    private readonly label: string,
    private readonly hooks: ChatSessionHooks,
    resumeSessionId?: string,
    customTitle?: string
  ) {
    this.resumeSessionId = resumeSessionId;
    this.customTitle = cleanTitle(customTitle);
  }

  private log(line: string): void {
    this.output.appendLine(`[${this.label}] ${line}`);
  }

  /** Show this chat in a webview (replaces any previous one). */
  attach(webview: vscode.Webview): void {
    this.hostSub?.dispose();
    if (this.host) {
      this.targets.remove(this.host);
    }
    webview.options = {
      enableScripts: true,
      localResourceRoots: [vscode.Uri.joinPath(this.context.extensionUri, "media")],
    };
    const media = (file: string): string =>
      webview.asWebviewUri(vscode.Uri.joinPath(this.context.extensionUri, "media", file)).toString();
    webview.html = webviewHtml({
      scriptUri: media("webview.js"),
      styleUri: media("webview.css"),
      cspSource: webview.cspSource,
    });
    this.host = webview;
    this.targets.add(webview, "desktop");
    this.hostSub = webview.onDidReceiveMessage((msg) => {
      this.hooks.onActive(this);
      void this.onMessage(msg, webview, { kind: "desktop" });
    });
  }

  /** The webview went away (e.g. the panel view is being rebuilt); keep the engine. */
  detach(webview: vscode.Webview): void {
    if (this.host === webview) {
      this.targets.remove(webview);
      this.hostSub?.dispose();
      this.hostSub = undefined;
      this.host = undefined;
    }
  }

  /** The name shown for this chat (tab title). */
  get title(): string {
    return this.customTitle ?? this.label;
  }

  /** The name it opened with ("Kiro Chat 2"), which a reset goes back to. */
  get defaultTitle(): string {
    return this.label;
  }

  /**
   * Rename the chat (undefined or blank: back to its own name). The tab, the
   * remote chat list and the saved state follow at once. A new name also goes
   * to the engine's session, so Resume lists it, now or once the engine has
   * started. A reset is not sent: the engine has no "no name", so Resume keeps
   * the last name, as with /title clear in the terminal chat.
   */
  rename(title: string | undefined): void {
    this.customTitle = cleanTitle(title);
    this.hooks.renamed?.(this, this.customTitle);
    this.hooks.changed?.(this);
    this.pushTitleState();
    this.sendTitle();
  }

  /** Give the engine's session the chat's name, if it doesn't have it. Not awaited: a slow engine doesn't hold up the tab. */
  private sendTitle(): void {
    const t = this.transport;
    const title = this.customTitle;
    if (!title || title === this.engineTitle || t?.mode !== "persistent") {
      return;
    }
    this.engineTitle = title;
    t.client.extMethod("_kiro/session/rename", { title }).catch((err: unknown) => {
      if (this.engineTitle === title) {
        this.engineTitle = undefined;
      }
      this.log("rename failed: " + errorMessage(err));
      if (!this.disposed && this.transport === t) {
        this.post({ type: "notice", text: `The tab is renamed, but the session's name in Resume could not be changed: ${errorMessage(err)}`, isError: true });
      }
    });
  }

  /** The desktop page saves the name with its state, so a reload keeps it. Not recorded. */
  private pushTitleState(): void {
    this.targets.postToDesktop({ type: "titleState", title: this.customTitle ?? null, defaultTitle: this.label });
  }

  /** `/title`, `/title <name>`, `/title clear`: true if `text` was one. */
  private async titleCommand(text: string): Promise<boolean> {
    const m = /^\/title(?:\s+([\s\S]*))?$/i.exec(text.trimEnd());
    if (!m) {
      return false;
    }
    const arg = (m[1] ?? "").trim();
    if (!arg) {
      this.post({ type: "notice", text: `Title: ${this.title}  (/title <name> to change, /title clear to reset)` });
    } else if (arg.toLowerCase() === "clear") {
      this.rename(undefined);
      this.post({ type: "notice", text: "Title reset." });
    } else {
      this.rename(arg);
      this.post({ type: "notice", text: `Title set to ${this.title}.` });
    }
    return true;
  }

  /**
   * A slash command typed in this tab. It runs the terminal chat's code; what
   * it prints shows in a card under the command, on every screen of this chat
   * (the Mac's tab and remote pages), not kept after a reload. A remote
   * device's commands run too, except the few that act on the Mac's screen.
   */
  private async runSlash(route: Exclude<SlashRoute, { kind: "agent" }>, images: number, origin: MessageOrigin): Promise<void> {
    if (this.commandBusy) {
      this.post({ type: "notice", text: "A command is still running. Try again when it is done.", isError: true });
      return;
    }
    const run = ++this.commandRun;
    this.showOnScreens({ type: "commandStart", run, text: route.text + (origin.kind === "remote" ? `  (from ${origin.device})` : "") });
    if (route.kind === "unknown") {
      this.commandPrint(style.yellow(`Unknown command /${route.name}.`) + style.gray(" Type /help to see commands (start with a space to send it to the agent as text)."));
      return;
    }
    if (route.kind === "unavailable") {
      this.commandPrint(style.yellow(route.reason));
      return;
    }
    if (images > 0) {
      this.commandPrint(style.gray("The images weren't used: a command doesn't send them. Attach them to a message."));
    }
    const sub = route.arg.split(/\s+/)[0]?.toLowerCase() ?? "";
    if (route.name === "help") {
      this.commandPrint(tabHelp(this.conv.engineCommands));
      return;
    }
    if (route.name === "resume" || (route.name === "chat" && sub === "load")) {
      // The panel opens on the Mac's own page; a remote page has its own Resume button.
      if (origin.kind === "desktop") {
        this.openResumePanel();
      }
      this.commandPrint(style.gray(origin.kind === "desktop" ? "Pick a session in the Resume panel." : "Use the Resume button in the toolbar."));
      return;
    }
    // Autopilot and approvals are the approve permission's: a command may not get around it.
    if (route.needsApprove && !(origin.kind === "remote" && origin.granted?.includes("approve"))) {
      this.commandPrint(style.yellow("This device may not change approvals or Autopilot (it needs the approve permission)."));
      return;
    }
    this.commandBusy = true;
    try {
      if (route.name === "restart" && origin.kind === "remote") {
        await this.restartAskedOnPage(false);
        return;
      }
      await this.ensureStarted();
      if (route.name === "clear" || route.name === "new" || (route.name === "chat" && sub === "new")) {
        await this.newSession();
        return;
      }
      await this.localCommands.run(route.name, route.arg);
    } finally {
      this.commandBusy = false;
    }
  }

  /** A line from a command, into its card. */
  private commandPrint(text: string): void {
    this.showOnScreens({ type: "commandOutput", run: this.commandRun, segments: ansiSegments(text) });
  }

  /**
   * Show something of a command on every screen of this chat (the Mac's tab
   * and the remote pages, which share one stream, so one device can't be
   * singled out). Not recorded in the transcript: a reload doesn't show it.
   */
  private showOnScreens(msg: unknown): boolean {
    return this.targets.broadcast(msg);
  }

  /** What the terminal chat's command code needs, from this tab. */
  private commandHost(): ChatHost {
    return {
      print: (t) => this.commandPrint(t),
      client: () => {
        if (this.transport?.mode !== "persistent") {
          throw new Error(this.transport ? "Commands need the persistent (ACP) mode." : "The engine isn't running. Use Restart.");
        }
        return this.transport.client;
      },
      runBusy: async (label, fn) => {
        this.showOnScreens({ type: "status", text: `${label}…` });
        try {
          return await fn();
        } finally {
          this.showOnScreens({ type: "status", text: "" });
        }
      },
      confirm: (question) => this.askConfirm(question, this.commandRun),
      cwd: () => this.workspaceCwd(),
      cols: () => 100,
      cliPath: () => this.cliPath,
      option: (id) => this.conv.config.option(id),
      engineCommands: () => this.conv.engineCommands,
      contextPercent: () => this.conv.contextPercent,
      transcript: () => this.conv.transcript,
      truncateConversation: () => undefined, // /rewind is terminal only
      userTurns: () => this.conv.userTurns,
      turnStats: () => this.conv.turnStats,
      mcpServers: () => this.conv.mcpServers,
      setInput: (text) => this.targets.postToDesktop({ type: "setInput", text }), // the Mac's box only
      addPendingImage: () => undefined, // /paste is terminal only
      setTitle: (t) => this.rename(t),
      title: () => this.title,
      spawn: () => undefined, // /spawn is terminal only
      sendPrompt: (text) => this.handlePrompt(text),
      log: (line) => this.log(line),
    };
  }

  /** Tell the desktop page whether remote access is on (its Settings checkbox). Not recorded: remote pages never see it. */
  pushRemoteState(): void {
    const control = this.hooks.remoteAccess?.();
    if (control) {
      this.targets.postToDesktop({ type: "remoteState", running: control.running });
    }
  }

  /** Tell the desktop page the extension's settings (its Settings checkboxes). Not recorded: remote pages never see it. */
  pushExtSettings(): void {
    this.targets.postToDesktop({ type: "extSettings", settings: extSettings(this.workspaceCwd()) });
  }

  // --- RemoteChat: what remote access needs from a chat ---

  /** A reply is running (shown in the chat list on a remote device). */
  get busy(): boolean {
    return this.transport?.mode === "persistent" && this.transport.client.turnRunning;
  }

  /** The chat so far, for a remote page that has nothing yet. */
  snapshot(): unknown[] {
    return this.transcript.replay();
  }

  /** Live messages for remote access (one listener per chat; it fans out itself). */
  subscribe(listener: (msg: unknown) => void): () => void {
    const target: UiTarget = { postMessage: listener };
    this.targets.add(target, "remote");
    this.targets.markReady(target); // it gets its snapshot from `snapshot()`, not from a resync
    return () => this.targets.remove(target);
  }

  /** A message from a remote device that passed the policy (see remote/remotePolicy.ts). */
  async send(msg: RemoteMessage, device: { id: string; name: string }, granted?: readonly Permission[]): Promise<void> {
    if (msg.type === "ready") {
      // The page already has its snapshot; only the engine may still need starting.
      if (!this.transport) {
        void this.ensureStarted();
      }
      return;
    }
    await this.onMessage(msg, NO_PAGE, { kind: "remote", device: device.name, granted });
  }

  // --- UI message handling ---

  private async onMessage(
    msg: { type: string; [k: string]: unknown },
    source: UiTarget,
    origin: MessageOrigin
  ): Promise<void> {
    switch (msg.type) {
      case "remoteAccess":
      case "remoteLink": {
        const control = this.hooks.remoteAccess?.();
        if (origin.kind !== "desktop" || !control) {
          return;
        }
        try {
          if (msg.type === "remoteLink") {
            await control.showLink();
          } else if (msg.on === true) {
            await control.start(true);
          } else {
            await control.stop();
          }
        } finally {
          this.pushRemoteState(); // also puts the checkbox back if starting failed
        }
        return;
      }
      case "setExtSetting": {
        // The extension's own settings: the desktop page only (remotePolicy refuses it for a device).
        const change = origin.kind === "desktop" ? validateExtSetting(msg.key, msg.value) : undefined;
        if (change) {
          await writeExtSetting(change, this.workspaceCwd()).catch((e) => this.log(`[settings] ${change.key} not saved: ${errorMessage(e)}`));
        }
        this.pushExtSettings(); // also puts the checkbox back if the change was refused or failed
        return;
      }
      case "openExtSettings":
        if (origin.kind === "desktop") {
          await vscode.commands.executeCommand("workbench.action.openSettings", "kiroChat");
        }
        return;
      case "ready":
        this.targets.markReady(source);
        if (origin.kind === "desktop") {
          this.pushRemoteState();
          this.pushExtSettings();
          this.pushTitleState();
        }
        if (this.pendingUiMessage && this.targets.kindOf(source) === "desktop") {
          deliver(source, this.pendingUiMessage);
          this.pendingUiMessage = undefined;
        }
        // A (re)loaded webview. If the engine is already running (the view was
        // moved and VS Code rebuilt it, or a second chat UI was opened),
        // restore state instead of waiting for a start that already happened.
        if (this.transport) {
          this.resyncWebview(source);
        } else {
          void this.ensureStarted();
        }
        break;
      case "sendPrompt": {
        const text = String(msg.text ?? "");
        if (await this.titleCommand(text)) {
          break;
        }
        const route: SlashRoute = routeSlash(text, this.conv.engineCommands, origin.kind === "remote");
        if (route.kind !== "agent") {
          await this.runSlash(route, sanitizeImages(msg.images).length, origin);
          break;
        }
        if (this.commandBusy) {
          this.post({ type: "notice", text: "A command is still running. Send your message when it is done.", isError: true });
          break;
        }
        await this.handlePrompt(text, sanitizeImages(msg.images));
        break;
      }
      case "cancelTurn":
        this.cancelTurn();
        break;
      case "approve":
        this.handleApproval(
          String(msg.toolCallId ?? ""),
          approvalAnswerFromMessage(msg),
          origin
        );
        break;
      case "confirmAnswer": {
        // Any screen of this chat may answer; the first answer counts. An id nobody asked is ignored.
        const resolve = this.confirms.get(Number(msg.id));
        if (resolve) {
          resolve(msg.yes === true);
          this.showOnScreens({ type: "confirmDone", id: Number(msg.id) }); // the other screens drop their card
        }
        break;
      }
      case "steerPrompt":
        await this.handleSteer(cleanSteer(msg.text));
        break;
      case "answerQuestion":
        this.handleQuestionAnswer(String(msg.toolCallId ?? ""), cleanAnswer(msg.answer));
        break;
      case "newSession":
        await this.newSession();
        break;
      case "resumeSession":
        await this.sendSessionList();
        break;
      case "loadSession":
        await this.loadSessionById(String(msg.sessionId ?? ""));
        break;
      case "restart":
        // The Mac asks in a VS Code dialog; a remote device is asked on its own page, not on the Mac.
        await (origin.kind === "remote" ? this.restartAskedOnPage(true) : this.confirmRestart());
        break;
      case "newTab":
        this.hooks.newTab();
        break;
      case "setMode":
        await this.handleSetMode(String(msg.modeId ?? ""));
        break;
      case "setConfig":
        await this.handleSetConfig(String(msg.id ?? ""), String(msg.value ?? ""));
        break;
      case "setAutoApprove":
        this.handleSetAutoApprove(Boolean(msg.enabled));
        break;
      case "login":
        await this.runLogin();
        break;
      case "debugLog":
        this.log("[webview] " + String(msg.text ?? "").slice(0, 2000));
        break;
      case "pickAttachment":
        await this.pickAttachment();
        break;
      case "getContextBreakdown":
        await this.sendContextBreakdown();
        break;
      case "compact":
        await this.compactContext();
        break;
      case "attachPaths":
        await this.attachImagePaths(
          Array.isArray(msg.paths) ? (msg.paths as unknown[]).map((p) => String(p)) : []
        );
        break;
      default:
        break;
    }
  }

  private async handlePrompt(text: string, images: PromptImage[] = []): Promise<void> {
    if (!text.trim() && images.length === 0) {
      return;
    }
    await this.ensureStarted();
    if (!this.transport) {
      this.post({ type: "error", message: "Engine not started." });
      return;
    }
    // Echo the prompt (with thumbnails) into the chat.
    this.post({ type: "userMessage", text, images });
    this.conv.promptStarted(text);
    this.cancelRequested = false;
    try {
      if (this.transport.mode === "persistent") {
        await this.transport.client.prompt(text, images);
      } else {
        if (images.length > 0) {
          this.post({
            type: "error",
            message: "Images need the persistent (ACP) mode; sending the text only.",
          });
        }
        await this.transport.runner.prompt(text);
      }
    } catch (err) {
      this.post({ type: "error", message: describeError(errorMessage(err), "Kiro Chat: Log In") });
    } finally {
      this.conv.promptFinished(this.cancelRequested);
    }
  }

  /** Stop the reply that is running (the engine ends the turn as cancelled). */
  private cancelTurn(): void {
    this.cancelRequested = true;
    if (this.transport?.mode === "persistent") {
      this.transport.client.cancel();
    } else if (this.transport?.mode === "one-shot") {
      this.transport.runner.cancel();
    }
  }

  /** Text typed while the agent works goes to it as a steering message. */
  private async handleSteer(text: string | undefined): Promise<void> {
    if (!text) {
      return;
    }
    const t = this.transport;
    if (t?.mode !== "persistent" || !t.client.turnRunning) {
      // The reply ended just now: it's an ordinary prompt.
      await this.handlePrompt(text);
      return;
    }
    this.post({ type: "userMessage", text, images: [] });
    try {
      await t.client.steer(text);
    } catch (err) {
      this.post({ type: "error", message: errorMessage(err) });
    }
  }

  /** Context usage by category (for the meter's hover card). */
  private async sendContextBreakdown(): Promise<void> {
    if (this.transport?.mode !== "persistent") {
      this.post({ type: "contextBreakdown", error: "Not available in one-shot mode." });
      return;
    }
    try {
      const res = await this.transport.client.extMethod<{ breakdown?: unknown }>("_kiro/session/context", {
        subcommand: "show",
      });
      this.post({ type: "contextBreakdown", breakdown: res.breakdown ?? {} });
    } catch (err) {
      this.post({ type: "contextBreakdown", error: errorMessage(err) });
    }
  }

  /** Summarize the conversation to free context space. */
  private async compactContext(): Promise<void> {
    if (this.transport?.mode !== "persistent") {
      this.post({ type: "compactDone", ok: false, message: "Compaction needs the persistent (ACP) mode." });
      return;
    }
    try {
      const res = await this.transport.client.extMethod<{ success?: boolean; message?: string }>("_kiro/session/compact");
      const ok = res.success !== false;
      this.post({
        type: "compactDone",
        ok,
        message: ok
          ? "Conversation compacted."
          : res.message ?? "Couldn't compact right now (a reply may be running, or there's nothing to compact).",
      });
    } catch (err) {
      this.post({ type: "compactDone", ok: false, message: errorMessage(err) });
    }
  }

  private handleApproval(toolCallId: string, answer: ApprovalAnswer, origin: MessageOrigin): void {
    if (this.transport?.mode !== "persistent") {
      return;
    }
    const remote = origin.kind === "remote";
    // Answer the specific pending request for this tool call. Fall back to the
    // only pending request if the UI didn't supply a toolCallId (the desktop
    // page only; a remote device must name the approval it answers).
    let requestId = this.pendingApprovals.get(toolCallId);
    if (requestId === undefined && !remote && this.pendingApprovals.size === 1) {
      requestId = [...this.pendingApprovals.values()][0];
    }
    if (requestId === undefined) {
      return;
    }
    let kind: string;
    try {
      kind = this.transport.client.respondToApproval(requestId, answer);
    } catch (err) {
      // A folder rule with an invalid folder (the webview checks it first). Still waiting.
      this.post(remote ? { type: "notice", text: errorMessage(err), isError: true } : { type: "error", message: errorMessage(err) });
      return;
    }
    this.transcript.dropApprovalCard(toolCallId);
    this.pendingApprovals.delete(toolCallId);
    // Other screens still show the card: tell them it was answered, and by whom.
    const allowed = kind.startsWith("allow");
    this.post({
      type: "event",
      event: {
        kind: "approvalResolved",
        toolCallId,
        requestId,
        allowed,
        label: `${allowed ? "Allowed" : "Denied"} ${remote ? `from ${origin.device}` : "on the desktop"}`,
      },
    });
  }

  /** The user answered (or skipped) the agent's question. */
  private handleQuestionAnswer(toolCallId: string, answer: string | undefined): void {
    if (this.transport?.mode !== "persistent") {
      return;
    }
    this.transcript.dropQuestionCard(toolCallId);
    const requestId = this.pendingQuestions.get(toolCallId);
    if (requestId === undefined) {
      return;
    }
    this.pendingQuestions.delete(toolCallId);
    this.transport.client.answerQuestion(requestId, answer);
  }

  /** Live mode switch (vibe/plan/spec/…) via ACP session/set_mode. */
  private async handleSetMode(modeId: string): Promise<void> {
    if (!modeId || this.transport?.mode !== "persistent") {
      return;
    }
    try {
      await this.transport.client.setMode(modeId);
      this.log(`[config] mode -> ${modeId}`);
    } catch (err) {
      this.post({ type: "error", message: `Could not set mode: ${errorMessage(err)}` });
    }
  }

  /**
   * Generic live config change (model, autopilot, memoryReflection, …) via the
   * engine's session/set_config_option. The engine echoes a config_option_update
   * which refreshes the UI dropdowns.
   */
  private async handleSetConfig(id: string, value: string): Promise<void> {
    if (!id || this.transport?.mode !== "persistent") {
      return;
    }
    try {
      await this.transport.client.setConfigOption(id, value);
      this.log(`[config] ${id} -> ${value}`);
      // Keep the client-side auto-approve shadow consistent with the engine's
      // autopilot setting so approval cards behave as expected.
      if (id === "autopilot") {
        this.transport.client.setAutoApprove(value === "on");
      }
    } catch (err) {
      this.post({ type: "error", message: `Could not set ${id}: ${errorMessage(err)}` });
    }
  }

  /** Client-side autopilot toggle (auto-approve permission requests). */
  private handleSetAutoApprove(enabled: boolean): void {
    if (this.transport?.mode === "persistent") {
      this.transport.client.setAutoApprove(enabled);
      this.log(`[config] autopilot -> ${enabled ? "on" : "off"}`);
    }
  }

  // --- engine lifecycle ---

  private async ensureStarted(): Promise<void> {
    if (this.transport) {
      return;
    }
    // Coalesce concurrent callers onto one in-flight start, and make them all
    // await its completion (so e.g. a quick first prompt waits for the engine).
    if (!this.startPromise) {
      this.startPromise = this.doStart().finally(() => {
        this.startPromise = undefined;
      });
    }
    return this.startPromise;
  }

  private async doStart(): Promise<void> {
    try {
      const cfg = readConfig();
      const cliPath = resolveCliPath(cfg.cliPath);
      if (!cliPath) {
        this.post({
          type: "fatal",
          message:
            "Could not find the kiro-cli binary. Set kiroChat.kiroCliPath in settings.",
        });
        return;
      }
      this.cliPath = cliPath;

      // Auth check (once at startup).
      this.post({ type: "status", text: "Checking login..." });
      const auth = await checkAuth(cliPath);
      if (!auth.loggedIn) {
        this.post({ type: "needLogin" });
        return;
      }
      this.post({ type: "status", text: `Logged in${auth.identity ? " as " + auth.identity : ""}.` });

      // Resolve engine (auto-detect newest working).
      this.post({ type: "status", text: "Detecting engine..." });
      const engine = await resolveEngine(cliPath, cfg.engine, (m) =>
        this.log("[detect] " + m)
      );
      this.resolvedEngine = engine;

      // Load models in the background for the settings UI.
      void listModels(cliPath).then((models) =>
        this.post({ type: "models", models })
      );

      const cwd = this.workspaceCwd();

      this.log(
        `[start] engine=${engine} mode=${cfg.interactionMode} cwd=${cwd} cli=${cliPath}`
      );

      if (cfg.interactionMode === "persistent") {
        const client = new AcpClient({
          cliPath,
          engine,
          model: cfg.model,
          cwd,
          trustAllTools: cfg.autopilot,
          editorContext: editorContextFor(cwd),
          diagnostics: diagnosticsSourceFor(cwd),
          rename: renameSourceFor(cwd),
          codeIntelligence: () => codeIntelligenceEnabled(cwd),
          pathFirst: () => enginePathFirst(cwd),
        });
        this.wireClient(client);
        try {
          const resumeId = this.resumeSessionId;
          this.resumeSessionId = undefined;
          if (resumeId) {
            this.post({ type: "status", text: "Reopening previous session…" });
          }
          const resumed = await client.start(resumeId);
          this.log(resumeId ? `[start] resume ${resumeId}: ${resumed ? "ok" : "failed, new session"}` : "[start] new session");
          if (this.disposed) {
            client.dispose();
            return;
          }
          this.transport = { mode: "persistent", client };
          this.engineTitle = undefined; // a new engine: give its session the name (set before it started, or restored)
          this.sendTitle();
          // The engine reports autopilot "on" by default, but approvals are
          // decided by kiroChat.autopilot; align the engine option (and so
          // the Settings checkbox) with it.
          await client
            .setConfigOption("autopilot", cfg.autopilot ? "on" : "off")
            .catch((e) => this.log(`[start] autopilot sync failed: ${errorMessage(e)}`));
          // v3 rejects --model, so apply kiroChat.defaultModel as a session
          // option. A reopened session keeps the model it had.
          if (engine === "v3" && !resumed && cfg.model && cfg.model !== "auto") {
            await client
              .setConfigOption("model", cfg.model)
              .catch((e) => this.post({ type: "notice", text: `Couldn't use default model "${cfg.model}": ${errorMessage(e)}`, isError: true }));
          }
        } catch (startErr) {
          client.dispose();
          this.log(
            `[start] persistent ACP failed: ${errorMessage(startErr)} — falling back to one-shot`
          );
          this.post({
            type: "status",
            text: "ACP mode failed; using one-shot mode.",
          });
          const runner = this.makeOneShot(cliPath, engine, cfg.model, cwd, cfg.autopilot);
          this.transport = { mode: "one-shot", runner };
        }
      } else {
        const runner = this.makeOneShot(cliPath, engine, cfg.model, cwd, cfg.autopilot);
        if (this.resumeSessionId) {
          runner.setSessionId(this.resumeSessionId);
          this.resumeSessionId = undefined;
        }
        this.transport = { mode: "one-shot", runner };
      }

      this.post({
        type: "ready",
        engine,
        mode: cfg.interactionMode,
        autopilot: cfg.autopilot,
        enterToSend: cfg.enterToSend,
        slash: true, // this chat runs "/" commands (a terminal chat's page doesn't get this)
      });
    } catch (err) {
      this.post({ type: "fatal", message: errorMessage(err) });
    }
  }

  private makeOneShot(
    cliPath: string,
    engine: EngineVersion,
    model: string,
    cwd: string,
    autopilot: boolean
  ): OneShotRunner {
    const runner = new OneShotRunner({
      cliPath,
      engine,
      model,
      cwd,
      trustAllTools: autopilot,
    });
    runner.on("event", (ev: ChatEvent) => this.post({ type: "event", event: ev }));
    runner.on("log", (line: string) => this.log("[cli] " + line));
    return runner;
  }

  private wireClient(client: AcpClient): void {
    client.on("notification", (method: string, params: unknown) => this.conv.notification(method, params));
    client.on("event", (ev: ChatEvent) => {
      this.conv.track(ev);
      if (ev.kind === "question") {
        this.pendingQuestions.set(ev.question.toolCallId, ev.requestId);
      } else if (ev.kind === "questionResolved") {
        this.pendingQuestions.delete(ev.toolCallId);
      }
      this.post({ type: "event", event: ev });
    });
    client.on("log", (line: string) => this.log("[acp] " + line));
    client.on("permissionRequest", (requestId: RpcId, params: unknown) => {
      const p = (params ?? {}) as Record<string, unknown>;
      const toolCall = (p.toolCall ?? {}) as Record<string, unknown>;
      const toolCallId = String(toolCall.toolCallId ?? p.toolCallId ?? "");
      this.pendingApprovals.set(toolCallId, requestId);
    });
    client.on("exit", (code: number | null) => {
      // Ignore an old engine exiting after Restart replaced it.
      if (this.transport?.mode !== "persistent" || this.transport.client !== client) {
        return;
      }
      this.post({ type: "status", text: `Engine exited (code=${code}).` });
      this.transport = undefined;
    });
  }

  /** Send a UI-only request to the webview, waiting for it to load if needed. */
  private postToUi(msg: unknown): void {
    if (!this.targets.postToDesktop(msg)) {
      this.pendingUiMessage = msg;
    }
  }

  /** Command Palette "Resume Previous Session": open this chat's Resume panel. */
  openResumePanel(): void {
    this.postToUi({ type: "openResume" });
  }

  /** Command Palette "Log In". */
  async login(): Promise<void> {
    await this.runLogin();
  }

  /** Command Palette "New Session": ask, then start a fresh conversation. */
  async confirmNewSession(): Promise<void> {
    const choice = await vscode.window.showWarningMessage(
      "Start a new session in this chat?",
      {
        modal: true,
        detail:
          "This clears the chat. The current conversation is saved and can be reopened with Resume.",
      },
      "New Session"
    );
    if (choice !== "New Session") {
      return;
    }
    if (!this.transport) {
      await this.ensureStarted();
      return;
    }
    await this.newSession();
  }

  private async newSession(): Promise<void> {
    if (this.transport?.mode === "persistent") {
      try {
        await this.transport.client.newSession();
        this.post({ type: "cleared" });
      } catch (err) {
        this.post({ type: "error", message: errorMessage(err) });
      }
    } else if (this.transport?.mode === "one-shot") {
      this.transport.runner.setSessionId(undefined);
      this.post({ type: "cleared" });
    }
  }

  /** Fetch sessions for this folder and send them to the webview to display. */
  private async sendSessionList(): Promise<void> {
    if (!this.cliPath) {
      this.post({ type: "sessionList", sessions: [], error: "Kiro CLI not ready yet." });
      return;
    }
    // Tell the webview we're loading (it shows a spinner).
    this.post({ type: "sessionListLoading" });

    const sessions = await listSessions(this.cliPath, this.workspaceCwd(), (m) =>
      this.log(m)
    );
    const engineSource = this.resolvedEngine;
    const candidates = pickSessions(sessions, engineSource, this.workspaceCwd());
    this.log(
      `[resume] engine=${String(engineSource)} showing=${candidates.length}`
    );

    this.post({
      type: "sessionList",
      sessions: candidates.map((s) => ({
        sessionId: s.sessionId,
        title: s.title,
        updatedAt: s.updatedAt,
        source: s.source,
        messageCount: s.messageCount,
      })),
    });
  }

  /** Load a chosen session into the current transport. */
  private async loadSessionById(sessionId: string): Promise<void> {
    if (!sessionId) {
      return;
    }
    try {
      // Clear the view FIRST so the history replayed by session/load (which
      // arrives as session/update notifications during the await below)
      // populates a fresh chat instead of being wiped afterward.
      this.post({ type: "cleared" });
      this.post({ type: "status", text: "Loading session history…" });
      if (this.transport?.mode === "persistent") {
        await this.transport.client.loadSession(sessionId);
      } else if (this.transport?.mode === "one-shot") {
        this.transport.runner.setSessionId(sessionId);
      }
      this.post({ type: "status", text: "Resumed session." });
    } catch (err) {
      this.post({ type: "error", message: errorMessage(err) });
    }
  }

  /** Ask before restarting: it ends the current conversation in this chat. */
  async confirmRestart(): Promise<void> {
    const choice = await vscode.window.showWarningMessage(
      "Restart the Kiro engine and start a new session?",
      {
        modal: true,
        detail:
          "This clears the chat and stops any reply in progress. The current conversation is saved and can be reopened with Resume.",
      },
      "Restart"
    );
    if (choice !== "Restart") {
      return;
    }
    this.post({ type: "restarting" });
    await this.restart();
  }

  /**
   * Restart asked from a remote device: the question goes to the chat's pages,
   * not to a dialog on the Mac. `fromButton`: not from a command, so no command
   * may be running or start while the question is open.
   */
  private async restartAskedOnPage(fromButton: boolean): Promise<void> {
    if (fromButton) {
      if (this.commandBusy) {
        this.post({ type: "notice", text: "A command is still running. Try again when it is done.", isError: true });
        return;
      }
      this.commandBusy = true;
    }
    try {
      if (await this.askConfirm("Restart the Kiro engine and start a new session? This clears the chat and stops a reply in progress.")) {
        this.post({ type: "restarting" });
        await this.restart();
      }
    } finally {
      if (fromButton) {
        this.commandBusy = false;
      }
    }
  }

  /**
   * Ask Yes or No on every screen of this chat. False for No, when no screen
   * got the question, or when nobody answers in time (so a command never waits
   * forever). `run`: the command whose card the question goes under.
   */
  private askConfirm(question: string, run?: number): Promise<boolean> {
    return new Promise<boolean>((resolve) => {
      const id = ++this.confirmSeq;
      const finish = (yes: boolean, tellScreens: boolean): void => {
        clearTimeout(timer);
        if (this.confirms.delete(id) && tellScreens) {
          this.showOnScreens({ type: "confirmDone", id });
        }
        resolve(yes);
      };
      const timer = setTimeout(() => finish(false, true), this.confirmTimeoutMs);
      this.confirms.set(id, (yes) => finish(yes, false));
      if (!this.showOnScreens({ type: "confirm", id, question, ...(run ? { run } : {}) })) {
        finish(false, false);
      }
    });
  }

  async restart(): Promise<void> {
    this.disposeTransport();
    // Detect the engine again (kiro-cli may have been updated).
    resetPreparedEngine();
    this.post({ type: "cleared" });
    await this.ensureStarted();
  }

  private async runLogin(): Promise<void> {
    let cliPath = this.cliPath;
    try {
      cliPath ??= resolveCliPath(readConfig().cliPath);
    } catch (err) {
      this.post({ type: "fatal", message: errorMessage(err) });
      return;
    }
    if (!cliPath) {
      return;
    }
    const launch = terminalLaunch(cliPath, ["login"], vscode.env.shell);
    const terminal = vscode.window.createTerminal({
      name: "Kiro CLI Login",
      ...("sendText" in launch ? {} : { shellPath: launch.shellPath, shellArgs: launch.shellArgs }),
    });
    terminal.show();
    if ("sendText" in launch) {
      terminal.sendText(launch.sendText);
    }
    void vscode.window
      .showInformationMessage(
        "Complete login in the terminal, then click Retry.",
        "Retry"
      )
      .then((choice) => {
        if (choice === "Retry") {
          void this.restart();
        }
      });
  }

  /** 📎: VS Code file picker. Images are attached; other files insert their path. */
  async pickAttachment(): Promise<void> {
    const picked = await vscode.window.showOpenDialog({
      canSelectMany: true,
      canSelectFiles: true,
      canSelectFolders: false,
      defaultUri: vscode.Uri.file(this.workspaceCwd()),
      openLabel: "Attach",
    });
    if (!picked || picked.length === 0) {
      return;
    }
    const fsPaths = picked.map((u) => u.fsPath);
    const images = fsPaths.filter((p) => imageMimeForPath(p));
    const others = fsPaths.filter((p) => !imageMimeForPath(p));
    await this.attachImagePaths(images);
    if (others.length > 0) {
      this.post({ type: "insertPaths", paths: others });
    }
  }

  /** Read image files from disk and hand them to the webview as attachments. */
  private async attachImagePaths(paths: string[]): Promise<void> {
    for (const p of paths.slice(0, MAX_IMAGES)) {
      // Only absolute paths to image files (what a drop or the picker gives).
      if (!imageMimeForPath(p) || !path.isAbsolute(p)) {
        continue;
      }
      try {
        const uri = vscode.Uri.file(p);
        const stat = await vscode.workspace.fs.stat(uri);
        if (stat.type !== vscode.FileType.File) {
          continue;
        }
        if (stat.size > MAX_IMAGE_BYTES) {
          this.post({ type: "notice", text: `${p} is larger than 10 MB and wasn't attached.`, isError: true });
          continue;
        }
        const bytes = await vscode.workspace.fs.readFile(uri);
        const mimeType = sniffImageMime(bytes);
        if (!mimeType) {
          this.post({ type: "notice", text: `${p} isn't a PNG, JPEG, GIF or WebP image.`, isError: true });
          continue;
        }
        this.post({
          type: "attachImage",
          name: p.split(/[\\/]/).pop() ?? "image",
          mimeType,
          data: Buffer.from(bytes).toString("base64"),
        });
      } catch (err) {
        this.post({ type: "notice", text: `Couldn't read ${p}: ${errorMessage(err)}`, isError: true });
      }
    }
  }

  private workspaceCwd(): string {
    return (
      vscode.workspace.workspaceFolders?.[0]?.uri.fsPath ??
      process.env.HOME ??
      process.cwd()
    );
  }

  private disposeTransport(): void {
    this.pendingApprovals.clear();
    this.pendingQuestions.clear();
    if (this.transport?.mode === "persistent") {
      this.transport.client.dispose();
    } else if (this.transport?.mode === "one-shot") {
      this.transport.runner.cancel();
    }
    this.transport = undefined;
  }

  /** The chat's tab/view was closed: stop its engine. */
  dispose(): void {
    this.disposed = true;
    for (const answer of [...this.confirms.values()]) {
      answer(false); // a command waiting on a Yes/No question ends
    }
    this.hostSub?.dispose();
    this.host = undefined;
    this.targets.clear();
    this.disposeTransport();
  }

  // --- helpers ---

  private post(msg: unknown): void {
    const m = msg as { type?: string; event?: { kind?: string } };
    if (m?.type === "event") {
      this.log(`[post] event:${m.event?.kind ?? "?"}`);
    } else if (m?.type) {
      this.log(`[post] ${m.type}`);
    }
    this.transcript.record(msg);
    if (m?.type === "cleared") {
      this.conv.reset(); // new, resumed or restarted: the commands' history starts over
    }
    if (m?.type === "event" && m.event?.kind === "runFinished") {
      this.pendingApprovals.clear(); // the reply is over; the webview drops the cards
    }
    if (m?.type === "event" && (m.event?.kind === "runStarted" || m.event?.kind === "runFinished")) {
      this.hooks.changed?.(this); // the chat list on remote devices shows who is busy
    }
    if (m?.type === "event" && m.event?.kind === "approvalResolved") {
      // Answered by a rule: nothing left to answer.
      this.pendingApprovals.delete((m.event as { toolCallId?: string }).toolCallId ?? "");
    }
    if (!this.disposed) {
      this.targets.broadcast(msg);
    }
  }

  /** Re-sync a freshly (re)created webview with the already-running engine. */
  private resyncWebview(target: UiTarget): void {
    const send = (msg: unknown): void => {
      deliver(target, msg);
    };
    const msgs = this.transcript.replay();
    msgs.forEach(send);
    this.log(`[resync] restored ${msgs.length} messages`);
  }
}

/** A chat name: one line, no control characters, at most 80 characters. Blank: none. */
export function cleanTitle(title: unknown): string | undefined {
  if (typeof title !== "string") {
    return undefined;
  }
  // eslint-disable-next-line no-control-regex
  const t = title.replace(/[\u0000-\u001f\u007f-\u009f]+/g, " ").replace(/\s+/g, " ").trim();
  return t ? [...t].slice(0, 80).join("") : undefined;
}

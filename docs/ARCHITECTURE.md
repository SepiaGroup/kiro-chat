# Architecture

How Kiro Chat is built, and the engine behavior it relies on. This is the
reference for future work. Everything under "Engine facts" was checked against
a live `kiro-cli` v3 engine on the target machine (an AVX-less Intel Mac).

## The problem and the approach

Kiro CLI's TUI and the Kiro IDE bundle a Bun binary that needs AVX2, so they
die with `SIGILL` on older CPUs. The agent engine itself doesn't need AVX:
`kiro-cli acp --agent-engine v3` starts the Kiro Agent Server (Node.js) and
speaks the Agent Client Protocol (ACP) — JSON-RPC 2.0, newline-delimited, on
stdin/stdout. The extension is an ACP client with its own UI. It never starts
the TUI.

The extension targets **v3 only**. Model/mode switching, approvals, context
breakdown, compaction, checkpoints and most slash commands use v3 extension
methods. Engine detection still knows v1/v2 and a one-shot fallback exists,
but those paths only provide basic chat.

## Components

```
extension.ts ── activates, registers commands, status bar, terminal profile
│
├─ chatViewProvider.ts  ChatViewProvider: manages chat UIs
│    │  - any number of editor tabs (WebviewPanel), one ChatSession each
│    │  - the side bar view (WebviewView, in the Activity Bar container `kiroChat`; the icon is the monochrome `media/activity.svg`, which VS Code colours; the editor title button has a light and a dark copy, `media/button-*.svg`, because menu icons aren't recoloured. All three are the official `kiro.svg` mark with padding), its own ChatSession
│    │  - "current chat" for commands = last-used tab or view
│    └─ chatSession.ts  ChatSession: one conversation
│         - its own engine process (AcpClient), approvals
│         - handles messages from webview/main.ts (onMessage)
│         ├─ chatTranscript.ts  what the chat showed, replayed into a new webview
│         ├─ webCommands.ts     which slash commands a tab runs, and routing (pure)
│         ├─ conversationLog.ts what those commands read about the chat (pure)
│         ├─ ansiSegments.ts    command output colors as style names (pure)
│         ├─ webviewHtml.ts     the page and its CSP
│         └─ webviewInput.ts    validation of what the webview posts
│
├─ terminal/terminalChat.ts  TerminalChat: one text-mode chat per terminal
│    │                       (lifecycle, input routing, prompt, spinner, turns)
│    ├─ remoteActions.ts     what a phone's messages do in the terminal, waiting approvals (pure)
│    ├─ terminalRemote.ts    the chat as remote access sees it: transcript, phone messages (pure)
│    ├─ approvalPrompt.ts    approval keys and screens, queue (pure)
│    ├─ questionPrompt.ts    the agent's questions: choices, typed answer, checklist (pure)
│    ├─ toolLog.ts           tool call lines, diffs, completion (pure)
│    ├─ menuState.ts         the "/" menu under the prompt (pure)
│    ├─ sessionConfig.ts     the engine's session settings (pure)
│    ├─ localCommands.ts     dispatcher + help/model/effort/autopilot/tools/config/resume (pure)
│    ├─ terminalCommands.ts  the other slash commands (TerminalCommands)
│    ├─ slashCommands.ts     command specs, parsing, the "/" menu
│    ├─ lineEditor.ts        raw-input line editor (history, multi-line, footer)
│    ├─ ansiMarkdown.ts      streaming markdown → ANSI
│    ├─ ansi.ts              escape helpers, width/fit/wrap
│    └─ imagePaths.ts        finds dragged image paths in a prompt
│
├─ acpClient.ts      ACP transport: spawn, JSON-RPC, approvals (+ consent rules), questions, steering, ext methods
├─ approvalRules.ts  approval rule choices + folder checks (shared with the webview)
├─ questions.ts      the agent's questions: parse `_kiro/userInput`, build the answer text
├─ editorContext.ts  open/active editor files as a prompt context item (paths only, off by default)
├─ diagnosticsContext.ts  the editor's errors as a prompt context item: filter (open + edited files, severity, source, no bin/obj/generated), group by file, merge repeats, caps, text, notice; the `DiagnosticsSource` interface (pure)
├─ editedFiles.ts    files the agent edited, from its tool events (pure)
├─ quietWait.ts      wait for change events to go quiet, with a floor, a ceiling and a "slow" callback (pure)
├─ extSettings.ts    the extension settings a chat may change (allow-list, validation) and the `/diagnostics` argument parser (pure)
├─ renameTool.ts         the semantic_rename request: validation, finding the symbol, plan checks, the approval card, the answer (pure)
├─ folderDefaults.ts     auto/on/off for the settings that default to on in C# folders, and how a value resolves (pure)
├─ lspConfig.ts          the engine's `.kiro/settings/lsp.json`: the C# entry, and the plan to create a file or add C# to one, keeping its other languages (pure)
├─ lspCheck.ts           the prerequisite check for the C# language server (C# extension, its Roslyn, .NET SDK, a solution) with injected commands (pure)
├─ roslynLauncher.ts     where the C# extension keeps Roslyn, minimum versions, the `kiro-roslyn` launcher text and the gate config (pure)
├─ roslynGate.ts         the gate's LSP framing (bounded memory), hold logic and the sorting of references replies (pure)
├─ csharpSetupPlan.ts    what one run of the C# setup writes, and the one question that lists it (pure)
├─ fsListDir.ts          lists a folder for the project search; no vscode, the gate bundles it
├─ roslynGateMain.ts     the gate program the engine starts as `kiro-roslyn`: starts Roslyn, relays stdio (bundled to dist/roslynGate.js)
├─ diagnosticsTool.ts    the answer to the engine's get_diagnostics tool: path checks, per-file diagnostics, caps (pure)
├─ steeringFile.ts       the steering file the C# setup writes: use the code tool's results, check changes, then build (pure)
├─ diagnosticsAdvice.ts  what to tell a C# user whose background analysis covers only open files (pure)
├─ fileMentions.ts   `@file:path` → <attached_file> text in the prompt
├─ eventMapper.ts    engine updates → normalized ChatEvent (types.ts)
├─ uiTargets.ts      the screens one chat shows on (desktop webview, remote browsers): who gets what, when
├─ remote/           remote access (see "Remote access" below)
│    ├─ remoteAuth.ts    pairing code, device records (hashes only), cookies, rate limit
│    ├─ remotePolicy.ts  allow-list of what a remote device may send, and the shape it gets through in
│    ├─ eventLog.ts      numbered, bounded log of a chat's messages (catch-up after a dropped connection)
│    ├─ remoteSnapshot.ts what a phone gets: the end of a long chat, long tool output cut
│    ├─ remoteServer.ts  loopback HTTP server: page, pairing, SSE streams, messages
│    ├─ remotePage.ts    the HTML and security headers
│    ├─ assets.ts        the fixed list of files served from media/
│    ├─ qr.ts            QR encoder (byte mode, L or M, versions 1 to 10) and SVG output; qr.vectors.ts has reference codes for its tests
│    ├─ pairingCard.ts   the HTML of the card with the QR code and buttons
│    ├─ tailscale.ts     find the CLI, read status, `tailscale serve` on/off, the tailnet address (command runner injected)
│    └─ remoteController.ts  (vscode) start/stop, status bar, pairing link, devices, settings
├─ errorAdvice.ts    tidy a failed prompt's message, add a hint (login, session, network, rate limit); the TUI's wording
├─ jsonLineParser.ts newline-delimited JSON, tolerant of non-JSON lines
├─ oneShotRunner.ts  fallback: `kiro-cli chat --output-format stream-json` per turn
├─ detect.ts         whoami, engine list + health check, models, sessions
├─ enginePrep.ts     cached cli-path/login/engine detection for terminal chats
├─ sessionList.ts    which saved sessions Resume offers (both UIs)
├─ format.ts         small shared formatters (also used by the webview)
├─ cli.ts            find kiro-cli, run it, sanitized env
└─ config.ts         reads kiroChat.* settings; writes the few the ⚙ panel and `/diagnostics` may change (`setExtSetting`, desktop page only, `remotePolicy` refuses it); maps VS Code's diagnostics to the pure snapshot and reads source lines

webview/ (bundled to media/webview.js, runs inside the webview)
├─ main.ts           startup, composer, busy/starting state, routes host messages
├─ ui.ts             shared: VS Code API, state, main elements, DOM helpers, panels
├─ messages.ts       user prompts and streamed markdown replies
├─ toolCards.ts      terminal-style tool cards (paths, status, diff, output)
├─ approvalCard.ts   approval card (choices, rule list, folder, reason)
├─ questionCard.ts   the agent's question (choices, own answer, checklist)
├─ steerNotes.ts     the status line under a message sent mid-reply
├─ attachments.ts    image attachments, drag-and-drop, paste
├─ dropPaths.ts      pure: paths and image types from a drop (tested)
├─ commandPicker.ts  "/" picker and argument hint
├─ contextCard.ts    context meter and its hover card (breakdown, Compact)
├─ resumePanel.ts    Resume panel
├─ settingsPanel.ts  ⚙ Settings panel, model and mode dropdowns
├─ markdown.ts       self-contained markdown → HTML (no dependencies)
└─ lineDiff.ts       LCS line diff for tool-card `+`/`-` rendering
media/webview.css  styles (VS Code theme variables only)
```

Pure modules (no `vscode` import) are unit-tested with `node --test`.
`tsconfig.test.json` compiles only the tests and what they import, so the
webview's DOM modules stay out of the Node test build.
`chatViewProvider.test.ts` tests the tab manager against a small fake `vscode`
module.

## Chat lifecycle (webview)

1. A tab or the side bar view is created. `ChatSession.attach()` sets the HTML.
2. The webview script loads and posts `ready`. The session then starts its
   engine (`ensureStarted`): find `kiro-cli`, `whoami`, resolve the engine,
   spawn `kiro-cli acp --agent-engine v3 --auth-method cli`, `initialize`,
   then `session/load` (if reopening) or `session/new`.
3. After start it syncs `autopilot` (and `defaultModel` for new sessions) with
   `session/set_config_option`.
4. Every engine event is posted to the webview as `{type:"event", event}` and
   recorded in the session's transcript.
5. The webview stores the current `sessionId` with `vscode.setState`. VS Code
   keeps that state with the tab/view, so after a window reload
   `deserializeWebviewPanel` (tabs) or `resolveWebviewView` (side bar) gets it
   back and the session reopens it. If the load fails, it starts a new session.
   A renamed chat (`/title`, handled in `ChatSession` before the prompt reaches
   the engine, or **Rename Chat…**) keeps `title` and `defaultTitle` in the
   same state (posted as `titleState`, desktop only). VS Code restores a tab
   with the title it had, so `defaultTitle` is the name a reset goes back to
   and keeps the tab numbering right. `ChatSessionHooks.renamed` sets
   `WebviewPanel.title` or `WebviewView.title`; `changed` updates the remote
   list; `_kiro/session/rename` renames the session for Resume. Only the
   `/title` renames from a chat tab's page or a remote page (a terminal chat's
   phone sends it to the agent).
   The tab's right-click menu has Rename Chat on every webview tab
   (`resourceScheme == webview-panel`): VS Code 1.98 sets no context key with
   the clicked tab's view type. The command gets `{ groupId, editorIndex }`;
   the API has no group ids, so `clickedChat` looks at that index in every
   group for a Kiro chat tab and matches the panel by title and column.
6. If the side bar view is moved and VS Code rebuilds its webview, the same
   `ChatSession` replays its transcript into the new webview (`resyncWebview`).
   The transcript lives in memory only, at most 20,000 messages and 32 M JSON
   characters per chat (`chatTranscript.ts`; 32 to 64 MB, as V8 keeps some text at
   two bytes per character). Over that, pasted images in the
   oldest messages are dropped first (a notice says so), then the oldest
   messages. Remote devices get only the end of it as their snapshot
   (`remote/remoteSnapshot.ts`, see Streams below).
7. Closing a tab disposes its session and kills its engine. The conversation
   stays on disk and appears under Resume.

Slash commands typed in a tab run the terminal chat's code
(`LocalCommands` / `TerminalCommands`) with a `ChatHost` made by
`ChatSession.commandHost()`. `webCommands.ts` (pure) routes a line the way the
terminal chat does and lists the commands a tab runs (the picker uses the same
list). `conversationLog.ts` (pure) keeps what the commands read (settings,
engine commands, tool groups, MCP servers, transcript, turn stats).
`print()` goes to every screen of the chat (the tab and the remote pages, which
share one stream per chat, so one device cannot be singled out), as
`commandOutput` with the ANSI colors turned into style names
(`ansiSegments.ts`, pure). It is not recorded in the transcript (a reload
doesn't show it), but the remote event log keeps it for a reconnect. A
command's y/n question is a `confirm` / `confirmAnswer` pair; the first answer
wins and `confirmDone` removes the card elsewhere. Lines from a remote device
run as commands too, but through an allow-list (`remoteCheck` in
`webCommands.ts`): a command is refused for a remote device until it is added
there, so a new command is safe by default. Left out is what acts on the Mac
itself (an editor, terminal or dialog there, a file written to a path the
device names, a path read into the context, the clipboard). `autopilot`,
`tools trust-all|reset` and `set autopilot` also need the `approve` permission,
which the server hands to `ChatSession.send` (as `granted`) for this check;
`/set` is limited to `REMOTE_SET_IDS`. A remote Restart asks with a confirm
card, not the modal dialog on the Mac. Confirm questions have their own ids,
a 5 minute timeout (then No), and end as No when no screen got them
(`UiTargets.broadcast` says whether one did), so a command never waits forever.

The chat's `ready` message carries `slash: true`, and a page turns on
`body.slash-chat` from it (rule buttons, Restart, Resume, new tab, Settings and
the "/" menu). That is only how the page looks. What runs is decided on the
extension side: `remotePolicy.ts` bounds each message, and a terminal chat
(`RemoteActions`) does nothing for `restart`, `newTab`, `resumeSession`,
`loadSession`, `confirmAnswer` or settings other than Model and Effort. An
approval is answered in full (rule, folder, reason), like in a chat tab.

The webview's messages are handled in `ChatSession.onMessage` (the
`switch` on `msg.type`) and `webview/main.ts` (the `message` listener); those
are the source of truth for the message names.

## Remote access

A browser on another device shows and drives a webview chat while the engine
keeps running here. Plan and decisions: `docs/REMOTE-CONTROL.md`.

- `RemoteController` starts a `RemoteServer` bound to 127.0.0.1 (a tunnel such
  as Tailscale carries traffic to it). The page is the chat webview's own
  HTML and `webview.js`; `media/remoteShim.js` (built from
  `webview/remoteShim.ts`) stands in for `acquireVsCodeApi`: it pairs, picks a
  chat, reads the chat's messages from an `EventSource` into `message` events
  and posts the page's messages with `fetch`. Its decisions (pairing link,
  which chat to open, texts) are in `webview/remoteBoot.ts`.
- The page never reads layout per message (`webview/ui.ts`). Each message
  used to read `scrollHeight` (to scroll to the end, or to see if the user had
  scrolled up), which makes the browser lay out the whole chat. Replaying a
  long chat was quadratic: 2,800 messages took 8.5 s in WebKit on a Mac
  (more on a phone). Now `isAtBottom` is kept from scroll events and
  `scrollToEnd` scrolls once per animation frame; the same replay takes 73 ms.
  The desktop webview uses the same code. A scroll event can come after more
  content was added (our own scroll, then a message, then the event), so only
  a move up leaves "at the end" (`atEndAfterScroll`); a user scroll before the
  frame cancels the pending scroll; a `ResizeObserver` keeps the chat at its end
  when it changes size (keyboard, rotation); output boxes are not observed, and
  starting to track one reads nothing (it read `scrollTop` once per tool card:
  664 forced layouts in one phone replay). `layoutReads.test.ts` fails if a
  layout read (`scrollTop` included) is added anywhere else in `src/webview/`.
- The page also keeps itself small (`webview/pageTrim.ts`): the shim adds up
  the JSON size of each message it delivers, one total per prompt
  (`PageBudget`; what came before the first prompt is a group of its own,
  even when it draws nothing, and the page removes the same group the budget
  drops). A tool card's repeated updates count only what they add
  (`UpdateSizes`). Over 2 M characters, it takes the oldest group off the page
  (`trimTurns`, `removeOldestTurn`: everything up to the next `.msg.user`),
  until it is under again, and puts the "Earlier messages are only shown on
  the Mac." line (`.earlier-note`) at the top. The server's notice with that
  text becomes the same line. The current prompt is never taken off, nor are
  waiting cards (`.approval`, `.cmd-confirm`) or the spinner. While the user
  has scrolled up, it waits until 4 M, then keeps the text in view in place
  (`overflow-anchor: none` in `remote.css`, so Chrome's scroll anchoring
  doesn't correct it a second time). A new prompt scrolls the page to its end
  anyway, as on the desktop. A `snapshot` or `cleared` resets the counts.
- `ChatSession` implements `RemoteChat` (`snapshot()` from the transcript,
  `subscribe()` as a ready remote target, `send()` for a checked message).
  `UiTargets` keeps the desktop webview and the remote listener apart: the
  desktop gets messages at once, a remote listener is always ready.
- Phone layout (`media/remote.css`): the `--vscode-*` colours are defined there (dark, and light by `prefers-color-scheme`) because a browser has no theme; the shim adds `remote-page` to `<body>`, which hides what a remote device cannot do (Resume, Restart, ＋, Autopilot, memory, content, remote switch, rule buttons on approvals). On touch screens Enter adds a line (the shim sets `enterToSend` false in `ready`). The page height follows `visualViewport` (iOS keyboard), with safe-area padding.
- Streams: `GET /api/chats/:id/events`. A new stream gets a `snapshot` marker
  event (the page clears itself), the end of the transcript, then a `sync`
  event whose id is where live messages continue. `remoteSnapshot` keeps
  `ready` and the latest state messages, and of the rest at most 2 M JSON
  characters and 3,000 messages from the end, moved forward to the first
  prompt in that part (so the first turn is whole) when that prompt is in the
  older half of it (otherwise the page starts mid-reply rather than drop most
  of the budget), plus approvals and questions still waiting. When it cuts, a
  notice comes first. Every message to a phone, snapshot, live and catch-up,
  is the JSON from `remoteJson`: `lightenForRemote` keeps the end of tool
  output over 8,000 characters (a card shows the last 4,000), leaves out a
  diff over 256 K characters, a prompt's images over 1 M base64 characters
  and prompt text past 200,000 characters (each with a line saying so); a
  message still over 1 M characters (a field no rule covers) becomes its tool
  card's id, status and title, or a notice. Waiting approvals and questions
  always go whole. A message that doesn't serialize is skipped with a log
  line, so it can't stop the stream for every device. The `EventLog` keeps
  that JSON, so a catch-up sends the same text. A reconnect sends `Last-Event-ID` and gets
  only what it missed from the bounded `EventLog`; ids carry a random epoch, so
  an id from before an extension restart means a new snapshot.
- A remote device is paired by a one-use 10-minute code in the link's
  fragment, exchanged for an `HttpOnly; SameSite=Strict` cookie (`Secure` when
  the request came through a proxy). Only a hash of the cookie value is stored
  (in SecretStorage). Every `/api` request needs the cookie and a same-origin
  request; messages pass `remotePolicy.ts`, an allow-list that bounds each
  field. A paired device is trusted as the owner: it may send approval rules,
  Autopilot and the other Settings options (`autopilot` needs `approve`),
  restart, resume, new tab and "/" commands. Not allowed: login, the remote
  switch, attachments and anything that opens something on the Mac.
- Both kinds of chat take any approval option from a remote device. An invalid
  folder makes `AcpClient.respondToApproval` throw and the request stays
  waiting. A terminal chat keeps Autopilot and the other settings to itself.
- Whoever answers an approval, `ChatSession` posts `approvalResolved` with a
  label ("Allowed from <device>" or "on the desktop"), so the other screens
  drop their card and say who answered. Questions already did this.
- Terminal chats: each `TerminalChat` owns a `TerminalRemote`
  (`terminal/terminalRemote.ts`, pure), which implements `RemoteChat` with its
  own `ChatTranscript`. The terminal posts what it shows as webview messages
  (`ready`, `userMessage`, every engine event, `cleared` on /clear, /new,
  /resume and /restart), so the phone's page needs nothing new. `TerminalChats`
  lists them; `RemoteController` serves the chat tabs and then the terminals.
  A phone's message goes to `TerminalChat.fromRemote`: prompts and steering go
  straight to the engine (no local `/` commands, no image paths read), an
  approval is answered with any option and `ApprovalPrompt.resolved` takes the
  card off the terminal, a question likewise (`QuestionPrompt.answered`).
  Answers typed in the terminal post `approvalResolved` / `questionResolved`
  with "in the terminal" (`questionResolved` has an optional `label` for this).
  The routing and the busy rules are in `terminal/remoteActions.ts` (pure);
  a phone's `/compact` runs the terminal's own `/compact`.
- Memory: every terminal chat keeps its `TerminalRemote` transcript from the
  start, also while remote access is off, so a phone that joins later sees the
  conversation. It has the chat tabs' limits (about 32 MB per chat, see above).
- A message route answers 204 once the chat has the message, waiting at most
  1 s (`handOver`): a prompt's `send()` lasts until the reply ends, which would
  hold the phone's request open and run past the hub's 8 s call deadline for a
  chat in another window.
- Tailscale: after the server listens, `TailscaleServe.expose` runs `tailscale serve --bg --https=8443 http://127.0.0.1:PORT` (8443 so 443 stays free for the user's own serves; Tailscale allows 443, 8443, 10000) and the link is `https://<dns-name>:8443/#k=…`. `serve status --json` is read first, and a port used by anything but a single loopback proxy is refused. Stop runs `serve --https=8443 off`, only if this extension set it up; after a crash the stale mapping points at a dead port and is overwritten at the next start. `allowedHosts` is the tailnet name only (plus loopback). If Serve is not enabled on the tailnet, the command prints an enable URL and waits, so it runs with a timeout and the URL is shown as a button. Without Tailscale the server still runs for this Mac.
- **Several windows.** Each VS Code window is its own extension host with its own `RemoteController`, so remote access has to join them. Every window with remote access on runs its own loopback `RemoteServer` and lists itself with `WindowRegistry` (`windowRegistry.ts`): one file per window in `<globalStorage>/remote/windows/` (id, name, port, pid) plus a `hub.lock` and a `link-token` (random, mode 0600, shared by the windows). The lock and the token are written whole to a temp file and `link`ed into place (fails if it exists, so one winner, and nobody reads a half-written file); window files are renamed into place. A stale lock is moved aside before it is removed and put back if it turns out to be a new one, so a window cannot remove the lock another just took. Files carry the Mac's boot time: one from before a restart is stale even if its pid is in use again. A window whose pid is gone is dropped, a lock whose window is gone is stale, and temp files over a minute old (a window died while writing) are removed. A 2.5 s tick in each controller keeps its file, takes the lock when there is no live hub, and (on the hub) follows the windows listed.
  - The **hub** is the window holding the lock. Only it answers the page and `/api/*` (`publicApi`), runs `tailscale serve`, owns pairing and the device list, and merges chats: its own plus those of `MemberConnection`s (`memberLink.ts`), one per other window, ids `<windowId>.<chatId>`. A phone's stream of another window's chat is that window's own SSE stream passed through byte for byte, so its `Last-Event-ID` stays valid even if the hub changes. A phone's message is checked by the hub's policy, sent to the other window with the permissions it was checked against, and checked again there.
  - The other windows answer under `/internal/` (chat list and its stream, a chat's stream, messages), only for a loopback Host and `Authorization: Bearer <link-token>`. Everything else gives 404. Their streams are not counted as devices. Hub-only extras (`HubApi`: a new pairing link, list and remove devices) let any window offer **Show Remote Access Link** and **Remove Remote Device…**.
  - When the hub window closes or stops, its file and lock go (a crash is found by pid), the next tick of another window takes the lock, loads the device list from SecretStorage again and shares the address; pages reconnect to the same tailnet name and their cookies still match the saved devices. A window that is not the hub never touches Tailscale. As a second guard `TailscaleServe.expose` refuses a proxy to another local port that still answers (a window of an older version, say), and overwrites one to a dead port (left by a crash).
  - Tests: `windowRegistry.test.ts` (files, stale entries, the lock) and `hub.test.ts` (two real servers: merged list, streaming with catch-up, messages, policy twice, auth, counts, a window leaving). The controller's own wiring needs VS Code and is checked by hand (TEST.md).
- The pairing card is a webview panel (`pairingCard.ts` builds its HTML, `remoteController.ts` owns it). Showing it issues a new one-use code (the old one stops working); the link lives in the controller, and the page can only post button names. It is closed when a device pairs or remote access stops. `qr.ts` is a small encoder written for this (about 350 lines). Its tests compare it module for module with another encoder (segno 1.6.1) for every version 1 to 10 at L and M and all eight masks, but only for codes that fill their version: segno adds a stray zero byte before the pad bytes, so shorter codes are checked against the standard's padding rule instead (`dataCodewordList`), and the penalty score is checked against segno's. The codes also decode exactly in OpenCV (all versions, padded and full) and from a screenshot of the card.
- The settings (`kiroChat.remote.*`) have machine scope, so a workspace
  cannot turn remote access on; it also refuses to start in an untrusted
  workspace.

## Terminal chat

Each terminal is a `vscode.Pseudoterminal` backed by a `TerminalChat` with its
own `AcpClient`. Output is printed as whole lines. `print()` erases the prompt,
writes, then redraws it. The prompt shows context use (`17% >`, or `17% !>`
with Autopilot on). The "/" menu is drawn as a footer below the prompt, one
row per item, fitted to the terminal width. Slash commands are defined once in
`slashCommands.ts`: `<arg>` is required, `[arg]` optional. Unknown commands
are never sent to the model.

## Engine facts (v3, verified)

Transport:
- `kiro-cli acp` with `--agent-engine v3` accepts only `--agent-engine` and
  `--auth-method`. It rejects `--model`, `--trust-all-tools`, `--agent`, etc.
  Model and autopilot are set per session with `session/set_config_option`.
- stdout is clean JSON-RPC, stderr has `[INFO]`/`[ERROR]` logs.
- `initialize` → `session/new` (`{cwd, mcpServers: []}`) or `session/load`
  (`{sessionId, cwd, mcpServers: []}`). `session/load` replays the history as
  `session/update` notifications before it returns, so the UI is cleared first.
  Loading an unknown session ID doesn't fail; the client then has an empty
  session.
- `session/prompt` resolves when the turn ends with a `stopReason`
  (`end_turn`, `cancelled`, `refusal`, …); the client reports it in
  `runFinished` and always emits `runFinished`, also when the request fails.
  `session/cancel` (a notification) stops it with `stopReason: "cancelled"`.
- Request timeouts: `initialize`/`session/new` 120 s, `session/load` 180 s,
  `set_mode`/`set_config_option` 30 s. `session/prompt` and extension methods
  have none. `dispose()` sends SIGTERM, then SIGKILL after 3 s.
- The client advertises no `fs` or `terminal` capabilities, so the engine
  uses its own. Any other engine request gets JSON-RPC `-32601`.
- `session/set_mode` switches mode (vibe/plan/…). `session/set_config_option`
  sets `model`, `autopilot` (`on`/`off`), `effortLevel`, `memoryReflection`,
  `contentCollection`. Setting `model` to an invalid name isn't rejected.
- The engine starts with autopilot `on`, so the client always syncs it to
  `kiroChat.autopilot`.

Events (`session/update` and `_meta.kiro`, mapped in `eventMapper.ts`):
- `agent_message_chunk`, `user_message_chunk`, `tool_call`, `tool_call_update`
  (with diffs and `rawOutput`), `available_commands_update` (commands, agents,
  skills), `config_option_update` (settings schema + current values).
- `session_info_update` kinds: `context_usage` (percent, tokens, compaction
  threshold), `turn_completion` (credits, elapsed time, request IDs),
  `user_message_id_assigned` (the ID `/rewind` reverts to),
  `pending_interaction` (tool approval), `focus_update` (title and status).
- Tool approvals arrive as the server request `session/request_permission`
  with options `accept`, `always-accept`, `reject`, `always-reject` and
  `_meta.kiro.consent` (`capability` such as `fs_read`, `fs_write`, `shell`,
  `web_fetch`, `mcp`; `resource`; `workspaceRoot`). A compound shell line is
  asked once per command: same `toolCallId` and title, with
  `consent.triggeringResource` (the command) and `consentRound` (1, 2, …).
- The client answers with the chosen `optionId` and a response
  `_meta.kiro`: `consent: {capability, scope, resource?, workspaceRoot?}`
  and, for deny-once, `rejectionReason` (the engine reads it even without
  consent and passes it to the agent; verified). `scope` is `session` |
  `workspace` | `user` | `invocation`. Without a `resource`, allow-always
  saves a session rule for the exact file/command only.
- The approval UI follows the kiro-cli TUI (`tui.js`): Allow / Create allow
  rule… / Deny / Deny with reason / Create deny rule…. The rule list
  (`approvalRules.ts` `buildRules`) is exact match, command pattern (shell:
  `cat *`), folder (file changes, allow only: an editable folder, checked
  like the TUI by `checkFolder`, sent as `folder/**`) and entire tool
  (`*`). Allow-once sends `scope: "invocation"`. Rules are always `session`
  scope here (the TUI can also save `workspace`/`user` rules; not
  implemented). Unlike the TUI, one-word commands also get the pattern
  (`head` → `head *`); the engine's `head *` matches a bare `head`.
- After an entire-tool rule, `AcpClient` answers other approvals already
  waiting for that tool (same capability, workspace and session) with
  allow/deny once and emits `approvalResolved`, as the TUI does; the engine
  doesn't re-check them.
- Verified live: after "cat \*" another `cat` isn't asked but `ls` is; after
  "head \*" neither `head` nor `head -3`; entire tool on command 1 of
  `find …; ls` skips `ls`; after a `src/**` folder rule a write to
  `src/two.txt` isn't asked but `lib/three.txt` is. The resource must cover
  the command being asked about, or the engine asks again (in a loop).
- `_meta.kiro.trustClassifier: {decision: "prompt", reason}` is the reason a
  person should look at the call; shown on the card.
- The engine decides per command whether to ask at all (e.g. `wc`, or `head`
  after `echo`, aren't asked).
- File writes are followed by a separate "Review changes" approval with only
  Allow/Deny and no consent info.
- Questions: `initialize` carries `clientCapabilities._meta.kiro.userInput:
  true`. The engine then asks with the server request `_kiro/userInput`
  (`{sessionId, toolCallId, question, options: [{title, description?,
  recommended?, subOptionsLabel?, subOptions?}]}`) and the client answers
  `{action: "answered", answer: "<option title or typed text>"}` or
  `{action: "dismissed"}`. An option with sub-options is answered
  `"title [sub1, sub2]"`, like the TUI. Without the capability the engine
  turns a question with options into a `session/request_permission` whose
  options are all `allow_once` (the UI can only show "Allow") and skips one
  without options. Only some modes have the tool (Spec does; Vibe and Plan
  just ask in prose). On cancel or turn end the client drops the question.
- Prompt extras: `session/prompt` accepts `_meta.kiro.displayText`. The engine
  sends the real prompt to the model but shows (and replays on resume) the
  display text. `@file:path` is expanded by the client, as the TUI does:
  `<attached_file path="…"> text </attached_file>`; the display text keeps
  what was typed. Verified live.
- Context items: a `resource` block with `text` in `session/prompt` reaches the
  model as a `## <uri>` section of the user message, and a resumed session
  still shows only the typed text. We use it for the editor's open and active
  files (`editorContext.ts`), sent when they change. The engine's own
  `_kiro/workspace/active_file` and `currently_open_files` requests are only
  made for `#[[currentlyOpenFiles:active|all]]` mentions in custom-agent
  prompts and steering documents, never for a chat prompt (verified live: they
  are not expanded in user text), so we don't answer them. Its own environment
  note says no files are open, hence the sentence in our text.
- Diagnostics: a `resource` block with `uri: "vscode-diagnostics"` and `text`
  reaches the model like the editor-context one (verified live: the agent read
  an identifier out of it). `AcpClient.addDiagnostics` adds it when
  `DiagnosticsSource.enabled()` is true and the text changed since the last
  prompt. If everything reported has been fixed, a "none now" block goes out
  once. `config.ts` implements the source from `vscode.languages.getDiagnostics`
  for the whole folder (`kiroChat.diagnosticsScope` `workspace`, the default) or only the open tabs (`open`); files the agent edited (`EditedFiles`, fed from
  `toolCall`/`toolUpdate` events with an `edit`/`delete`/`move` kind or a diff) are listed first and labelled, then open files, then the rest. They also decide when a prompt waits for the language server.
  Which tool kind the engine gives its file-writing tools was not checked live;
  the diff in the event counts as well, so edits show up either way.
  After an edit, a prompt within 15 s waits for `onDidChangeDiagnostics` to go
  quiet (at least 0.6 s, quiet for 0.4 s, at most 2.5 s; the chat says so past
  0.8 s) because Roslyn needs a moment. `waitForQuiet` says why it ended (`quiet`, `timeout`, `aborted`): after a timeout the block gets a "may be incomplete" line and "none now" is replaced by "none yet" (the earlier errors may not be fixed), after an abort the next prompt waits again. Only `onDidChangeDiagnostics` events for files inside the chat's folder (and not build output) count, so a noisy server elsewhere can't keep the wait going. `cancel()` during that wait aborts it
  and the prompt is never sent (nothing reaches the engine, so no
  `session/cancel`). While it waits `running` is already true, so `steer()` is
  refused with a message.
- Client tool `get_diagnostics` (verified live, kiro-cli 2.24.1): `initialize`
  with `clientCapabilities._meta.kiro.clientToolGetDiagnostics: true` makes the
  engine offer the model a tool titled "Get Diagnostics" (tool call kind
  `read`, `locations` the absolute path). The engine then sends the request
  `_kiro/tool/get_diagnostics {sessionId, paths}`. `paths` are the model's own
  strings: relative when the user wrote a relative name, absolute when the
  model chose. The engine hands the model the JSON of the whole response, so an
  extra field (`sourceLine`) arrives too and a JSON-RPC error reaches the model
  as the tool's failure. The model correctly turned the 0-based `range` into a
  1-based line. The capability is read once, at `initialize`: turning the
  setting on in a running chat does not add the tool, but a window reload
  (`session/load`, then `initialize` again) does. A restart (new session) also
  does but ends the conversation.
  `AcpClient.answerGetDiagnostics` answers after the same wait for the language
  server as a prompt. That wait is one shared promise (`pendingSettle`): parallel
  calls all wait for it, and a `cancel()` during it still cancels the turn and
  answers the tool with an error; after a timeout the answer's `message` says
  the list may be incomplete. `buildToolResponse` (pure) checks the paths:
  inside the chat's folder, at most 20 files, no control characters, two
  spellings of one file answered once. It returns errors and warnings (the agent
  asked), never info or hints, at most 30 per file and 50 in all; a file left
  out by the total cap goes in `errors` (an empty list would read as clean).
  Source lines are read only for files whose real path (symlinks followed) is
  inside the folder (`insideReal`).
- The agent does not build or call get_diagnostics after an edit unless told
  (verified: three runs, tool on and off, "I didn't build or run anything";
  with one sentence added it called get_diagnostics, then ran the build).
  Without the word "first" the order varied (one chat built, then checked).
  With the note saying to check first and only then build, 5 of 5 runs did
  (3 creating a project, 2 editing one). A check takes under a second, a build
  longer, and a clean check is what justifies the build. "…and only then run
  the project's build, if it has one": 4 of 4 runs checked first, and in a
  project with no build step the agent did not look for one. This used to be a
  note `AcpClient` added to the first prompt of a chat; it is now a line in the
  steering file the C# setup writes (`steeringFile.ts`,
  `.kiro/steering/kiro-cli-chat-extension.md`), so Kiro Chat adds no instructions to
  prompts. The engine loads workspace steering with `inclusion: always` into
  every chat (read in the bundle: `.kiro/steering/*.md` and `AGENTS.md`;
  inclusion `always`, `fileMatch`, `manual`, `auto`). Its other line says to
  use the code tool's C# results without a text search: in a new chat on
  Altimeter the agent ran find_references and grep without it, and only
  find_references with it. `fileMatch` was not used because it applies only
  once a matching file is in context, after the agent may have searched. A
  skill was not used because the model loads one only when it judges it
  relevant. The file is worded "if you have the get_diagnostics tool" so it is
  true with diagnostics off and in other clients.
- How the engine runs a language server (read in the 2.24.1 bundle):
  `isBinaryAvailable` checks the command with `which` (`where.exe` on
  Windows), then `spawn(command, args, { cwd: workspaceRoot, detached:
  platform !== "win32" })` with no shell, where `workspaceRoot` is the chat's
  folder. It stops one with `shutdown`, `exit`, then `process.kill()`, also
  from a `process.on("exit")` handler. Node's `spawn` without a shell on
  Windows finds only `.exe`/`.com` programs and refuses `.cmd` files, so
  `where.exe` would find `kiro-roslyn.cmd` and the start would fail; the
  Windows `lsp.json` entry is `cmd /d /c kiro-roslyn` (`csharpPreset`).
  `roslynGate.process.test.ts` starts the real launcher exactly this way in
  front of a fake Roslyn, also in the Windows CI job.
- The gate, probed against Roslyn 5.14 with no engine: a project with broken
  XML still gets `workspace/projectInitializationComplete` (1.0 s, after an
  error in `window/logMessage`), and one with a missing package after 1.8 s,
  so a failed load does not stall the first lookup; the 45 s cap is for a
  Roslyn that hangs, and then the gate writes a line to stderr (the engine
  logs it). SIGTERM to the gate leaves nothing behind (Roslyn and its `dotnet`
  BuildHost exit). After `shutdown` and `exit` Roslyn replies but keeps
  running while its stdin is open, so the gate ends Roslyn's stdin on `exit`
  and kills it after 5 s. It exits on Roslyn's `close` (stdout read to the
  end). Frames over 8 MB are streamed through, not buffered, and end the hold
  so the order is kept; unreadable frames are held with the rest.
- Multi-root: every chat runs in the window's first folder (`workspaceCwd`,
  `terminalChat.cwd`), so the startup advice and the auto settings look there.
  The setup command can set up any folder; only the first one's chats use it.
- Renames: the code tool's `rename_symbol` vs `semantic_rename` (verified
  live, kiro-cli 2.24.1, a copy of Altimeter, `ClassOfService` to
  `CabinClass`, `semantic_rename` backed by Roslyn through the gate in place
  of VS Code's provider). Both made the same 46 edits on the same lines in 11
  files, and the solution built. `rename_symbol` asks one approval titled
  "Code Intelligence" with no word of what changes, then writes the files
  itself; in Supervised mode (autopilot `off`) no "Review changes" follows, so
  the change can't be rejected. `semantic_rename` showed Kiro Chat's card with
  the files and counts, then the engine's "Review changes"; Reject put all 11
  files back. So the steering file sends renames to `semantic_rename`. In the
  engine's default autopilot `on`, neither has a review step.
- Folder defaults (Kiro Chat's own rule, `folderDefaults.ts` and
  `config.ts` `featureOn`): `shareDiagnostics`, `semanticRename` and
  `codeIntelligence` are `auto`/`on`/`off` (old `true`/`false` read as
  on/off), resource-scoped. `auto` is on only when the chat's folder is an
  open workspace folder (or inside one), the workspace is trusted, and
  `findProjectFile` finds a `.sln`, `.slnx` or `.csproj` within three levels
  (at most 400 folders read, result cached 30 s per folder; it is asked per
  prompt). A chat with no folder runs in the home folder, so `auto` is off
  there. The ⚙ panel and `/diagnostics` write `on`/`off` with
  `ConfigurationTarget.WorkspaceFolder`, or to user settings outside a folder.
- Code Intelligence (the engine's `code` tool, verified live, kiro-cli 2.24.1,
  kas 2.24.1, `AcpClient` and a raw ACP client against the real engine). The
  engine offers the tool and answers `_kiro/codeIntelligence` (`/code`) only
  when the session settings say `codeIntelligence: {enabled: true}`. A client
  sends them in `initialize` as `clientCapabilities._meta.kiro.settings` (the
  TUI does the same from `chat.enableCodeIntelligence`, default on). The same
  object in `session/new` `_meta.kiro` did not turn it on. Without it the
  model has no `code` tool and `/code` fails with "Code intelligence is not
  enabled for this session". The servers come from
  `<folder>/.kiro/settings/lsp.json`, `{"languages": {"<key>": {name, command,
  args, file_extensions, request_timeout_secs (default 60), project_patterns,
  exclude_patterns, multi_workspace, initialization_options}}}`. The built-in
  presets (typescript, rust, python, go, java, ruby, cpp, kotlin; no C#) apply
  only when the file has no `languages`; with one, only its entries are used.
  The tool's operations include search_symbols, find_references, hover,
  completion, format_code and diagnostics. `/code status` and `/code init`
  list and start the built-in presets only, never `lsp.json` entries; a
  server starts at the first lookup in its language, one per chat, rooted at
  the chat's folder, and ends with the engine. The engine finds `command` with
  `which` / `where.exe` on its own PATH, so folders put first on the PATH of
  `kiro-cli acp` are searched first. A missing command answers at once
  "LSP error: Language server '<command>' is not installed or not on PATH";
  no `lsp.json` answers "No LSP server available for: .cs"; neither hangs.
  The tool's `diagnostics` operation returned "No diagnostics found" for a
  file with a compile error, so errors still come from Get Diagnostics. The
  engine's `config_option_update` has no `memoryReflection` in 2.24.1, so the
  Settings panel hides that row until it is offered.
- C# server: Roslyn from the C# extension behind Kiro Chat's gate (verified
  live with C# extension 11.10.7, Roslyn 5.14.0-1.26561.8, on `Altimeter.sln`,
  10 projects). The C# extension runs
  `.roslyn/Microsoft.CodeAnalysis.LanguageServer` (`.exe` on Windows, else the
  `.dll` through `dotnet`), with `DOTNET_ROOT` set to the folder of the
  `dotnet` the .NET Install Tool's `dotnet.findPath` returns
  (`{dotnetPath}`, nothing installed) and `DOTNET_MULTILEVEL_LOOKUP=0`; Kiro
  Chat does the same. Without the C# extension's client, Roslyn needs
  `--stdio --autoLoadProjects` (5.8.0 and newer; the first C# extension line
  with only 5.8 builds is 2.142.x); `--stdio --version` prints the version
  and exits. `--daemon` does not work with `--stdio`. A lookup sent before
  Roslyn's `workspace/projectInitializationComplete` notification waits and
  then answers from a stand-in project of the one open file (7 of 46
  references); lookups sent right after it were complete in every run (3 of
  3 direct, 3 of 3 through the engine). The notification came 2.3 to 6.7 s
  after `initialized`, also for a solution one folder down and for a folder
  with only a `.csproj`; in a folder with no project it never came. Roslyn
  sends many `workspace/configuration` and `client/registerCapability`
  requests at start and waits for the engine's replies before it loads
  projects, so the gate must never hold replies. About 640 MB per server for
  that solution. The gate (`roslynGate.ts`, `roslynGateMain.ts`) relays stdio
  and, after `initialized`, holds the engine's requests and notifications until
  that notification or 45 s (below the preset's 120 s request timeout), and not
  at all when no project file is found under its folder. Roslyn returns
  `textDocument/references` in the order its parallel search finds them (the
  LSP spec sets no order), and the engine's `find_references` passes the list
  on as pretty JSON with a `total_count` and no grouping; with 46 unsorted
  entries the agent got the total right but miscounted two files by one (seen
  twice). So the gate also remembers the ids of the engine's references
  requests (until the reply or a `$/cancelRequest`) and sorts that reply by
  uri, line and column; any other shape passes unchanged. Extra fields would
  be useless: the engine keeps only the path and range. The engine starts it
  as `kiro-roslyn`: a shell script (`.cmd` on Windows, run through `cmd`) in Kiro
  Chat's global storage `bin` folder that runs `dist/roslynGate.js` with VS
  Code's own program (`process.execPath`, `ELECTRON_RUN_AS_NODE=1`) and a JSON
  config with Roslyn's path and the `dotnet`. `extension.ts` rewrites both at
  activation and when extensions change, and `enginePathFirst` puts that
  folder first on the engine's PATH for chats with Code intelligence on. The
  gate and Roslyn exit a few seconds after the engine (Roslyn on stdin end).
  csharp-ls was tried first and dropped: 0.29 and 0.30 need .NET 11 and fail
  to install on a .NET 10 SDK, and it is one more program to install.
- Client tool `semantic_rename` (verified live, kiro-cli 2.24.1, a raw JSON-RPC
  client and then `AcpClient` against the real engine, with a stand-in editor
  that renamed by text replacement, not VS Code's provider): `initialize` with
  `_meta.kiro.clientToolSemanticRename: true` makes the engine offer "Semantic
  Rename" (tool call kind `move`, `locations` the symbol's file). The request is
  `{path (relative to the chat's folder), line, character (0-based, exact in
  every run), oldName, newName}` plus an internal `_meta` to ignore. The engine
  classes it as `fs_write` but, unlike `str_replace`, asks nothing before
  calling the client: in Autopilot it just runs; in Supervised it runs at once,
  the result is recorded as pending, and then comes the "Review changes"
  permission request (no consent meta, `allow_once`/`reject_once`). Accept keeps
  the files. Reject makes the engine write each `fileChanges[].original` (a
  `file://` URI it reads with its own file access) over `fileChanges[].local`
  and end the turn as `cancelled` (verified: both files back to the old name).
  So the client must apply the change itself and give each file a readable
  copy of its old content. The model reads `success: true` even while the
  change is pending; `success: false` is an error with the message as output.
  Because of that missing first approval, Kiro Chat adds its own: in Supervised
  mode (`!autoApprove`) `AcpClient.askLocalApproval` emits an `approvalRequest`
  event with an id of its own (`kiro-chat-rename-N`) and the rename is applied
  only after Allow. The chat tab, the terminal chat and a paired phone all
  answer approvals with `respondToApproval(requestId, answer)`, so the card
  works on every screen without a change to them; `respondToApproval` hands a
  local approval's answer to the waiting code instead of the engine. Cancel,
  the end of the turn and dispose deny a waiting card; the tool is then answered
  with an error, or with a refusal that carries the user's reason. Verified:
  Allow then accept, Allow then reject (files restored), Deny with a reason (no
  edit; the agent relayed the reason and did not retry). The editor side
  (`renameSourceFor` in `config.ts`) uses `vscode.executeDocumentRenameProvider`,
  re-checks that the files did not change while the card waited, copies each
  file with `copyFileSync` into `os.tmpdir()/kiro-chat-rename/r-*`, applies the
  edit, saves the files and removes the copies when the client is disposed
  (older ones when the extension starts). Not verified: that path inside a real
  VS Code with Roslyn. `WorkspaceEdit.entries()` lists text edits only, so a
  file rename inside a rename edit can't be detected and is not covered.
- The engine's edit tool is "Replace in File" with kind `edit` and the absolute
  path in `locations`; that is what `EditedFiles` reads.
- Other `_kiro/…` methods (static scan of the bundle, not verified live): the
  engine sends `_kiro/fs/{read_file,write_file,read_directory,stat,delete}`,
  `_kiro/search/{find_files,text_search}`, `_kiro/terminal/shell_type`,
  `_kiro/code_references` and `_kiro/tools/content_chunk` to a client (for a
  client that advertises the matching capabilities; ours advertises none, so
  the engine uses its own). They would route the engine's file access through
  VS Code, which this feature doesn't need.
- Errors: a failing turn puts its text into the reply as an
  `agent_message_chunk` (`abortedWithError`) and `session/prompt` may reject.
  For `InsufficientModelCapacityError` and `HighLoadError` the engine also sends
  the notification `_kiro/error/rate_limit` `{sessionId, message}` while it
  retries; the TUI shows it as a 5 s red alert and keeps the turn going, and so
  do we (a `notice` with `isError`). `tui.js` (in `~/Library/Application
  Support/kiro-cli/`) cleans and classifies a rejected prompt's message
  (`aRt`, `Lfe`, `Pfe`) and gives a hint only for auth and session; we port
  those rules to `errorAdvice.ts` and add the hint also for network and rate
  limit. Not verified live: the engine's exact errors for a lapsed login or a
  dropped connection.
- Cancel: `session/cancel` (a notification) ends the turn with `stopReason`
  `cancelled`, also while an approval is unanswered (verified live); the
  session takes the next prompt. The unanswered approval is never answered, so
  the client forgets it when the turn ends (otherwise the quiet-turn watchdog
  would think it is waiting for the user) and the webview removes its card.
- Steering: `_session/steer` `{sessionId, message, messageId?}` while a turn
  runs returns `{queued: true, messageId: "steer-<id>"}`. Updates arrive as
  `session_info_update` with `_meta.kiro.kind` `steering_queued`,
  `steering_injected` (the agent has it: at its next model call, so after a
  running tool call) and `steering_cleared` (`messageIds`, also at the end of
  the turn for the ones read). The engine keeps a turn going until unread
  steering is delivered. `_session/steer/clear` drops unread ones and emits
  `steering_cleared` before it replies. The agent adds a `[STEERING …]` note to
  its reply. The client reports ids still unread at "cleared" or at the end of
  the turn as `dropped`, or `removed` after `clearSteers()`. Images can't be steered.
- Watchdog (as in the TUI): no `session/update` or server request within 10
  minutes of the prompt → `session/cancel` and an error. After the first
  event there is no limit; a quiet turn is logged after 30 s.
- Other notifications seen: `_kiro/mcp/status` (`servers: []` when none),
  `_kiro/tools/didChange` (built-in tool tags), `_kiro/memory/syncStatus`.

Extension methods used (`AcpClient.extMethod`):

| Method | Used for |
| --- | --- |
| `_kiro/session/context` | `show` → per-category breakdown; `add`/`remove`/`clear` context files |
| `_kiro/session/compact` | Compact context (hover card, `/compact`) |
| `_kiro/session/rename` | `/title` |
| `_kiro/checkpoint/revertMultiple` | `/rewind` (by user message ID) |
| `_kiro/account/getUsage` | `/usage` |
| `_kiro/knowledge` | `/knowledge` |
| `_kiro/hooks/list` | `/hooks` (errors if v2 hooks are disabled) |
| `_kiro/codeIntelligence` | `/code` (fails if code intelligence isn't enabled) |

`_kiro/tools/list` isn't callable (it has no persistence classification).

Context breakdown (`_kiro/session/context` `show`):
- Categories: `yourPrompts`, `kiroResponses`, `tools` (with `mcp` and
  `builtin`), `contextFiles`, `sessionFiles`, `memory`.
- The per-category `percent` values use a different denominator from the
  overall `context_usage` percent, and can disagree with their own `tokens`.
  The hover card therefore recomputes each row from tokens against the window
  implied by the header (`usedTokens / pct`).
- Built-in tool definitions cost about 5K tokens in every session and only
  change with the agent's tool set, so the card hides them. MCP is its own row.

Other CLI calls (`detect.ts`):
- `kiro-cli whoami --format json` — login check.
- `kiro-cli chat --help` — lists engines. Each is health-checked headless,
  newest first; the result is cached per binary for all chats until Restart.
  If none runs, start fails with an error (no fallback).
- `kiro-cli chat --list-models --format json` — models (`model_id`, context
  window, rate multiplier).
- `kiro-cli chat --list-sessions --format json` — sessions for Resume
  (filtered to this engine and folder, newest first).
- `kiro-cli login` runs in an integrated terminal.

## Security

- `kiroChat.kiroCliPath` is `machine` scoped: a workspace's
  `.vscode/settings.json` can't make the extension run another binary. A set
  path must be an executable file.
- `capabilities.untrustedWorkspaces` is `limited`: in Restricted Mode VS Code
  ignores workspace values of `autopilot`, `defaultEngine` and
  `interactionMode`.
- The webview CSP is `default-src 'none'`, scripts by nonce, styles only from
  the extension's CSS file (no inline styles).
- Dropped/picked images are read only from absolute paths with an image
  extension, up to 10 MB, and the bytes must be a PNG, JPEG, GIF or WebP.

## Build and package

- `esbuild.js` bundles `src/extension.ts` → `dist/extension.js`,
  `src/roslynGateMain.ts` → `dist/roslynGate.js` (run outside the extension
  host, so it must not import `vscode`) and `src/webview/main.ts` →
  `media/webview.js`.
- `tsconfig.test.json` compiles everything except `extension.ts` and the
  webview entry to `dist-test/` for `node --test`.
- `.vscodeignore` keeps sources, tests and docs out of the `.vsix`.
- `npm run package` uses the pinned `@vscode/vsce` devDependency.

## Windows

Windows 11 support is best effort. Kiro CLI 2.0 added a native Windows build
(PowerShell installer, `kiro-cli.exe` in `%LOCALAPPDATA%\Kiro-Cli`, from reports and
the Kiro docs; not checked on a machine by this project). What differs from macOS, each
a pure function that takes the platform so it is tested everywhere:

- Finding the program: `where.exe kiro-cli` (full path under `%SystemRoot%`, 5 s
  limit; the login-shell lookup on macOS has 10 s) and only an `.exe` counts, then
  `candidateCliPaths`. A `.cmd` or `.bat` is refused, because spawning one without a
  shell fails.
- `sanitizedEnv(env, platform)` finds the PATH variable whatever its case (`Path` on
  Windows; a copy of `process.env` is a plain, case-sensitive object) and splits on
  that platform's separator.
- A terminal opened to run `kiro-cli login` or an agent command (`terminalLaunch`)
  gets a line in the quoting of the user's shell: PowerShell needs `&` before a
  quoted program (and a comma, `@` or `%` forces quotes, curly quotes are doubled),
  cmd wants double quotes, Git Bash single quotes. For a shell whose quoting is not
  known (WSL, `System32\bash.exe`, fish, nu), or a value cmd can't quote (a `%`), the
  terminal runs the program itself (`shellPath`, `shellArgs`) and nothing is quoted.
- `normalizePath` in `sessionList.ts` makes `C:\a\B`, `c:/a/b` and `C:/a/b/` the
  same folder, so Resume finds sessions. Only drive and UNC paths get that; a POSIX
  path from an engine in WSL is kept as written. Approval rules already handled
  drive letters and backslashes (`approvalRules.ts`).
- Stopping an engine: `child.kill("SIGTERM")` ends the process at once on
  Windows (there are no signals), which is what we want.
- The Tailscale CLI is also looked for in `%ProgramFiles%\Tailscale`.
- `/paste` reads the clipboard through `osascript`, so it stays macOS only.

Not verified: that `kiro-cli acp --agent-engine v3 --auth-method cli` and the
engine's methods behave on Windows as on macOS, how the engine writes folder
paths in `session/list`, and the terminal chat's keys in Windows Terminal. CI
runs the compile, lint and the tests on `windows-latest` (361 pass, 3 are
skipped there). That proves nothing about the real engine. The fake-engine tests
(`acpClient.engine.test.ts`, `terminalChat.test.ts`, `acpClient.spawn.test.ts`)
run everywhere: the program is node itself and the fake engine is a file named
`acp` (or `whoami`) in the working folder, so no `#!` line is needed. They check
the arguments, CRLF lines, the PATH and that `dispose()` ends the process. The
three skipped tests check POSIX facts (the execute bit, file mode bits, macOS's
`/private`). A temp folder can stay busy for a moment on Windows after its
process exits, so tests delete it with `removeTempDir` (`testTemp.ts`).

A backslash is a path separator on Windows, so `tokenize` and `findImagePaths`
(`terminal/words.ts`) don't treat it as an escape there. A path with spaces goes
in quotes; an unquoted one is split at the space, and an image path that is split
is just not found. An apostrophe inside a word (`it's.png`) stays in it.
`~\` is the home folder on Windows only (`homePath.ts`). Text for the user says
"Mac" on macOS and "computer" elsewhere (`machine.ts`). The status bar tooltip
takes its shortcut from the extension's own `package.json` (`shortcut.ts`); VS
Code can't tell an extension what the user rebound.

## Known limits

- No `/guide`, `/goal` or `/voice` (unsupported by the engine or the machine).
- `/tools trust-all` / `reset` can only switch Autopilot for all tools; the
  engine has no per-tool trust over ACP.
- Each chat tab and terminal runs its own engine process (memory grows per
  open chat).
- Files dropped from Finder onto a webview don't come with a path (a VS Code
  limitation); drag from the Explorer or use Attach instead.

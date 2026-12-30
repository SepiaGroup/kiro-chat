# Plan: diagnostics for the agent and engine-native LSP

Status: planned, not started. No code is written until the owner approves.

Three parts, each on its own branch and PR, in this order:

1. **Diagnostics in prompts** (`feat/diagnostics-context`): live errors from
   VS Code (Roslyn through C# Dev Kit), with the source line, attached to a
   prompt only when there are some.
2. **`get_diagnostics` client tool** (`feat/diagnostics-tool`, after part 1):
   the engine asks VS Code for diagnostics while it works. It is part of the
   engine's own protocol, so no MCP. It reuses part 1's code.
3. **Engine-native LSP for C#** (`feat/engine-lsp`): the agent's `code` tool
   talks to a language server the engine starts, set up by
   `.kiro/settings/lsp.json`. Optional for users.

Parts 1 and 3 are independent. Part 2 needs part 1 merged first.

Goal behind all three: the agent fixes a problem with as little engine work,
as few tokens and as little time as possible.

## What the engine does (read from the v3 bundle, kas 2.24.1)

Read from `acp-server.js`. Items marked "probe" must be confirmed live before
they go into "Engine facts" in `ARCHITECTURE.md`.

- **`code` tool with its own language servers.** The engine starts them when a
  file of a matching extension is used and sends LSP requests (hover,
  references, rename, format, diagnostics, symbol search). Built in:
  TypeScript, Rust, Python, Go, Java, Ruby, C++, Kotlin. **C# is not.**
  `<workspace>/.kiro/settings/lsp.json` adds languages:
  `{ "languages": { "<id>": { name, command, args, file_extensions,
  request_timeout_secs, project_patterns, exclude_patterns, multi_workspace,
  initialization_options } } }`, cached 60 s.
- **Client tools.** In `initialize`, `clientCapabilities._meta.kiro` may set
  `clientToolGetDiagnostics: true` (also `clientToolSemanticRename`,
  `clientToolSmartRelocate`). The engine then offers the model a
  `get_diagnostics` tool and sends us the request
  `_kiro/tool/get_diagnostics {sessionId, paths: string[]}` (relative paths).
  It expects `{diagnostics: {path: [{severity, message, range: {start: {line,
  character}, end}}]}, errors: {path: string}, message: string}`. Probe: that
  the flag is read from `_meta.kiro` like `userInput`, the path form the
  engine sends, and the severity strings it expects.
- The engine's tool text says that when `get_diagnostics` finds no problems
  there is no need to run a build. That conflicts with the owner's rule that
  the agent always does a full build after code changes (see part 2; the
  agent turned out not to build on its own, see "Result of the probe").

## Part 1: diagnostics in prompts

### Behavior

- Off by default. When on, `session/prompt` gets one extra `resource` block
  (`uri: "vscode-diagnostics"`, `mimeType: "text/plain"`) only when VS Code has
  diagnostics that pass the filters. No diagnostics, no block.
- Same mechanism as `editorContext.ts` and `AcpClient.addEditorContext`, so a
  resumed session shows only the typed text.
- Files reported (`kiroChat.diagnosticsScope`, default `workspace`): every file
  in the chat's folder, like the Problems panel, so an error in a file the
  agent broke without editing is included; or `open`, only the files open in
  the editor. Files the agent edited (below) come first, then open files.
  Nothing outside the chat's folder. `bin/`, `obj/`, `node_modules`, `.git` and
  generated `.cs` files are skipped, so a broken build cannot fill the cap with
  noise. (Built: git-ignored files are not filtered.)
- Severity: errors only by default; a setting adds warnings.
- Format, grouped by file, errors first, files the agent edited first and
  labelled. Each item has line and column and the source line, so the agent
  can fix it without reading the file first:

  ```
  src/Foo.cs (edited by you)
    12:5 error CS0103: The name 'x' does not exist in the current context
         | var y = x + 1;
  ```

- Token limits (defaults, tuned in the probe): 30 items, about 6 KB, 300
  characters per message, 160 per source line (cut with "…"). The block says how
  many were left out. Identical messages in one file are merged ("×3").
- Dedupe: the text is compared with what the model was last told (like
  `lastEditorContext`). Unchanged means nothing is sent. If everything reported
  has been fixed, one short "No diagnostics now" block goes out once, so the
  model does not keep acting on old errors.
- The chat shows a notice ("Sent diagnostics: 3 errors in 2 files."), through
  the existing `notice` event, so tabs, terminals and remote pages all get it.
- **Settling.** Roslyn needs a moment after an edit. When edited files are
  involved, the prompt waits for `onDidChangeDiagnostics` to go quiet, at most
  about 2 s, and then sends what it has. It never blocks longer. If the wait
  passes about 0.5 s, a chat notice says "Waiting for C# diagnostics…" so the
  user does not think the chat is stuck (a `notice` event, so tabs, terminals
  and remote pages all show it). Cancelling during the wait ends it, and the
  prompt is not lost.

### Edited files

Tool events carry `paths` and `diff` (`toolCall` in `types.ts`). A small pure
tracker collects the paths of write-type tool calls for the chat and reports
them with the next prompt. Writes outside the chat's folder are ignored.

### Source lines

Read from the open `TextDocument` when there is one, otherwise from disk, only
for files inside the chat's folder and under a size limit. A line is read only
for a diagnostic that is going to be sent. Because code leaves VS Code, this
has its own setting (below), on once diagnostics are on.

### Dev Kit and background analysis

Roslyn reports diagnostics for closed files only when
`dotnet.backgroundAnalysis.analyzerDiagnosticsScope` and
`dotnet.backgroundAnalysis.compilerDiagnosticsScope` are `fullSolution`. The
extension never changes them. Instead:

- The docs say to set both to `fullSolution` so edited files are reported while
  closed.
- When diagnostics are on and either is not `fullSolution`, a one-time notice
  has a button that opens those settings. When diagnostics are on and no C#
  extension (`ms-dotnettools.csdevkit` or `ms-dotnettools.csharp`) is active,
  the notice says so.
- Probe: whether `workspace.openTextDocument(uri)` on an edited file makes
  Roslyn analyze it without showing an editor. If it is cheap and works, it is
  the fallback for closed edited files.

### Settings

In `package.json` (the VS Code Settings page). `shareDiagnostics` and
`diagnosticsIncludeSource` go in `restrictedConfigurations`.

| Setting | Default | Meaning |
| --- | --- | --- |
| `kiroChat.shareDiagnostics` | `false` | Attach live VS Code diagnostics to a prompt when there are some. |
| `kiroChat.diagnosticsIncludeWarnings` | `false` | Also send warnings. |
| `kiroChat.diagnosticsIncludeSource` | `true` | Send the source line of each diagnostic (code leaves VS Code; only used when diagnostics are on). |
| `kiroChat.diagnosticsSources` | `[]` (all) | Filter by diagnostic source, for example `csharp`. |

Settings panel (⚙, chat tabs and side bar view):

- A "Diagnostics" group with toggles for the first three settings and a
  **More settings…** button that runs `workbench.action.openSettings` filtered
  to `kiroChat`. The source filter stays on the Settings page only.
- Webview side: `settingsPanel.ts`, its HTML in `webviewHtml.ts`, CSS in
  `webview.css`. It posts `setExtSetting {key, value}`.
- Extension side (`chatSession.ts`): validates the key against an allow-list
  and the value's type (pure helper, tested), writes with
  `getConfiguration().update`, and posts the current values on `ready` and on
  `onDidChangeConfiguration`, so the panel and the Settings page stay in sync.
- Remote pages: the group is hidden and `remotePolicy.ts` refuses the message
  (a phone does not change this Mac's settings). A test covers it.

### `/diagnostics` command

Terminal chat and chat tabs (tabs run the same command code through
`webCommands.ts`; remote devices are refused, default-deny):

- `/diagnostics` shows the settings and the exact block the next prompt would
  carry (or says there is nothing to send).
- `/diagnostics on|off` sets `shareDiagnostics`.
- `/diagnostics warnings on|off` and `/diagnostics source on|off` set the
  other two.

This is an extension command with no kiro-cli equivalent; it is documented as
such. Probe: the engine's command list has no `/diagnostics`, so the name does
not collide.

### Files

- `src/diagnosticsContext.ts` (pure): snapshot types, filters, ordering,
  grouping, caps, text, notice line, signature, `/diagnostics` output.
  `diagnosticsContext.test.ts` next to it.
- `src/editedFiles.ts` (pure): edited paths from `ChatEvent`s, with a test.
- `src/extSettings.ts` (pure): the allow-list and validation for
  `setExtSetting`, with a test.
- `src/config.ts`: reads the settings; maps `vscode.languages.getDiagnostics()`
  to the pure snapshot; reads source lines; writes settings.
- `src/acpClient.ts`: a `diagnostics?: () => Promise<DiagnosticSnapshot>`
  option beside `editorContext` (async because of the settling wait), and
  `addDiagnostics(prompt)` called next to `addEditorContext`.
- `src/chatSession.ts`, `src/terminal/terminalChat.ts`,
  `src/terminal/slashCommands.ts`, `src/terminal/terminalCommands.ts`,
  `src/webCommands.ts`, `src/remote/remotePolicy.ts`.
- `webview/settingsPanel.ts`, `webviewHtml.ts`, `media/webview.css`.
- `package.json`, README, `docs/guide/reference.md`, `chat-tabs.md`,
  `terminal-chat.md`, `slash-commands.md`, TEST.md, `docs/ARCHITECTURE.md`,
  CHANGELOG.md.

### Tests

- Unit: severity, source and folder filters; generated and ignored files;
  ordering, labelling, grouping, merging and caps; long lines; dedupe and the
  "cleared" note; edited-path tracking; setting validation; policy refusal.
- Manual (TEST.md), in both UIs: off sends nothing; on with a seeded C# error
  shows the notice and the agent names the error and line; unchanged errors are
  not resent; fixing it sends the "none now" note; warnings and source lines
  follow their settings; a file outside the folder is never listed; an
  untrusted workspace ignores the settings; the panel toggles and the Settings
  page stay in sync; `/diagnostics` in a terminal and a tab; a phone cannot
  change them.

## Part 2: `get_diagnostics` client tool

The engine asks for diagnostics when the agent wants them, including in the
middle of a long turn, which part 1 cannot do.

- Advertise `clientToolGetDiagnostics: true` in `initialize` when
  `shareDiagnostics` is on (the setting gates both parts). Answer
  `_kiro/tool/get_diagnostics` in `AcpClient`, which today answers every
  unknown request with `-32601`.
- Reuse part 1's snapshot, filters, source lines and settling wait. The
  requested paths are validated: relative paths inside the chat's folder
  only, at most 20 paths, the same caps. A path that is not allowed goes in
  `errors`, not a thrown error.
- Response `message`: neutral ("Editor diagnostics, not a build.").
- **Result of the probe (done, kiro-cli 2.24.1).** The flag is read from
  `_meta.kiro`; the tool card is "Get Diagnostics" (kind `read`); paths are
  the model's own strings; extra fields reach the model; the model reads the
  0-based range correctly. But the agent does not build and does not call the
  tool after an edit, with the tool on or off, unless told. One sentence in the
  prompt fixed that (it called get_diagnostics, then built). So the response
  `message` could not carry the reminder (the agent never calls the tool
  unprompted). Built first: a note sent once per chat as a context item. Now
  replaced by the steering file the C# setup writes
  (`.kiro/steering/kiro-cli-chat-extension.md`), which also tells the agent to use the
  code tool's C# results without a grep cross-check. The capability is read at `initialize`, so a chat that is already
  open gets the tool after a window reload; a message offers it when the
  setting is turned on.
- Part 2b (built, `feat/semantic-rename`): `semantic_rename`, answered with VS Code's rename
  provider. Result of the probe: the engine asks nothing before this tool in
  Supervised mode and reviews afterwards (Reject restores from copies the client
  supplies), so Kiro Chat shows its own Allow/Deny card first, in the chat, which
  works on every screen including a phone; see "Engine facts" in `ARCHITECTURE.md`.
  It changes files, so it needed its own probe of how the engine's Supervised
  approval flow treats it, and care with unsaved editor buffers.
  `smart_relocate` is skipped: VS Code's import updating on a file move does
  not cover C#.
- Other `_kiro/…` methods: checked by scanning the bundle (see Engine facts in
  `ARCHITECTURE.md`). None helps this goal; `fs/*` and `search/*` would route
  the engine's own file access through VS Code, a different feature.
- Tool calls show in the chat like any tool card; probe how the engine reports
  them (title, kind) so the card reads well.
- The engine may call it with the session paused on an approval; the handler
  never waits on the UI and is bound by a timeout.

## Part 3: engine-native LSP for C#

### Goal

The agent's `code` tool gets semantic C# answers (definitions, references,
diagnostics) from a language server the engine starts. Optional: parts 1 and 2
need none of it.

### What users must have

The engine starts its own server process and cannot reuse the one inside
VS Code, so users need a server the engine can launch:

Decided: Roslyn from the C# extension, started by Kiro Chat (see the outcome
below). Most people writing C# in VS Code already have the C# extension (C#
Dev Kit needs it), so there is nothing extra to install. `csharp-ls` was the
first plan and was dropped: few users have it, and its newest versions need
.NET 11 and fail to install on a .NET 10 SDK.

### Telling users what is missing

- A pure prerequisite check (`lspCheck.ts`, programs injected, so it is
  testable) reports, for each requirement, whether it is present and what to
  do:
  - The C# extension, 2.142.0 or newer: "Show C# Extension".
  - Its Roslyn starts (`--stdio --version`, with the .NET the C# extension
    uses) and is 5.8.0 or newer: otherwise "open a C# file once" or "update".
  - The .NET SDK (`dotnet --version`), which Roslyn needs to load projects:
    "Open Download Page".
  - A solution or project in the folder (up to three folders down).
- **Kiro Chat: Set Up C# Language Server** (`extension.ts`) runs the check,
  shows the result with next steps, and once the requirements pass offers to
  write `.kiro/settings/lsp.json` for the open folder. An existing file with
  other languages gets the C# entry added and is saved, the rest unchanged;
  one it cannot read as JSON, or without "languages", is opened for the user
  with the entry on the clipboard. The writing logic is
  pure (`lspConfig.ts`, with tests). Nothing is installed.

### Outcome of the probes

Done on kiro-cli 2.24.1 (details in `docs/ARCHITECTURE.md`, "Code
Intelligence" and "C# server"):

- The engine offers its `code` tool only when `initialize` carries
  `_meta.kiro.settings.codeIntelligence.enabled`, so part 3 adds a setting,
  `kiroChat.codeIntelligence`, which is off in an untrusted folder.
- The engine's `diagnostics` operation returned nothing for a file with an
  error, so parts 1 and 2 stay the source of errors.
- Roslyn from the C# extension works through the engine with
  `--stdio --autoLoadProjects`, but a lookup sent before its projects load
  answers from the one open file (7 of 46 references in a 10-project
  solution). An agent note was rejected: the agent cannot tell a short answer
  from a complete one, and checking with a text search costs tokens in
  proportion to the task.
- So Kiro Chat ships a small gate the engine starts as `kiro-roslyn`. It
  relays stdio and holds the engine's messages after `initialized` until
  Roslyn sends `workspace/projectInitializationComplete` (at most 45 s; not
  at all without a project). The first lookup then waits a few seconds and is
  complete: 46 of 46 in every run, no tokens spent.
- The gate also sorts references replies by file and line. Roslyn's order is
  the order its search finds them, and the agent miscounted per file in that
  list.
- `lsp.json` names only `kiro-roslyn`; Kiro Chat writes the launcher into its
  storage on every start and puts that folder first on the engine's PATH, so
  the file is safe to share. Windows uses a `.cmd` launcher, best effort and
  not yet tried there.

### Work (original plan)

1. Live probe in a temp folder with a tiny `.sln` and one deliberate error:
   write `lsp.json`, start an `AcpClient`, ask the agent to use the `code` tool
   on the C# file, and check the result and the engine's logs. Confirm the
   60 s cache, how `project_patterns` find the project, and the timeout a cold
   load needs. Try `csharp-ls` first, the Roslyn binary second.
2. Settle the recommended `lsp.json` (`.sln`, `.slnx`, `.csproj` as
   `project_patterns`; `**/bin/**`, `**/obj/**` as `exclude_patterns`).
3. Build the check, the command and the docs.

If neither server works with the engine's client, this part ends as
documentation of the finding.

### Risks

- The engine's LSP client may not support Roslyn's solution loading (hence
  `csharp-ls` first).
- A cold solution load can exceed the request timeout; the generated file sets
  `request_timeout_secs` to allow for it.
- Each chat has its own engine process, so several chats in one folder run
  several language servers. The docs note the memory cost (about 640 MB for
  a 10-project solution with Roslyn, measured). Decided: one server per chat.
  Sharing one would need a proxy between several engines and one Roslyn (a
  language server serves one client).
  It can be added later without touching parts 1 and 2.
- `lsp.json` names a command to run. The command writes it only after the user
  confirms, and never takes the command from untrusted input.

## Notes for the docs

- Diagnostics come from the editor's language services, not from a build. The
  agent must still run the full build after code changes; part 2 tells it so.
- Nothing here is C#-specific except part 3's presets: part 1 and 2 work for
  any language that reports diagnostics to VS Code.

## Order and workflow

1. `feat/diagnostics-context`: probe the prompt block in a temp folder
   (`verify-engine-behavior`), then build part 1. PR to `main`.
2. `feat/diagnostics-tool`, from `main` after part 1: probe the capability
   flag and the model's behavior, then build part 2. PR to `main`.
3. `feat/engine-lsp`, from `main`: probe, then build part 3. PR to `main`.
4. For each PR: `npm run compile`, `npm run lint` (no output), `npm test` and
   `npm run package` pass; README, TEST.md, `docs/ARCHITECTURE.md` and
   CHANGELOG.md are updated. Commit and push only when asked.

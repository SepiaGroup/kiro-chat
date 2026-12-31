# Chat tabs and the side bar chat

[Guide index](README.md) · [Getting started](getting-started.md) · [Chat tabs](chat-tabs.md) · [Terminal chat](terminal-chat.md) · [Slash commands](slash-commands.md) · [Remote access](remote-access.md) · [Reference](reference.md) · [Troubleshooting](troubleshooting.md)

`Cmd+Alt+K` (`Ctrl+Alt+K` elsewhere), the **Kiro Chat** status-bar item, or **Kiro Chat:
Open Chat** opens the chat as an editor tab (set `kiroChat.openIn` to
`panel` to use the side bar instead). The **Kiro Chat** ghost button at the top right of the editor does the same as
Open Chat. The **Kiro Chat** icon in the Activity Bar
(the left edge) always opens the side bar chat. Drag its icon or its view
elsewhere (for example into the bottom panel) if you prefer.

- **Multiple chats.** Each tab is its own conversation with its own engine.
  Open another with the **＋** button in the toolbar or **Kiro Chat: New
  Chat Tab**. The side bar chat view is a separate conversation too.
- **Survives reloads.** After a window reload, every tab and the side bar view
  reopen the session they had, with the history shown again.
- **Toolbar.** Model dropdown (switches live), context ring with the percentage
  used, Mode dropdown (Default, Plan, …), Resume, Restart, ＋ and ⚙ Settings.
![The context breakdown](../images/context.png)

- **Context breakdown.** Hover (or focus) the context ring to see tokens and
  percent for the conversation, MCP servers, steering/context files, session
  files and memory, plus credits used. **Compact context** summarizes the
  conversation to free space.
- **Replies** stream as markdown (headings, lists, tables, code blocks with a
  Copy button). Tool calls show as cards with the files touched, `+`/`-` diffs
  and how long they took.
- **Approvals.** <a id="approvals"></a> In Supervised mode (Autopilot off) file changes and commands
  wait for your answer, with the same choices as kiro-cli: **Allow**,
  **Create allow rule…**, **Deny**, **Deny with reason…** (the agent is told
  why) and **Create deny rule…**. A rule covers this exact file or
  command, the command pattern (`find *`), a folder and everything under it
  (file changes; you can edit the folder), or the entire tool (every
  command, every file read, …). Rules last for the session. A line like
  `a; b && c` is asked one command at a time, and the card says which.
- **Images.** Paste a screenshot (`Cmd+V`), Shift-drag image files onto the
  chat, or use **Kiro Chat: Attach Image or File**. Dropping other files
  inserts their paths.
- **Questions.** When the agent asks you something (it does in Spec mode),
  a card shows the choices. Pick one, or type your own answer. A choice
  can open a checklist first. Skip tells the agent to move on.
- **Files in a prompt.** Type `@file:path` (relative to the folder, absolute
  or `~/…`) and the file's text goes to the agent with your prompt. The chat
  keeps showing what you typed. Files must be plain text, up to 256 KB each
  (1 MB per prompt); anything else is left as typed. The chat says which files
  were attached and which were not. Any path you type is read, also outside the
  folder (as kiro-cli does), so check pasted text before you send it.
- **Typing while the agent works.** Enter sends your message to the agent
  right away. It reads it at its next step (after a running tool call, not in
  the middle of one), and a line under your message says when. Images and `/`
  commands wait until the reply is done.
- **Stopping a reply.** While the agent works, a **Stop** button appears next
  to Send; Esc in the message box does the same. The reply ends with
  "■ Cancelled" and any approval it was waiting on is dropped. The chat is
  ready for your next message.
- **Editor context (optional).** With `kiroChat.shareEditorContext` on, the
  agent is told which files are open in VS Code and which is active (paths
  only, inside the chat's folder). It is sent with a prompt when it changed,
  and the chat says so. Works in both chats.
- **On by default in C# folders.** Diagnostics, Code lookups and Renaming a
  symbol (below) are `auto`: on when the chat's folder is trusted and has a
  `.sln`, `.slnx` or `.csproj` (up to three folders down), off elsewhere and
  when no folder is open. The ⚙ checkboxes, and `/diagnostics on|off`, save
  `on` or `off` for this folder only (in its `.vscode/settings.json`; that
  file is often committed, so check your diff). Set the
  setting to `on` or `off` in your user settings to choose for every folder.
- **Diagnostics.** With `kiroChat.shareDiagnostics` on (or the
  **Send diagnostics** box in ⚙ Settings, or `/diagnostics on`), the errors
  VS Code shows go to the agent with your prompt, only when there are some.
  They cover every file in the chat's folder, like the Problems panel, so an
  error the agent caused in a file it didn't touch is included. Files the
  agent edited come first, then open files. `kiroChat.diagnosticsScope` (or
  **Diagnostics of** in ⚙ Settings, or `/diagnostics scope open`) limits it to
  the files open in the editor. Each one has its line, column, message
  and the line of code, so the agent can fix it without reading the file
  first. The chat says what was sent ("Sent diagnostics: 3 errors in 2
  files."), and again only when they change. When everything is fixed it says
  so once. Warnings and source lines have their own switches. After the agent
  edits files, the next prompt waits up to 2.5 seconds for the language
  server; Esc during that wait cancels the prompt. `/diagnostics` shows what
  would be sent. Works in both chats.

  The agent can also ask for the errors of the files it names while it works
  (the **Get Diagnostics** tool card), for example right after an edit. It
  does that, and then runs the project's build, only when told to: the
  steering file that **Kiro Chat: Set Up C# Language Server** writes
  (`.kiro/steering/kiro-cli-chat-extension.md`) says so. In another folder, add the same
  line to a steering file of your own. The engine learns about the tool when the chat starts, so after
  turning diagnostics on, chats that are already open need a window reload
  (a prompt offers it; chat tabs and the side bar chat reopen their session).
  New chats have the tool at once.
- **Code lookups with language servers (C#).** With
  `kiroChat.codeIntelligence` on (or **Code intelligence** in ⚙ Settings) the
  Kiro engine gives the agent its Code Intelligence tool: definitions,
  references, symbols and hover text, from language servers the engine starts
  itself (it cannot share the one VS Code is running). For C# the server is
  Roslyn from the C# extension (2.142 or newer), started for the engine by
  Kiro Chat; there is nothing extra to install. Run **Kiro Chat: Set Up C#
  Language Server** from the Command Palette once per folder. It checks for
  the C# extension, its Roslyn, the .NET SDK and a solution, tells you what is
  missing, and after you confirm writes `.kiro/settings/lsp.json` and the
  steering file `.kiro/steering/kiro-cli-chat-extension.md`. The engine gives that file
  to the agent in every chat (also in the kiro-cli terminal): use the code
  tool's C# results as they are, without a text search to check them, rename
  with Semantic Rename (not the code tool's own rename, which has no review
  step and can't be undone), and check changed files with Get Diagnostics before building. Without it the
  agent also ran grep. You can edit or delete it; an existing one is never
  replaced. If `lsp.json`
  is already there with other languages, it adds C# and saves it, keeping the
  rest. If it can't read the file (not JSON, or no `"languages"`), it opens
  it and puts the C# entry on the clipboard to paste (the question lists that
  step too). On Windows the entry runs `kiro-roslyn` through `cmd`, so a folder
  shared between macOS and Windows needs the entry of one of them. The file names `kiro-roslyn`, which only
  Kiro Chat's engine finds, so it is safe to commit (the kiro-cli terminal
  says the server is not installed). The first lookup in a chat waits until
  Roslyn has loaded the solution, a few seconds, so its answer covers every
  project. If Code intelligence is on and the folder has a C# project that is not set
  up, a warning says what is missing and has a **Set Up C# Language Server**
  button (once per window, and again when you turn the setting on). In a
  folder without C#, the ⚙ panel says lookups use Kiro's built-in language
  servers that are installed. `/code status` and `/code overview` show what the engine
  sees (its status lists only the servers it knows by default, not yours).
  Errors still come from Get Diagnostics, not from this tool. Each chat starts
  its own server at its first lookup, and it stops when the chat closes. For
  a solution with 10 projects that was about 640 MB per chat, so close chats
  you are done with. Chats that never look anything up start none. It is off in an untrusted folder. Open
  chats get it after a window reload, new ones at once.
- **Renaming a symbol.** With `kiroChat.semanticRename` on (or
  **Rename symbols** in ⚙ Settings), the agent can rename a method, class or
  variable through the language server, which changes every reference in one
  step. In Supervised mode a card first says what would change ("Rename Greet
  to SayHello, 3 files, 5 edits" and the files); nothing is changed until you
  press Allow. The card is an ordinary approval: it shows in a chat tab, in a
  terminal chat and on a paired phone (which needs the `approve` permission),
  and Esc or Deny leaves everything as it was. In Autopilot there is no card.
  After Allow the files are changed and saved, and the engine's usual
  **Review changes** card follows; Deny there puts the files back. A rename is
  refused, with the reason given to the agent, when a file it would change has
  unsaved changes in VS Code, is outside the folder or is build output, or when
  it would touch more than 50 files or 500 places. The tool needs a language
  server that supports renaming (for C#, the C# extension once it has loaded
  the project). Like Get Diagnostics, it is offered when a chat starts, so a chat
  that is already open needs a window reload after you turn the setting on.

  These are the editor's diagnostics, not a build. The agent should still
  build after changing code.

  For C#, the C# extension reports errors for files you haven't opened only when
  `dotnet.backgroundAnalysis.analyzerDiagnosticsScope` and
  `dotnet.backgroundAnalysis.compilerDiagnosticsScope` are `fullSolution`.
  Kiro Chat doesn't change them; it shows a notice with a button that opens
  those settings. Without that, only open files are reported.
- **Input.** One line that grows as you type. Enter sends, Shift+Enter adds a
  line. Type `/` for a picker of commands, agents and skills.
- **Slash commands.** The terminal chat's commands work in a chat tab too
  (`/usage`, `/context`, `/tools`, `/model`, `/agent`, `/compact`, `/mcp`,
  `/knowledge`, `/config`, `/stats`, `/transcript`, …; `/help` lists them).
  Their output shows in a card under the command, only in this tab (it isn't
  kept after a reload). `/clear` and `/new` start a new conversation,
  `/resume` opens the Resume panel. `/paste`, `/editor`, `/reply`, `/rewind`,
  `/spawn`, `/cls` and `/quit` are for the terminal chat and say what to do
  instead. The agent's own commands (agents, skills, saved prompts) still go to
  the agent, and so does a line that starts with a space. Unknown commands
  aren't sent. The same commands work from a remote device (see Remote
  access).
- **Renaming a chat.** `/title <name>`, **Rename Chat…** on the tab's
  right-click menu or **Kiro Chat: Rename Chat…** renames the chat: its
  tab (or the side bar view), the list on a remote
  device and the session in Resume. The name stays after a reload. `/title`
  shows the name, and `/title clear` (or an empty name in Rename Chat) gives
  the chat its own name back ("Kiro Chat 2"), so a chat can't be named
  `clear`. Resume keeps the last name after a reset. The right-click item
  shows on other webview tabs too (VS Code can't limit it to chat tabs);
  there it only says so.
- **Resume** lists previous sessions for this folder (title, age, message
  count). **Restart** asks before restarting the engine and clearing the chat.
  Clicking outside the Resume or Settings panel (or Esc) closes it.
- **Settings (⚙):** Effort, Autopilot, memory reflection and content
  collection, applied to the live session.

## Approvals

In Supervised mode, a file change or a command shows a card and waits:

![An approval card for a file write](../images/approval.png)

A file write is then shown as a diff with **Accept changes**, **Reject
changes** and **Deny with reason…**:

![A file write shown as a diff, waiting for review](../images/approval-diff.png)

## Resume and Settings

**Resume** lists earlier sessions for this folder:

![The Resume list](../images/resume.png)

**⚙ Settings** changes the live session:

![The Settings panel](../images/settings.png)

The panel also has a **Diagnostics** group (Send diagnostics, Include
warnings and Include source lines) and **Rename symbols** and **Code
intelligence** checkboxes. They change the `kiroChat.*` settings
(not just this chat), and **More settings…** opens all of them in VS Code.
A remote device doesn't see this group. **Diagnostics of** chooses the whole
folder (default) or only the open files.


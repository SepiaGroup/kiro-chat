# Changelog

## Unreleased

- Optional (`kiroChat.shareDiagnostics`, off by default): send the errors VS Code shows (for example from the C# extension) to the agent with your prompt, only when there are some. They cover every file in the chat's folder, like the Problems panel (so an error the agent caused in a file it didn't touch is included); files the agent edited come first, then open files. `kiroChat.diagnosticsScope` set to `open` limits it to the files open in the editor. Each error has its line, column and source line, so the agent can fix it without reading the file first. Build output, generated files and files that no longer exist (a language server can keep reporting on a deleted file) are skipped. Warnings (`kiroChat.diagnosticsIncludeWarnings`), source lines (`kiroChat.diagnosticsIncludeSource`) and a source filter (`kiroChat.diagnosticsSources`) are settings too.
- After the agent edits files, the next prompt waits up to 2.5 seconds for the language server to finish (the chat says so if it takes longer). Esc during the wait cancels the prompt before it is sent (the next prompt then waits again). If the language server is still busy when the wait ends, the list says it may be incomplete, and "none now" is not claimed. Only changes to files in the chat's folder extend the wait. The block says the messages and code lines are data, not instructions, and control characters are removed from them.
- The ⚙ Settings panel has a Diagnostics group (on, whole folder or open files, warnings, source lines) and a **More settings…** button that opens the Kiro Chat settings. A remote device doesn't see it.
- New command `/diagnostics` (chat tabs and terminal chats): show the settings and what the next prompt would carry, or change them (`on`, `off`, `warnings on|off`, `source on|off`, `scope workspace|open`). A remote device can't run it. It isn't a kiro-cli command.
- With diagnostics on and the C# extension analyzing only open files, a notice says to set `dotnet.backgroundAnalysis.analyzerDiagnosticsScope` and `compilerDiagnosticsScope` to `fullSolution`, so errors in closed files the agent edited are reported.
- The agent can ask for diagnostics itself: with `kiroChat.shareDiagnostics` on, the engine offers it a Get Diagnostics tool that Kiro Chat answers from VS Code (errors and warnings of the files it names, with their source lines; at most 50 problems in all, 20 files, and a wait for the language server after an edit that all parallel calls share; a file left out says so instead of looking clean; a wait that ran out says the list may be incomplete). It is useful in the middle of a long reply, after the agent edits a file. The engine is told at the start of a chat, so a chat tab or the side bar chat that is already open gets the tool after a window reload (a prompt offers it, once per window); terminal chats need a new chat.
- With diagnostics on, the agent is told once per chat (about 60 tokens) to check its changes with Get Diagnostics first and only then run the project's build if it has one, because without it the agent does neither after an edit (checked with the engine). `kiroChat.diagnosticsAgentHint` turns the note off; `/diagnostics` shows it.
- Optional (`kiroChat.semanticRename`, off by default): the agent can rename a symbol through the language server (for C#, Roslyn), which updates every reference in one step instead of many edits. In Supervised mode Kiro Chat first shows an Allow or Deny card in the chat, with the files and the number of edits; it appears on the desktop, in a terminal chat and on a paired phone, and nothing changes before you allow it. Autopilot skips the card. The engine's own "Review changes" card follows, and Deny there puts the files back. Refused with a reason: files with unsaved changes, files outside the folder or in build output, more than 50 files or 500 places. The setting has a checkbox in ⚙ Settings. The engine learns about the tool when a chat starts, so a chat that is already open needs a window reload after you turn it on (the same prompt as for Get Diagnostics).
- Long chats open much faster, in chat tabs and on a phone. The page laid out the whole chat again for every message it added; now it scrolls once per frame. A chat of 2,800 messages took 8.5 seconds to show in Safari's engine on a Mac, and now takes under 0.1 second.
- A phone gets less of a long chat, to keep the page quick and its memory low. It gets the last part of the chat (about 2 MB or 3,000 messages, starting at a prompt when that keeps most of it) with a line saying earlier messages are only shown on the Mac. As the chat goes on, the page takes the oldest prompts and replies off to stay at about 2 MB (it waits while you have scrolled up to read, up to 4 MB). Cards still waiting for an answer stay. Tool output on the phone keeps its last 8,000 characters, very large edits show without their diff, and a prompt's images over 1 MB are only shown on the Mac (the prompt says so).
- Fixed: the home screen icon for the remote page (`icon@2x.png`) was not served.

## 0.1.0 (2026-11-17)

First release.

- A user guide in `docs/guide/` (getting started, chat tabs, terminal chat, slash commands, remote access, reference, troubleshooting), with screenshots.
- A Kiro Chat button at the top right of the editor opens the chat, and an icon in the Activity Bar (left edge) opens it in the side bar. The chat view that lived in the bottom panel moved there; drag it back if you prefer. **Open Chat in Panel** is now **Open Chat in Side Bar**. The side bar chat is named "Kiro Chat (side bar)" (it showed as "panel" on a remote device).
- Windows 11 support, best effort: kiro-cli is found with `where` and in `%LOCALAPPDATA%\Kiro-Cli`, the login terminal works in PowerShell, cmd and Git Bash, the Resume list matches folders whatever the drive letter case and slashes, `~\` is the home folder, and the Tailscale CLI is found in Program Files. The tests run on Windows in CI. Nobody has used the chat on a real Windows machine yet. User-facing text says "this computer" instead of "this Mac".
- `/remote` in the terminal chat starts or stops remote access and shows the pairing card.
- Security: a paired device is now trusted like you at the keyboard, in chat tabs and terminal chats (before: Allow once and Deny only). Anything that changes approvals or Autopilot needs the `approve` permission, also when typed as a command. Take `approve` out of `kiroChat.remote.permissions` to stop a device answering approvals; there is no "once only" level.
- Remote devices can do what you can at the keyboard in a chat tab: all the approval choices (rules included), Autopilot and the other settings, Restart, Resume, new tabs and the `/` commands, with their output on the phone. What acts on the Mac itself (login, `/remote`, `/copy`, `/settings`, `/theme`, `/transcript`, `/chat save`, `/agent create|edit`, `/context add`, `/knowledge add|update`) is refused, and `/set` is limited to the Settings panel's options. In terminal chats on the phone, commands and settings stay as they were.
- Slash commands work in chat tabs: `/usage`, `/context`, `/tools`, `/model`, `/compact`, `/help` and the rest of the terminal chat's commands run there, with their output in a card. Before, they went to the agent as text.
- Fixed: the chat didn't follow a tool card as it grew, and a command's output box showed the start of the output instead of the end.
- Remote access shows terminal chats too: watch them, prompt, stop, and answer approvals and questions from the phone.
- Fixed: a prompt from the phone to a chat in another window said "Not sent" when the reply took more than a few seconds.
- Rename a chat tab or the panel chat with `/title <name>` or **Rename Chat…** (Command Palette or the tab's right-click menu). The name is kept after a reload and shown on a remote device.
- A chat's history in memory is limited to about 32 MB: images in the oldest messages go first.
- Remote access with several windows: no two windows can hold the hub at once (lock files are written whole and a stale lock is removed safely), process ids reused after a restart no longer keep an old window listed, and calls between windows close when they time out.
- Fixed: reply text written after a tool call was added to the reply above the tool cards, so the end of a long answer seemed missing.
- Chat with the Kiro v3 engine in editor tabs, the panel, or a text-mode
  terminal chat. Works on Macs without AVX/AVX2.
- The extension's id is `sepiagroup.kiro-cli-chat` ("Kiro CLI Chat" in the Marketplace; "Kiro Chat" was taken). Inside VS Code it's called Kiro Chat, and its settings and commands start with `kiroChat.` (was `kiroCliChat.`). Paired devices have to pair again.
- Approvals like kiro-cli: Allow, Create allow rule… (exact, command pattern,
  folder, entire tool), Deny, Deny with reason…, Create deny rule….
- The agent's questions (Spec mode) as a card or numbered choices, with your
  own answer or Skip. `@file:path` in a prompt attaches the file. A prompt the
  engine never answers is cancelled after 10 minutes.
- Remote access (preview): watch and use a chat tab from your phone or another
  browser over Tailscale (HTTPS, your tailnet only), paired once with a link
  or a QR code on a card in VS Code. Several VS Code windows share one address
  and one chat list, with a dropdown on the page that names the chat and switches it. Approvals can be allowed or
  denied once from the other screen; no rules, Autopilot or restart.
  The page fits a phone: it follows the device's light or dark setting, has
  large touch targets, system fonts, handles the keyboard and the notch, and can be added to
  the home screen. Switch it on in ⚙ Settings. The Settings and Resume panels now have a
  border and shadow so they stand out from the chat.
- A Stop button (and Esc) ends a reply in the chat tabs, as Esc does in the
  terminal chat. Send stays on during a reply and steers it.
- A failed prompt shows a short message with a hint (log in again, network,
  session). The engine's rate-limit warning shows as a red line and the reply
  carries on.
- Typing while the agent works sends your message to it (it reads it at its
  next step); in the terminal Esc takes back a message it hasn't read yet.
- Optional (`kiroChat.shareEditorContext`, off by default): tell the agent
  which files are open and which is active.
- Model, mode, effort and Autopilot switching; context breakdown and
  compaction; Resume; images; slash commands.

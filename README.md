# Kiro CLI Chat

Chat with the Kiro agent inside VS Code, and carry on from your phone.

- **Remote Access from your phone.** Turn on remote access, scan a QR code,
  and watch, prompt, stop and approve your chats from a phone or any browser
  on your tailnet. It goes over [Tailscale](https://tailscale.com), is off by
  default, and nothing is hosted anywhere else. Long chats stay quick on the
  phone.
- **The agent uses your language server (C#).** It finds definitions and
  references through Roslyn instead of searching the text, renames a symbol
  and every reference in one step, and reads the errors VS Code shows after
  each edit, without running a build first. One command,
  **Kiro Chat: Set Up C# Language Server**, sets it up.
- **Several chats at once.** Editor tabs, a side bar view and terminal chats,
  each with its own conversation. They reopen after a reload, and Resume brings
  back earlier sessions. Long chats open in a fraction of a second.
- **You stay in control.** In Supervised mode every file change, command and
  rename waits for your answer: allow, deny (with a reason) or create an allow
  or deny rule. Autopilot is one switch away.
- **Slash commands.** `/usage`, `/context`, `/model`, `/compact`, `/agent`,
  `/mcp`, `/code`, `/diagnostics` and the rest of kiro-cli's commands work in
  chat tabs and terminal chats. Type `/` for a picker.
- **macOS and Windows 11.** Windows is supported on a best-effort basis.

It needs the Kiro CLI (`kiro-cli`) installed and logged in. See Requirements.

![A chat tab waiting for approval of a file change](docs/images/approval-diff.png)

## Quick start

1. Install the [Kiro CLI](https://kiro.dev) and run `kiro-cli login`.
2. Press `Cmd+Alt+K` (`Ctrl+Alt+K` on Windows), or click the Kiro Chat button
   at the top right of the editor.
3. Type a prompt and press Enter. Approve or deny the agent's changes as they
   come.

## Guides

- [Getting started](docs/guide/getting-started.md)
- [Chat tabs and the side bar chat](docs/guide/chat-tabs.md)
- [Terminal chat](docs/guide/terminal-chat.md)
- [Slash commands](docs/guide/slash-commands.md)
- [Remote access from your phone](docs/guide/remote-access.md)
- [Commands and settings](docs/guide/reference.md)
- [Troubleshooting](docs/guide/troubleshooting.md)

## Screenshots

| | |
| --- | --- |
| ![Slash command picker](docs/images/slash-picker.png) | ![Context breakdown](docs/images/context.png) |
| ![Terminal chat](docs/images/terminal-chat.png) | ![Remote access pairing card](docs/images/pairing-card.png) |

## How it works

Kiro Chat starts the agent engine with `kiro-cli acp` and talks to it over the
Agent Client Protocol (ACP, JSON-RPC over stdio), then draws its own chat UI in
VS Code. kiro-cli's own terminal UI is never launched.

The extension is built for the **v3 engine** (the Kiro Agent Server). Model and
mode switching, approvals, context breakdown, compaction, checkpoints and most
slash commands use v3-only ACP methods.

## Requirements

- macOS, or Windows 11 (PowerShell). Built and tested on an Intel Mac.
  **Windows support is new and untested on a real Windows machine**: the
  automated tests run on Windows in CI, but nobody has used the chat there yet.
  If something fails on Windows, please open an issue with the Output → Kiro
  Chat log. Linux isn't supported.
- `kiro-cli` with the v3 engine, installed and on PATH (or set
  `kiroChat.kiroCliPath`). Tested with kiro-cli 2.35.2.
- Logged in (`kiro-cli login`). The chat checks at startup and offers a login
  button if you aren't.
- VS Code 1.98 or later.
- For sending editor errors to the agent (optional, `kiroChat.shareDiagnostics`):
  an extension that reports them to VS Code, for example the C# extension or
  C# Dev Kit. For errors in files you haven't opened, set
  `dotnet.backgroundAnalysis.analyzerDiagnosticsScope` and
  `dotnet.backgroundAnalysis.compilerDiagnosticsScope` to `fullSolution`;
  Kiro Chat tells you once if they aren't. See [Chat tabs](docs/guide/chat-tabs.md).
- For the agent's code lookups in C# (optional, `kiroChat.codeIntelligence`):
  the [C# extension](https://marketplace.visualstudio.com/items?itemName=ms-dotnettools.csharp)
  2.142 or newer (C# Dev Kit installs it) and the .NET SDK. Kiro Chat runs the
  Roslyn language server that comes with the C# extension, so there is nothing
  else to install. Run **Kiro Chat: Set Up C# Language Server**: it checks
  both, says what is missing and writes `.kiro/settings/lsp.json` and the
  steering file `.kiro/steering/kiro-cli-chat-extension.md` (what the engine tells the
  agent about these tools in every chat). An existing `lsp.json` keeps its
  other languages; C# is added and the file saved. An existing steering file
  is never replaced.
- Diagnostics, Rename symbols and Code intelligence are on by default in a
  trusted folder with a C# solution or project, and off elsewhere. Changing
  one with its ⚙ checkbox saves `on` or `off` in that folder's
  `.vscode/settings.json`, which is often committed: check your diff. See [Chat tabs](docs/guide/chat-tabs.md).
- For remote access only: [Tailscale](https://tailscale.com), free for personal
  use, installed and logged in on this computer and on the phone, in the same
  tailnet, with HTTPS Certificates turned on. See
  [Remote access](docs/guide/remote-access.md). The chat works without it.

## Privacy

Your prompts, attached images and the files the agent reads are sent to Kiro
by kiro-cli, as when you use kiro-cli directly. Kiro's own content-collection
setting is in ⚙ Settings. This extension adds no telemetry and makes no
network requests of its own. With `kiroChat.shareDiagnostics` on (by
default only in a trusted folder that has a C# solution or project) the error
messages, and by default the line of code each points to, are sent with your
prompt; `kiroChat.diagnosticsIncludeSource` turns the code
lines off. With `kiroChat.codeIntelligence` on, the Kiro engine starts the
language servers named in `.kiro/settings/lsp.json` on this computer; they read
your project locally and send nothing anywhere. It is off in an untrusted
folder.

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md) for building, testing and releasing,
[docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) for how it works, and
[TEST.md](TEST.md) for the manual test checklist.

## License

MIT

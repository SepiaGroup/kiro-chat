# Troubleshooting

[Guide index](README.md) · [Getting started](getting-started.md) · [Chat tabs](chat-tabs.md) · [Terminal chat](terminal-chat.md) · [Slash commands](slash-commands.md) · [Remote access](remote-access.md) · [Reference](reference.md) · [Troubleshooting](troubleshooting.md)

Logs are in **Output → Kiro Chat** (View → Output, then pick it from the
list). They show the kiro-cli path used, the engine detected and the engine's
own messages.

- **"Could not find the kiro-cli binary"**: install kiro-cli, or set
  `kiroChat.kiroCliPath` (user settings) to its full path. `which kiro-cli`
  in a terminal (`where kiro-cli` in PowerShell) shows where it is.
- **"kiroChat.kiroCliPath is set to …, which doesn't exist"**: fix or clear
  the setting.
- **Login card keeps coming back**: run `kiro-cli login` in a terminal, then
  click Retry. `kiro-cli whoami` shows whether you're logged in.
- **"No Kiro engine runs on this machine"**: run
  `kiro-cli chat --agent-engine v3` in a terminal. If that crashes with
  `illegal hardware instruction` (SIGILL), your kiro-cli version needs AVX even
  for the engine; try updating it.
- **"The Kiro engine sent nothing for 10m 0s"**: the engine never replied to
  your prompt, so the turn was cancelled. Send it again; use Restart if it
  keeps happening. A turn that goes quiet after it has started is not stopped
  (a build can take a while); the log notes it after 30 seconds.
- **"The Kiro engine didn't answer … within …s"**: the engine hung while
  starting. Use **Restart** (or `/restart` in a terminal chat); the log shows
  the engine's last messages.
- **A reply fails with "Not authenticated" or "Session expired"**: log in
  again (the Log In command, or `/login` in the terminal chat), then send the
  message again. Network and session errors say what to try.
- **A red "busy" or rate-limit line during a reply**: the engine is short of
  capacity and retries; the reply carries on.
- **`/code` says code intelligence is not enabled**: turn on
  `kiroChat.codeIntelligence` and start a new chat (or reload the window for
  an open one). It stays off in an untrusted folder.
- **The agent's code lookups find nothing in C#**: run **Kiro Chat: Set Up C#
  Language Server**; it lists what is missing, and the Kiro Chat output has
  each check. Roslyn needs a `.sln`, `.slnx` or `.csproj` in the folder or
  below it. The first lookup in a chat waits until the solution has loaded
  (at most 45 seconds, then it goes on anyway).
- **The agent says "Language server 'kiro-roslyn' is not installed" or "No LSP
  server available for: .cs"**: Code intelligence is on but the C# extension
  is missing or older than 2.142 (the first), or `.kiro/settings/lsp.json` has
  no C# entry (the second). Nothing hangs and nothing else breaks; the agent
  just has no lookups. Run **Kiro Chat: Set Up C# Language Server**. The
  kiro-cli terminal always gives the first answer: only Kiro Chat's engine
  finds `kiro-roslyn`.
- **"The C# extension's Roslyn did not start"**: open a C# file once so the C#
  extension sets up .NET, then run the setup command again. The Kiro Chat
  output shows which .NET Roslyn was given.
- **C# lookups after updating the C# extension fail**: Kiro Chat points to the
  new version when the extension changes; reload the window if a chat that was
  open during the update still fails.
- **Engine exited**: the chat says so. Restart starts a new engine; Resume
  reopens the conversation.

Still stuck? Open an issue at
[github.com/SepiaGroup/kiro-chat/issues](https://github.com/SepiaGroup/kiro-chat/issues)
with the Output → Kiro Chat log.

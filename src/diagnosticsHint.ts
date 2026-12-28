// The short note the agent gets once per chat when diagnostics are on. Without
// it the agent neither checks its changes with get_diagnostics nor runs the
// build after editing (verified live: with no note it did neither, with this
// one it did both). Pure.

/** The URI of the context item that carries the note. */
export const HINT_URI = "vscode-diagnostics-note";

/**
 * `toolOffered`: the engine was told at start that this client answers
 * get_diagnostics. Without that the agent has no such tool, so the note must not name it.
 */
export function agentHintText(toolOffered: boolean): string {
  return (
    "Kiro Chat note: the user shares VS Code diagnostics with you. After you change code, " +
    (toolOffered
      ? "first check the files you changed with the get_diagnostics tool (it is faster than a build), and only then run the project's build, if it has one."
      : "run the project's build, if it has one.")
  );
}

/** One line for the chat saying what the agent was told. */
export function agentHintNotice(toolOffered: boolean): string {
  return toolOffered
    ? "Told the agent to check its changes with get_diagnostics and then build."
    : "Told the agent to build after changing code. The get_diagnostics tool is not offered in this chat: diagnostics were turned on after it started, so reload the window to add it.";
}

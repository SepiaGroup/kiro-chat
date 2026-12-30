// The steering file the C# setup offers to write into a folder: what the
// engine tells the agent in every chat about the tools Kiro Chat sets up.
// Pure.
//
// Why a steering file and not a note in the prompt: the engine loads
// `.kiro/steering/*.md` (front matter `inclusion: always`) into every chat
// itself, in both chat UIs and in the kiro-cli terminal, and the user can read,
// edit or delete it. Checked live on a 10-project solution: with the C# line
// the agent used the code tool's references and ran no grep; without it, it
// ran both. Without the diagnostics line the agent neither checks its changes
// nor builds after an edit (checked with the engine). Renames go to
// semantic_rename, not the code tool's rename_symbol: both made the same 46
// edits, but rename_symbol writes the files with no "Review changes" step in
// Supervised mode, so it cannot be rejected (checked with the engine).

import * as path from "path";

/** Where the file goes, relative to the folder. The engine reads steering only from `.kiro/steering/`. */
export const STEERING_RELATIVE = path.join(".kiro", "steering", "kiro-cli-chat-extension.md");

/** The file's text. Worded to stay true where a tool is missing (diagnostics off, or another client such as the Kiro IDE). */
export function steeringText(): string {
  return [
    "---",
    "inclusion: always",
    "---",
    "",
    "# C# tools (written by the Kiro CLI Chat extension)",
    "",
    "- For C# definitions, references and symbols, use the code intelligence tool. Its results come from the C# compiler with the whole solution loaded, so they are complete. Use them as they are. Don't also run grep or another text search to check them.",
    "- To rename a symbol, use the semantic_rename tool if you have it.",
    "- After you change code, if you have the get_diagnostics tool, first check the files you changed with it (it is faster than a build). Then run the project's build, if it has one.",
    "",
  ].join("\n");
}

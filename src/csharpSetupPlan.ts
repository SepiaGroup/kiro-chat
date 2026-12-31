// What one run of "Kiro Chat: Set Up C# Language Server" does in a folder,
// and the text of the one question that covers all of it. Pure: extension.ts
// asks, then carries out the steps.
//
// Every step that touches the user's files or clipboard is in the question,
// so nothing happens that the user did not see listed.

import type { LspWritePlan } from "./lspConfig";

export const LSP_JSON_RELATIVE = ".kiro/settings/lsp.json";

export type SetupStep =
  /** Write a new lsp.json. */
  | { kind: "createLsp"; text: string }
  /** Add C# to the lsp.json that is there, keeping the rest. */
  | { kind: "updateLsp"; text: string }
  /** lsp.json can't be changed safely: put the C# entry on the clipboard and open the file to paste it. */
  | { kind: "pasteLsp"; snippet: string; reason: string }
  /** Write the steering file (never over one that is there). */
  | { kind: "writeSteering"; text: string };

export interface SetupPlan {
  steps: SetupStep[];
  /** The confirm's title and one line per step; undefined when there is nothing to do. */
  question?: { title: string; lines: string[] };
}

export interface SetupInputs {
  folderName: string;
  lsp: LspWritePlan;
  /** The command lsp.json makes the engine start (for the question). */
  command: string;
  steeringRelative: string;
  steeringPresent: boolean;
  steeringText: string;
}

export function planCSharpSetup(i: SetupInputs): SetupPlan {
  const steps: SetupStep[] = [];
  const lines: string[] = [];
  const starts = `so the Kiro engine starts "${i.command}" for C# files: Roslyn from the C# extension, through Kiro Chat.`;
  if (i.lsp.kind === "create") {
    steps.push({ kind: "createLsp", text: i.lsp.text });
    lines.push(`Write ${LSP_JSON_RELATIVE}, ${starts}`);
  } else if (i.lsp.kind === "update") {
    steps.push({ kind: "updateLsp", text: i.lsp.text });
    lines.push(`Add C# to ${LSP_JSON_RELATIVE} (the languages already in it stay as they are), ${starts}`);
  } else if (i.lsp.kind === "merge") {
    steps.push({ kind: "pasteLsp", snippet: i.lsp.snippet, reason: i.lsp.reason });
    lines.push(
      `${i.lsp.reason} Kiro Chat won't change ${LSP_JSON_RELATIVE}: it puts the C# entry on your clipboard and opens the file, so you can paste it into "languages".`
    );
  }
  if (!i.steeringPresent) {
    steps.push({ kind: "writeSteering", text: i.steeringText });
    lines.push(
      `Write ${i.steeringRelative}, a steering file the engine gives the agent in every chat: use the code tool's C# results as they are, without a text search to check them, rename with Semantic Rename, and check changed files with get_diagnostics before building. You can edit or delete it.`
    );
  }
  return steps.length > 0 ? { steps, question: { title: `Set up the C# tools in ${i.folderName}?`, lines } } : { steps };
}

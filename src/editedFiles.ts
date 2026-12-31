// The files the agent edited in this chat, read from its tool events, so their
// diagnostics can be sent first. Pure: no vscode, the clock is injected.

import { resolve } from "path";
import { inside, pathKey } from "./editorContext";
import { ChatEvent } from "./types";

/** Most files remembered; the oldest edits are dropped first. */
export const MAX_EDITED = 100;

/** ACP tool kinds that change files. */
const WRITE_KINDS = new Set(["edit", "delete", "move"]);

export class EditedFiles {
  /** `pathKey` -> the path and when it was last edited. Map order is oldest edit first. */
  private readonly files = new Map<string, { path: string; at: number }>();
  private last: number | undefined;

  constructor(
    private readonly cwd: string,
    private readonly now: () => number = Date.now
  ) {}

  /** Remember the files a tool call or its update changed (true when a file was recorded). Other events are ignored. */
  note(ev: ChatEvent): boolean {
    let paths: string[] = [];
    if (ev.kind === "toolCall") {
      const writes = WRITE_KINDS.has(ev.toolKind ?? "") || ev.diff !== undefined;
      paths = writes ? [...(ev.paths ?? []), ...(ev.diff ? [ev.diff.path] : [])] : [];
    } else if (ev.kind === "toolUpdate" && ev.diff) {
      paths = [ev.diff.path];
    }
    return this.add(paths);
  }

  /** Record files changed some other way than a tool event (a rename done through the editor). True when one was recorded. */
  add(paths: string[]): boolean {
    let recorded = false;
    for (const p of paths) {
      if (!p) {
        continue;
      }
      const abs = resolve(this.cwd, p);
      if (!inside(this.cwd, abs)) {
        continue;
      }
      const at = this.now();
      const key = pathKey(abs);
      this.files.delete(key); // so a repeat edit moves to the newest end
      this.files.set(key, { path: abs, at });
      this.last = at;
      recorded = true;
      if (this.files.size > MAX_EDITED) {
        this.files.delete(this.files.keys().next().value as string);
      }
    }
    return recorded;
  }

  /** Absolute paths, oldest edit first. */
  list(): string[] {
    return [...this.files.values()].map((f) => f.path);
  }

  /** Milliseconds since the latest edit, or undefined when nothing was edited. */
  sinceLastEdit(): number | undefined {
    return this.last === undefined ? undefined : this.now() - this.last;
  }

  clear(): void {
    this.files.clear();
    this.last = undefined;
  }
}

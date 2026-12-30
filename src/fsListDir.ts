// Lists a folder for the project search (`findProjectFile`). Not pure (reads
// the disk) and free of vscode, because the gate (roslynGateMain.ts) bundles it
// too. One copy for the extension, its settings code and the gate.

import * as fs from "fs";
import type { DirEntry } from "./lspCheck";

/** The folder's entries; none when it can't be read (gone, no permission). */
export function fsListDir(dir: string): DirEntry[] {
  try {
    return fs.readdirSync(dir, { withFileTypes: true }).map((e) => ({ name: e.name, isDir: e.isDirectory() }));
  } catch {
    return [];
  }
}

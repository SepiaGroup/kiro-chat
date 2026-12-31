import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { fsListDir } from "./fsListDir";

test("fsListDir lists files and folders, and nothing for a folder that isn't there", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kiro-listdir-"));
  try {
    fs.mkdirSync(path.join(dir, "src"));
    fs.writeFileSync(path.join(dir, "App.csproj"), "");
    const entries = fsListDir(dir).sort((a, b) => a.name.localeCompare(b.name));
    assert.deepEqual(entries, [
      { name: "App.csproj", isDir: false },
      { name: "src", isDir: true },
    ]);
    assert.deepEqual(fsListDir(path.join(dir, "missing")), []);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

import { test } from "node:test";
import assert from "node:assert/strict";
import { join } from "path";
import { mkdirSync, mkdtempSync, realpathSync, symlinkSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { editorContextNotice, editorContextText, insideReal, MAX_OPEN_FILES, pathKey, pickEditorContext } from "./editorContext";
import { removeTempDir } from "./testTemp";

test("only files inside the folder are reported, once each", () => {
  const r = pickEditorContext(
    { active: "/w/a.ts", open: ["/w/a.ts", "/w/src/b.ts", "/w/a.ts", "/etc/hosts", "/w/../x", "/wx/c.ts", "rel.ts", "/w"] },
    "/w"
  );
  assert.deepEqual(r, { active: "/w/a.ts", open: ["/w/a.ts", "/w/src/b.ts"] });
});

test("an active file outside the folder is dropped", () => {
  assert.deepEqual(pickEditorContext({ active: "/etc/hosts", open: [] }, "/w"), { active: undefined, open: [] });
});

test("the list is capped", () => {
  const open = Array.from({ length: MAX_OPEN_FILES + 20 }, (_, i) => `/w/f${i}.ts`);
  assert.equal(pickEditorContext({ open }, "/w").open.length, MAX_OPEN_FILES);
});

test("the context text lists relative paths; nothing open means no text", () => {
  const A = join("src", "a.ts"); // the folder's own separator
  assert.equal(editorContextText({ open: [] }, "/w"), undefined);
  assert.equal(
    editorContextText({ active: "/w/src/a.ts", open: ["/w/src/a.ts", "/w/b.md"] }, "/w"),
    `Editor context from the user's VS Code (paths relative to the workspace folder). It is current; an engine note saying no files are open can't see the editor.\nActive file: ${A}\nOpen files:\n- ${A}\n- b.md`
  );
  assert.match(editorContextText({ open: ["/w/b.md"] }, "/w") ?? "", /Active file: none/);
  assert.equal(editorContextNotice({ active: "/w/src/a.ts", open: ["/w/src/a.ts", "/w/b.md"] }, "/w"), `Sent editor context: active ${A}, 2 open files.`);
  assert.equal(editorContextNotice({ open: ["/w/b.md"] }, "/w"), "Sent editor context: 1 open file.");
});

test("insideReal follows links: the real paths decide", () => {
  const links: Record<string, string> = { "/w/link": "/etc", "/w/link/passwd": "/etc/passwd", "/w": "/w", "/w/a.cs": "/w/a.cs" };
  const real = (p: string): string => {
    const r = links[p];
    if (r === undefined) {
      throw new Error("ENOENT");
    }
    return r;
  };
  assert.equal(insideReal("/w", "/w/a.cs", real), true);
  assert.equal(insideReal("/w", "/w/link/passwd", real), false, "inside by name, outside by target");
  assert.equal(insideReal("/w", "/w/missing.cs", real), false, "a path that can't be resolved is not inside");
});

test("insideReal on a real symlink out of the folder, and on a folder that is itself reached through a link", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "kiro-real-"));
  t.after(() => removeTempDir(dir));
  const root = join(dir, "root");
  const outside = join(dir, "outside");
  mkdirSync(root);
  mkdirSync(outside);
  writeFileSync(join(root, "own.cs"), "x");
  writeFileSync(join(outside, "secret.cs"), "y");
  try {
    symlinkSync(outside, join(root, "link"), "dir");
    symlinkSync(root, join(dir, "viaLink"), "dir");
  } catch {
    t.skip("this system does not allow symbolic links here");
    return;
  }
  assert.equal(insideReal(root, join(root, "own.cs"), realpathSync), true);
  assert.equal(insideReal(root, join(root, "link", "secret.cs"), realpathSync), false);
  assert.equal(insideReal(join(dir, "viaLink"), join(dir, "viaLink", "own.cs"), realpathSync), true, "a folder reached through a link still holds its files");
});

test("pathKey ignores case and drive letters only on Windows", () => {
  assert.equal(pathKey("C:\\W\\A.cs", "win32"), pathKey("c:\\w\\a.cs", "win32"));
  assert.notEqual(pathKey("/w/A.cs", "darwin"), pathKey("/w/a.cs", "darwin"));
});

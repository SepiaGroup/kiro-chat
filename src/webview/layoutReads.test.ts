// Guards the fix for slow long chats: reading layout (scrollHeight and the
// like) for every message made a replay quadratic (8.5 s for 2,800 messages
// in WebKit). Layout may be read only in the places listed here: scroll
// events, the once-per-frame scroll, a trim (rare) and the input box.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "fs";
import { join } from "path";

const dir = join(__dirname, "..", "..", "src", "webview");
const READS = /\b(scrollHeight|scrollTop|offsetHeight|clientHeight|offsetTop|getBoundingClientRect|getComputedStyle)\b/;

/** Lines allowed to read layout, by file: each is a substring of the line. */
const ALLOWED: Record<string, string[]> = {
  "ui.ts": [
    "return el.scrollHeight - el.scrollTop - el.clientHeight < 40;", // measureAtBottom: scroll events only
    "e.scrollTop = e.scrollHeight;", // the once-per-frame scroll
    "measureAtBottom(el), el.scrollTop, lastTop);", // scroll events only
    "lastTop = el.scrollTop;",
    "const border = inputEl.offsetHeight - inputEl.clientHeight;", // autoGrow: the input box
    "inputEl.style.height = Math.min(inputEl.scrollHeight + border, 200)",
  ],
  "remoteShim.ts": [
    "l.scrollHeight - l.scrollTop - l.clientHeight < 40, l.scrollTop, listTop", // scroll events only
    "listTop = l.scrollTop;",
    "const before = atBottom ? 0 : list.scrollHeight;", // only when trimming
    "list.scrollTop -= before - list.scrollHeight;",
  ],
};

test("the webview reads layout only in scroll events, the frame, a trim and the input box", () => {
  const found: string[] = [];
  for (const file of readdirSync(dir).filter((f) => f.endsWith(".ts") && !f.endsWith(".test.ts"))) {
    readFileSync(join(dir, file), "utf8")
      .split(/\r?\n/) // Windows checkouts have CRLF; a "\r" left on the line kept comments from being stripped
      .forEach((line, i) => {
        const code = line.replace(/\/\/.*$/, "");
        if (READS.test(code) && !(ALLOWED[file] ?? []).some((ok) => code.includes(ok))) {
          found.push(`${file}:${i + 1}: ${line.trim()}`);
        }
      });
  }
  assert.deepEqual(found, [], "a layout read per message makes long chats slow again; read it in a scroll event or once per frame (ui.ts)");
});

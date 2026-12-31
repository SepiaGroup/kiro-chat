// AcpClient against a fake engine process speaking JSON-RPC over stdio.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { AcpClient, type AcpClientOptions } from "./acpClient";
import type { ChangedFile, RenamePlan, RenameRequest, RenameSource } from "./renameTool";
import { removeTempDir } from "./testTemp";
import type { ChatEvent } from "./types";

const dir = mkdtempSync(join(tmpdir(), "kiro-fake-"));
test.after(() => removeTempDir(dir));

/**
 * Write a fake engine and return its folder, which is also the folder the client
 * works in. The program is node itself and the engine is the file `acp` there
 * (node runs the file named by the first argument), so it starts the same way on
 * Windows, where a `#!` script can't. `onRequest(msg, send)` runs in the fake for
 * each request from the client; it's given as source text.
 */
function fakeEngine(name: string, onRequest: string): string {
  const folder = join(dir, name);
  mkdirSync(folder);
  writeFileSync(
    join(folder, "acp"),
    `const send = (m) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...m }) + "\\n");
const answers = new Map();
let buf = "";
process.stdin.on("data", (c) => {
  buf += c;
  let i;
  while ((i = buf.indexOf("\\n")) >= 0) {
    const msg = JSON.parse(buf.slice(0, i));
    buf = buf.slice(i + 1);
    if (msg.method === undefined) { const a = answers.get(msg.id); answers.delete(msg.id); a && a(msg); continue; }
    const ask = (m) => new Promise((r) => { answers.set(m.id, r); send(m); });
    (${onRequest})(msg, send, ask);
  }
});
`
  );
  return folder;
}

const BASIC = `(msg, send, ask) => {
  if (msg.method === "initialize") send({ id: msg.id, result: { protocolVersion: 1 } });
  if (msg.method === "session/new") send({ id: msg.id, result: { sessionId: "s1" } });
}`;

/** stderr and stdout are separate pipes, so a log line can arrive after the reply it belongs to. */
async function eventually(what: string, cond: () => boolean, ms = 3000): Promise<void> {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) {
      throw new Error("timed out waiting for " + what);
    }
    await new Promise((r) => setTimeout(r, 10));
  }
}

function client(
  folder: string,
  timeoutsMs?: Record<string, number>,
  extra: Pick<AcpClientOptions, "initialResponseTimeoutMs" | "editorContext" | "diagnostics" | "diagnosticsWaitMs" | "rename" | "trustAllTools"> = {},
  cliPath: string = process.execPath
): { c: AcpClient; events: ChatEvent[]; logs: string[] } {
  const c = new AcpClient({ cliPath, engine: "v3", cwd: folder, timeoutsMs, ...extra });
  const events: ChatEvent[] = [];
  const logs: string[] = [];
  c.on("event", (e: ChatEvent) => events.push(e));
  c.on("log", (l: string) => logs.push(l));
  return { c, events, logs };
}

test("handshake opens a session; stopReason cancelled is reported as cancelled", async () => {
  const cli = fakeEngine(
    "cancel",
    `(msg, send, ask) => {
      (${BASIC})(msg, send, ask);
      if (msg.method === "session/prompt") send({ id: msg.id, result: { stopReason: "cancelled" } });
    }`
  );
  const { c, events } = client(cli);
  try {
    assert.equal(await c.start(), false);
    assert.equal(c.currentSessionId, "s1");
    await c.prompt("hi");
    const fin = events.find((e) => e.kind === "runFinished");
    assert.deepEqual(fin, { kind: "runFinished", status: "cancelled", stopReason: "cancelled" });
  } finally {
    c.dispose();
  }
});

test("unknown engine requests get method-not-found, string ids included", async () => {
  const cli = fakeEngine(
    "unknown",
    `async (msg, send, ask) => {
      (${BASIC})(msg, send, ask);
      if (msg.method === "session/prompt") {
        const reply = await ask({ id: "x1", method: "fs/read_text_file", params: { path: "/etc/hosts" } });
        process.stderr.write("got " + JSON.stringify(reply.error) + "\\n");
        send({ id: msg.id, result: { stopReason: "end_turn", echo: reply } });
      }
    }`
  );
  const { c, logs } = client(cli);
  try {
    await c.start();
    await c.prompt("hi");
    await eventually("the engine's report of the error it got", () => logs.some((l) => l.includes('"code":-32601')));
  } finally {
    c.dispose();
  }
});

test("a request the engine never answers times out", async () => {
  const cli = fakeEngine("hang", `(msg) => {}`);
  const { c } = client(cli, { initialize: 300 });
  try {
    await assert.rejects(c.start(), /didn't answer initialize within/);
  } finally {
    c.dispose();
  }
});

test("an engine dying mid-turn rejects the prompt, ends the turn and doesn't crash later writes", async () => {
  const cli = fakeEngine(
    "die",
    `(msg, send, ask) => {
      (${BASIC})(msg, send, ask);
      if (msg.method === "session/prompt") { process.stderr.write("boom: par"); process.stderr.write("tial line\\n"); process.exit(3); }
    }`
  );
  const { c, events, logs } = client(cli);
  const exited = new Promise((r) => c.once("exit", r));
  try {
    await c.start();
    await assert.rejects(c.prompt("hi"), /exited \(code=3\)/);
    assert.equal(await exited, 3);
    assert.ok(events.some((e) => e.kind === "runFinished" && e.status === "error"));
    // stderr split across chunks arrives as one line.
    await eventually("the split stderr line", () => logs.includes("boom: partial line"));
    // Writing after exit is a no-op, not an EPIPE crash.
    c.cancel();
    await assert.rejects(c.setMode("plan"), /isn't running/);
  } finally {
    c.dispose();
  }
});

test("a missing binary fails start with a clear error", async () => {
  const { c } = client(dir, undefined, {}, join(dir, "does-not-exist"));
  await assert.rejects(c.start(), /Couldn't start .*ENOENT/);
  c.dispose();
});

// Engine side of a chat message: the agent's reply as one text chunk.
const SAY = `(send, text) => send({ method: "session/update", params: { sessionId: "s1", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text } } } })`;

function chunks(events: ChatEvent[]): string[] {
  return events.flatMap((e) => (e.kind === "assistantChunk" ? [e.text] : []));
}

test("the agent's question is shown, and the answer reaches the engine", async () => {
  const cli = fakeEngine(
    "question",
    `async (msg, send, ask) => {
      if (msg.method === "initialize") {
        send({ id: msg.id, result: { protocolVersion: 1, advertised: msg.params.clientCapabilities._meta } });
      }
      if (msg.method === "session/new") send({ id: msg.id, result: { sessionId: "s1" } });
      if (msg.method === "session/prompt") {
        const a = await ask({ id: "q-1", method: "_kiro/userInput", params: { sessionId: "s1", toolCallId: "t1", question: "Pick", options: [{ title: "red" }, { title: "blue" }] } });
        (${SAY})(send, JSON.stringify(a.result));
        send({ id: msg.id, result: { stopReason: "end_turn" } });
      }
    }`
  );
  const { c, events } = client(cli);
  let advertised: unknown;
  c.once("initialized", (r: { advertised?: unknown }) => (advertised = r.advertised));
  c.on("event", (e: ChatEvent) => {
    if (e.kind === "question") {
      c.answerQuestion(e.requestId, "  blue ");
    }
  });
  try {
    await c.start();
    assert.deepEqual(advertised, { kiro: { userInput: true } });
    await c.prompt("go");
    const q = events.find((e) => e.kind === "question");
    assert.deepEqual(q && q.kind === "question" && [q.requestId, q.question], ["q-1", { toolCallId: "t1", question: "Pick", options: [{ title: "red" }, { title: "blue" }] }]);
    assert.deepEqual(chunks(events), ['{"action":"answered","answer":"blue"}']);
    // Answering twice, or an unknown id, does nothing.
    c.answerQuestion("q-1", "red");
    c.answerQuestion("nope", "red");
  } finally {
    c.dispose();
  }
});

test("cancelling skips the waiting question; a question without text is skipped too", async () => {
  const cli = fakeEngine(
    "question-cancel",
    `async (msg, send, ask) => {
      (${BASIC})(msg, send, ask);
      if (msg.method === "session/prompt") {
        const bad = await ask({ id: "q-0", method: "_kiro/userInput", params: { question: "" } });
        const a = await ask({ id: "q-1", method: "_kiro/userInput", params: { toolCallId: "t1", question: "Pick", options: [] } });
        (${SAY})(send, JSON.stringify([bad.result, a.result]));
        send({ id: msg.id, result: { stopReason: "cancelled" } });
      }
    }`
  );
  const { c, events } = client(cli);
  c.on("event", (e: ChatEvent) => {
    if (e.kind === "question") {
      c.cancel();
    }
  });
  try {
    await c.start();
    await c.prompt("go");
    assert.ok(events.some((e) => e.kind === "questionResolved" && e.toolCallId === "t1" && e.requestId === "q-1"));
    assert.deepEqual(chunks(events), ['[{"action":"dismissed"},{"action":"dismissed"}]']);
  } finally {
    c.dispose();
  }
});

test("@file: puts the file in the prompt and keeps what was typed as the display text", async () => {
  const cli = fakeEngine(
    "mention",
    `(msg, send, ask) => {
      (${BASIC})(msg, send, ask);
      if (msg.method === "session/prompt") {
        (${SAY})(send, JSON.stringify({ blocks: msg.params.prompt, meta: msg.params._meta }));
        send({ id: msg.id, result: { stopReason: "end_turn" } });
      }
    }`
  );
  writeFileSync(join(cli, "note.txt"), "remember the milk");
  const { c, events, logs } = client(cli);
  try {
    await c.start();
    await c.prompt("what is in @file:note.txt and @file:missing.txt?");
    const sent = JSON.parse(chunks(events)[0]);
    assert.deepEqual(sent.blocks, [
      { type: "text", text: 'what is in <attached_file path="note.txt"> remember the milk </attached_file> and @file:missing.txt?' },
    ]);
    assert.deepEqual(sent.meta, { kiro: { displayText: "what is in @file:note.txt and @file:missing.txt?" } });
    assert.ok(events.some((e) => e.kind === "notice" && e.text === "Attached: note.txt. Not attached: missing.txt (not a file)."));
    assert.ok(logs.includes("@file:missing.txt was not attached (not a file)"), logs.join("\n"));
    // No attachment: nothing extra is sent.
    events.length = 0;
    await c.prompt("plain");
    assert.deepEqual(JSON.parse(chunks(events)[0]), { blocks: [{ type: "text", text: "plain" }] });
    assert.ok(!events.some((e) => e.kind === "notice"));
  } finally {
    c.dispose();
  }
});

test("a prompt the engine never answers is cancelled and fails with a clear error", async () => {
  const cli = fakeEngine(
    "silent",
    `(msg, send, ask) => {
      (${BASIC})(msg, send, ask);
      if (msg.method === "session/cancel") process.stderr.write("engine got cancel\\n");
    }`
  );
  const { c, events, logs } = client(cli, undefined, { initialResponseTimeoutMs: 200 });
  try {
    await c.start();
    await assert.rejects(c.prompt("hi"), /sent nothing for 0s, so the turn was cancelled/);
    assert.ok(events.some((e) => e.kind === "runFinished" && e.status === "error"));
    assert.ok(logs.some((l) => l.includes("cancelling the turn")));
    await eventually("the engine's report of the cancel", () => logs.includes("engine got cancel"));
  } finally {
    c.dispose();
  }
});

test("any sign of life from the engine ends the first-reply limit", async () => {
  const cli = fakeEngine(
    "slow",
    `(msg, send, ask) => {
      (${BASIC})(msg, send, ask);
      if (msg.method === "session/prompt") {
        setTimeout(() => (${SAY})(send, "thinking"), 50);
        setTimeout(() => send({ id: msg.id, result: { stopReason: "end_turn" } }), 500);
      }
    }`
  );
  const { c, events } = client(cli, undefined, { initialResponseTimeoutMs: 200 });
  try {
    await c.start();
    await c.prompt("hi");
    assert.deepEqual(chunks(events), ["thinking"]);
    assert.ok(events.some((e) => e.kind === "runFinished" && e.status === "success"));
  } finally {
    c.dispose();
  }
});

test("open editor files go in as a context item, only when they changed", async () => {
  const cli = fakeEngine(
    "editor",
    `(msg, send, ask) => {
      (${BASIC})(msg, send, ask);
      if (msg.method === "session/prompt") {
        (${SAY})(send, JSON.stringify(msg.params.prompt.filter((b) => b.type === "resource")));
        send({ id: msg.id, result: { stopReason: "end_turn" } });
      }
    }`
  );
  let ctx: { active?: string; open: string[] } = { active: cli + "/a.ts", open: [cli + "/a.ts", cli + "/b.md"] };
  const { c, events } = client(cli, undefined, { editorContext: () => ctx });
  const sent = (): unknown[] => JSON.parse(chunks(events).at(-1) ?? "null");
  const notices = (): string[] => events.flatMap((e) => (e.kind === "notice" ? [e.text] : []));
  try {
    await c.start();
    await c.prompt("one");
    assert.deepEqual(sent(), [
      {
        type: "resource",
        resource: {
          uri: "vscode-editor-context",
          mimeType: "text/plain",
          text: "Editor context from the user's VS Code (paths relative to the workspace folder). It is current; an engine note saying no files are open can't see the editor.\nActive file: a.ts\nOpen files:\n- a.ts\n- b.md",
        },
      },
    ]);
    assert.deepEqual(notices(), ["Sent editor context: active a.ts, 2 open files."]);
    await c.prompt("two"); // unchanged: not sent again
    assert.deepEqual(sent(), []);
    ctx = { open: [cli + "/b.md"] };
    await c.prompt("three");
    assert.equal((sent() as Array<{ resource: { text: string } }>)[0].resource.text.includes("Active file: none"), true);
    ctx = { open: [] }; // nothing open: nothing to say
    await c.prompt("four");
    assert.deepEqual(sent(), []);
    assert.equal(notices().length, 2);
  } finally {
    c.dispose();
  }
});

// An engine that answers each prompt with the context items it got, and edits a
// file when the prompt says "edit". It logs "PROMPT" on stderr for every prompt it gets.
const DIAG_ENGINE = `(msg, send, ask) => {
  (${BASIC})(msg, send, ask);
  if (msg.method === "session/prompt") {
    process.stderr.write("PROMPT\\n");
    if (JSON.stringify(msg.params.prompt).includes("edit")) {
      send({ method: "session/update", params: { sessionId: "s1", update: { sessionUpdate: "tool_call", toolCallId: "t1", title: "Edit", kind: "edit", locations: [{ path: "src/a.cs" }] } } });
    }
    (${SAY})(send, JSON.stringify(msg.params.prompt.filter((b) => b.type === "resource")));
    send({ id: msg.id, result: { stopReason: "end_turn" } });
  }
}`;

const TOOL_ANSWER = {
  diagnostics: { "src/a.cs": [{ severity: "error", message: "CS0103: no x", range: { start: { line: 5, character: 4 }, end: { line: 5, character: 5 } } }] },
  errors: {},
  message: "1 error, 0 warnings in 1 file.",
};

function diagSource(): {
  source: import("./diagnosticsContext").DiagnosticsSource;
  state: {
    enabled: boolean;
    text?: string;
    reportedFor: string[][];
    listeners: Set<(files: string[]) => void>;
    toolCalls: string[][];
    toolFails: boolean;
    hint: boolean;
  };
} {
  const state = {
    enabled: true,
    text: undefined as string | undefined,
    reportedFor: [] as string[][],
    listeners: new Set<(files: string[]) => void>(),
    toolCalls: [] as string[][],
    toolFails: false,
    hint: false, // off in the tests that count the prompt's context items; the note has its own tests
  };
  return {
    state,
    source: {
      enabled: () => state.enabled,
      agentHint: () => state.hint,
      report: (edited) => {
        state.reportedFor.push(edited);
        return { text: state.text, notice: state.text ? "Sent diagnostics: 1 error in 1 file." : undefined, errors: 1, warnings: 0, files: 1, omitted: 0 };
      },
      forFiles: (paths) => {
        state.toolCalls.push(paths);
        if (state.toolFails) {
          throw new Error("vscode is gone");
        }
        return TOOL_ANSWER;
      },
      onChange: (cb) => {
        state.listeners.add(cb);
        return { dispose: () => state.listeners.delete(cb) };
      },
    },
  };
}

const sentResources = (events: ChatEvent[]): Array<{ resource: { uri: string; text: string } }> => JSON.parse(chunks(events).at(-1) ?? "[]");
const noticesOf = (events: ChatEvent[]): string[] => events.flatMap((e) => (e.kind === "notice" ? [e.text] : []));

test("diagnostics go in as a context item only when they changed; fixed ones are said once", async () => {
  const cli = fakeEngine("diag", DIAG_ENGINE);
  const { source, state } = diagSource();
  const { c, events } = client(cli, undefined, { diagnostics: source });
  try {
    await c.start();
    await c.prompt("none yet"); // nothing to report, nothing reported before: no block
    assert.deepEqual(sentResources(events), []);
    state.text = "ERR1";
    await c.prompt("one");
    assert.deepEqual(sentResources(events).map((r) => [r.resource.uri, r.resource.text]), [["vscode-diagnostics", "ERR1"]]);
    await c.prompt("same"); // unchanged: not sent again
    assert.deepEqual(sentResources(events), []);
    state.text = "ERR2";
    await c.prompt("changed");
    assert.equal(sentResources(events)[0].resource.text, "ERR2");
    state.text = undefined; // all fixed: said once
    await c.prompt("fixed");
    assert.match(sentResources(events)[0].resource.text, /none now/);
    await c.prompt("still fixed");
    assert.deepEqual(sentResources(events), []);
    assert.deepEqual(noticesOf(events), ["Sent diagnostics: 1 error in 1 file.", "Sent diagnostics: 1 error in 1 file.", "No diagnostics now."]);
  } finally {
    c.dispose();
  }
});

test("with the setting off nothing is sent, and the model is told afresh when it is on again", async () => {
  const cli = fakeEngine("diag-off", DIAG_ENGINE);
  const { source, state } = diagSource();
  state.text = "ERR1";
  const { c, events } = client(cli, undefined, { diagnostics: source });
  try {
    await c.start();
    await c.prompt("one");
    assert.equal(sentResources(events).length, 1);
    state.enabled = false;
    await c.prompt("off");
    assert.deepEqual(sentResources(events), []);
    state.enabled = true;
    await c.prompt("on again");
    assert.equal(sentResources(events)[0].resource.text, "ERR1");
  } finally {
    c.dispose();
  }
});

test("after the agent edits a file the prompt waits for the language server, says so, and reports that file", async () => {
  const cli = fakeEngine("diag-edit", DIAG_ENGINE);
  const { source, state } = diagSource();
  state.text = "ERR1";
  const wait = { minMs: 150, quietMs: 50, maxMs: 500, slowAfterMs: 60 };
  const { c, events } = client(cli, undefined, { diagnostics: source, diagnosticsWaitMs: wait });
  try {
    await c.start();
    await c.prompt("edit it"); // the engine edits src/a.cs during this turn
    assert.deepEqual(state.reportedFor[0], []); // before any edit nothing is waited for or listed
    assert.deepEqual(c.editedFiles(), [join(cli, "src", "a.cs")]);
    const t = Date.now();
    await c.prompt("next");
    assert.ok(Date.now() - t >= 140, "waited for the language server");
    assert.deepEqual(state.reportedFor[1], [join(cli, "src", "a.cs")]);
    assert.ok(noticesOf(events).includes("Waiting for the language server's diagnostics…"));
    assert.equal(state.listeners.size, 0, "the subscription is dropped");
    const t2 = Date.now();
    await c.prompt("again"); // already waited for this edit: no second wait
    assert.ok(Date.now() - t2 < 140);
  } finally {
    c.dispose();
  }
});

test("edits replayed by session/load are not counted as edited now: no label, no wait", async () => {
  const cli = fakeEngine(
    "diag-replay",
    `(msg, send, ask) => {
      (${DIAG_ENGINE})(msg, send, ask);
      if (msg.method === "session/load") {
        send({ method: "session/update", params: { sessionId: "s1", update: { sessionUpdate: "tool_call", toolCallId: "old", title: "Edit", kind: "edit", locations: [{ path: "src/a.cs" }] } } });
        send({ id: msg.id, result: {} });
      }
    }`
  );
  const { source, state } = diagSource();
  state.text = "ERR1";
  const wait = { minMs: 300, quietMs: 50, maxMs: 300, slowAfterMs: 60 };
  const { c, events } = client(cli, undefined, { diagnostics: source, diagnosticsWaitMs: wait });
  try {
    assert.equal(await c.start("s1"), true); // resumed: the engine replays the old edit
    assert.deepEqual(c.editedFiles(), []);
    const t = Date.now();
    await c.prompt("next");
    assert.ok(Date.now() - t < 250, "no wait for an edit from the old history");
    assert.deepEqual(state.reportedFor[0], []);
    assert.equal(noticesOf(events).includes("Waiting for the language server's diagnostics…"), false);
    await c.prompt("edit it"); // a real edit after the load still counts
    assert.deepEqual(c.editedFiles(), [join(cli, "src", "a.cs")]);
  } finally {
    c.dispose();
  }
});

// An engine that, on each prompt, asks the client for diagnostics like its get_diagnostics tool does.
// It logs the client's capabilities, how long the answer took ("TOOL <ms> <result or error>") and cancels ("CANCEL").
const TOOL_ENGINE = `async (msg, send, ask) => {
  (${BASIC})(msg, send, ask);
  if (msg.method === "initialize") process.stderr.write("INIT " + JSON.stringify(msg.params.clientCapabilities._meta.kiro) + "\\n");
  if (msg.method === "session/cancel") process.stderr.write("CANCEL\\n");
  if (msg.method === "session/prompt") {
    if (JSON.stringify(msg.params.prompt).includes("edit")) {
      send({ method: "session/update", params: { sessionId: "s1", update: { sessionUpdate: "tool_call", toolCallId: "t1", title: "Edit", kind: "edit", locations: [{ path: "src/a.cs" }] } } });
    }
    const asked = Date.now();
    const reply = await ask({ id: "d" + asked, method: "_kiro/tool/get_diagnostics", params: { sessionId: "s1", paths: ["src/a.cs", "../etc"] } });
    process.stderr.write("TOOL " + (Date.now() - asked) + " " + JSON.stringify(reply.result ?? { error: reply.error.message }) + "\\n");
    send({ id: msg.id, result: { stopReason: "end_turn" } });
  }
}`;

const toolLine = (logs: string[], n = 0): { ms: number; body: unknown } => {
  const line = logs.filter((l) => l.startsWith("TOOL "))[n] ?? "";
  const m = /^TOOL (\d+) (.*)$/.exec(line);
  assert.ok(m, `no TOOL line ${n} in ${JSON.stringify(logs)}`);
  return { ms: Number(m[1]), body: JSON.parse(m[2]) };
};

test("with diagnostics on, the client says it answers get_diagnostics and answers it from the editor", async () => {
  const cli = fakeEngine("tool-on", TOOL_ENGINE);
  const { source, state } = diagSource();
  const { c, logs } = client(cli, undefined, { diagnostics: source });
  try {
    await c.start();
    await c.prompt("hi");
    await eventually("the engine's report", () => logs.some((l) => l.startsWith("TOOL ")));
    assert.deepEqual(JSON.parse((logs.find((l) => l.startsWith("INIT ")) ?? "INIT null").slice(5)), { userInput: true, clientToolGetDiagnostics: true });
    assert.deepEqual(toolLine(logs).body, TOOL_ANSWER);
    assert.deepEqual(state.toolCalls, [["src/a.cs", "../etc"]]); // the paths as the agent wrote them; checking them is forFiles' job
  } finally {
    c.dispose();
  }
});

test("with diagnostics off, the capability is not advertised, and a call anyway is refused with a reason", async () => {
  const cli = fakeEngine("tool-off", TOOL_ENGINE);
  const { source, state } = diagSource();
  state.enabled = false;
  const { c, logs } = client(cli, undefined, { diagnostics: source });
  try {
    await c.start();
    await c.prompt("hi");
    await eventually("the engine's report", () => logs.some((l) => l.startsWith("TOOL ")));
    assert.deepEqual(JSON.parse((logs.find((l) => l.startsWith("INIT ")) ?? "INIT null").slice(5)), { userInput: true });
    assert.match(String((toolLine(logs).body as { error: string }).error), /turned off.*kiroChat\.shareDiagnostics/);
    assert.deepEqual(state.toolCalls, []);
  } finally {
    c.dispose();
  }
});

test("without a diagnostics source the client does not advertise it and refuses the call", async () => {
  const cli = fakeEngine("tool-none", TOOL_ENGINE);
  const { c, logs } = client(cli);
  try {
    await c.start();
    await c.prompt("hi");
    await eventually("the engine's report", () => logs.some((l) => l.startsWith("TOOL ")));
    assert.deepEqual(JSON.parse((logs.find((l) => l.startsWith("INIT ")) ?? "INIT null").slice(5)), { userInput: true });
    assert.match(String((toolLine(logs).body as { error: string }).error), /turned off/);
  } finally {
    c.dispose();
  }
});

test("when reading the editor fails, the agent gets a plain error, not the exception text", async () => {
  const cli = fakeEngine("tool-fail", TOOL_ENGINE);
  const { source, state } = diagSource();
  state.toolFails = true;
  const { c, logs } = client(cli, undefined, { diagnostics: source });
  try {
    await c.start();
    await c.prompt("hi");
    await eventually("the engine's report", () => logs.some((l) => l.startsWith("TOOL ")));
    const err = String((toolLine(logs).body as { error: string }).error);
    assert.match(err, /could not read the editor's diagnostics/);
    assert.doesNotMatch(err, /vscode is gone/);
    assert.ok(logs.some((l) => l.includes("get_diagnostics failed: vscode is gone")));
  } finally {
    c.dispose();
  }
});

test("a get_diagnostics call right after an edit waits for the language server once, then answers at once", async () => {
  const cli = fakeEngine("tool-wait", TOOL_ENGINE);
  const { source } = diagSource();
  const wait = { minMs: 200, quietMs: 50, maxMs: 600, slowAfterMs: 5000 };
  const { c, logs } = client(cli, undefined, { diagnostics: source, diagnosticsWaitMs: wait });
  try {
    await c.start();
    await c.prompt("edit it"); // the engine edits src/a.cs, then asks
    await eventually("the first answer", () => logs.some((l) => l.startsWith("TOOL ")));
    assert.ok(toolLine(logs, 0).ms >= 180, `waited ${toolLine(logs, 0).ms} ms`);
    await c.prompt("again"); // nothing new was edited: no wait
    await eventually("the second answer", () => logs.filter((l) => l.startsWith("TOOL ")).length === 2);
    assert.ok(toolLine(logs, 1).ms < 150, `waited ${toolLine(logs, 1).ms} ms`);
  } finally {
    c.dispose();
  }
});

// Two get_diagnostics calls at once, as a model may make them, right after an edit.
const PARALLEL_ENGINE = `async (msg, send, ask) => {
  (${BASIC})(msg, send, ask);
  if (msg.method === "session/prompt") {
    if (JSON.stringify(msg.params.prompt).includes("edit")) {
      send({ method: "session/update", params: { sessionId: "s1", update: { sessionUpdate: "tool_call", toolCallId: "t1", title: "Edit", kind: "edit", locations: [{ path: "src/a.cs" }] } } });
    }
    const asked = Date.now();
    const one = (n) => ask({ id: "p" + n, method: "_kiro/tool/get_diagnostics", params: { sessionId: "s1", paths: ["src/a.cs"] } })
      .then((reply) => process.stderr.write("TOOL " + (Date.now() - asked) + " " + JSON.stringify(reply.result ?? { error: reply.error.message }) + "\\n"));
    await Promise.all([one(1), one(2)]);
    send({ id: msg.id, result: { stopReason: "end_turn" } });
  }
}`;

test("two get_diagnostics calls at once after an edit both wait for the one wait, not only the first", async () => {
  const cli = fakeEngine("tool-parallel", PARALLEL_ENGINE);
  const { source } = diagSource();
  const wait = { minMs: 300, quietMs: 50, maxMs: 600, slowAfterMs: 5000 };
  const { c, logs } = client(cli, undefined, { diagnostics: source, diagnosticsWaitMs: wait });
  try {
    await c.start();
    await c.prompt("edit it");
    await eventually("both answers", () => logs.filter((l) => l.startsWith("TOOL ")).length === 2);
    assert.ok(toolLine(logs, 0).ms >= 270, `first waited ${toolLine(logs, 0).ms} ms`);
    assert.ok(toolLine(logs, 1).ms >= 270, `second waited ${toolLine(logs, 1).ms} ms`);
    assert.deepEqual(toolLine(logs, 0).body, TOOL_ANSWER);
    assert.deepEqual(toolLine(logs, 1).body, TOOL_ANSWER);
  } finally {
    c.dispose();
  }
});

test("a get_diagnostics answer after a wait that ran out says the server was still analyzing", async () => {
  const cli = fakeEngine("tool-timeout", TOOL_ENGINE);
  const { source, state } = diagSource();
  const wait = { minMs: 50, quietMs: 50, maxMs: 300, slowAfterMs: 5000 };
  const { c, logs } = client(cli, undefined, { diagnostics: source, diagnosticsWaitMs: wait });
  const noise = setInterval(() => state.listeners.forEach((l) => l([join(cli, "src", "a.cs")])), 20);
  try {
    await c.start();
    await c.prompt("edit it");
    await eventually("the answer", () => logs.some((l) => l.startsWith("TOOL ")));
    const body = toolLine(logs).body as { message: string; diagnostics: unknown };
    assert.match(body.message, /still analyzing.*may be incomplete/);
    assert.deepEqual(body.diagnostics, TOOL_ANSWER.diagnostics);
  } finally {
    clearInterval(noise);
    c.dispose();
  }
});

// An engine that asks the client to rename a symbol, as its semantic_rename tool does, and logs what it gets back.
const RENAME_ENGINE = `async (msg, send, ask) => {
  (${BASIC})(msg, send, ask);
  if (msg.method === "initialize") process.stderr.write("INIT " + JSON.stringify(msg.params.clientCapabilities._meta.kiro) + "\\n");
  if (msg.method === "session/cancel") process.stderr.write("CANCEL\\n");
  if (msg.method === "session/prompt") {
    const params = JSON.stringify(msg.params.prompt).includes("outside")
      ? { path: "../elsewhere/x.cs", line: 2, character: 25, oldName: "Greet", newName: "SayHello" }
      : { path: "src/a.cs", line: 2, character: 25, oldName: "Greet", newName: "SayHello", _meta: { _isValid: true } };
    const asked = Date.now();
    const reply = await ask({ id: "r" + asked, method: "_kiro/tool/semantic_rename", params: { sessionId: "s1", ...params } });
    process.stderr.write("RENAME " + (Date.now() - asked) + " " + JSON.stringify(reply.result ?? { error: reply.error.message }) + "\\n");
    send({ id: msg.id, result: { stopReason: "end_turn" } });
  }
}`;

// The engine logs its answer on stderr and ends the turn on stdout: the two
// pipes are read separately, so the turn can end before the line arrives.
const renameLine = async (logs: string[]): Promise<{ ms: number; body: Record<string, unknown> }> => {
  await eventually("the engine's RENAME line", () => logs.some((l) => l.startsWith("RENAME "))).catch(() => undefined);
  const m = /^RENAME (\d+) (.*)$/.exec(logs.find((l) => l.startsWith("RENAME ")) ?? "");
  assert.ok(m, `no RENAME line in ${JSON.stringify(logs)}`);
  return { ms: Number(m[1]), body: JSON.parse(m[2]) };
};

function renameSource(folder: string): {
  source: RenameSource;
  state: { enabled: boolean; planError?: string; applyError?: string; planned: RenameRequest[]; applied: number; released: number; files: Array<{ file: string; edits: number }> };
} {
  const state = {
    enabled: true,
    planError: undefined as string | undefined,
    applyError: undefined as string | undefined,
    planned: [] as RenameRequest[],
    applied: 0,
    released: 0,
    files: [{ file: join(folder, "src", "a.cs"), edits: 1 }, { file: join(folder, "Program.cs"), edits: 2 }],
  };
  return {
    state,
    source: {
      enabled: () => state.enabled,
      plan: async (req): Promise<RenamePlan | { error: string }> => {
        state.planned.push(req);
        return state.planError ? { error: state.planError } : { files: state.files, token: "edit" };
      },
      apply: async (plan): Promise<{ files: ChangedFile[]; warning?: string } | { error: string }> => {
        state.applied++;
        return state.applyError ? { error: state.applyError } : { files: plan.files.map((f) => ({ ...f, copy: join(folder, ".copies", String(f.edits)) })) };
      },
      release: () => {
        state.released++;
      },
    },
  };
}

const initFlags = (logs: string[]): unknown => JSON.parse((logs.find((l) => l.startsWith("INIT ")) ?? "INIT null").slice(5));
const renameCards = (events: ChatEvent[]): Array<Extract<ChatEvent, { kind: "approvalRequest" }>> =>
  events.flatMap((e) => (e.kind === "approvalRequest" ? [e] : []));

test("rename: with the setting on the client offers the tool; in Supervised mode a card comes first and nothing changes before Allow", async () => {
  const cli = fakeEngine("rename-allow", RENAME_ENGINE);
  const { source, state } = renameSource(cli);
  const { c, events, logs } = client(cli, undefined, { rename: source });
  try {
    await c.start();
    assert.deepEqual(initFlags(logs), { userInput: true, clientToolSemanticRename: true });
    const turn = c.prompt("rename it");
    await eventually("the card", () => renameCards(events).length === 1);
    const card = renameCards(events)[0];
    assert.equal(card.requestId, "kiro-chat-rename-1");
    assert.equal(card.request.tool, "Semantic Rename");
    assert.match(card.request.question, /^Rename Greet to SayHello\n2 files, 3 edits:/);
    assert.equal(state.applied, 0, "nothing is changed while the card waits");
    assert.equal(c.respondToApproval("kiro-chat-rename-1", { optionId: "allow" }), "allow_once");
    await turn;
    assert.equal(state.applied, 1);
    const body = (await renameLine(logs)).body as { success: boolean; filesChanged: number; editsApplied: number; fileChanges: Array<{ file: string; local: string; original: string }> };
    assert.equal(body.success, true);
    assert.equal(body.filesChanged, 2);
    assert.equal(body.editsApplied, 3);
    assert.deepEqual(body.fileChanges.map((f) => f.file), [join("src", "a.cs"), "Program.cs"]);
    assert.match(body.fileChanges[0].local, /^file:\/\//);
    assert.match(body.fileChanges[0].original, /^file:\/\/.*\.copies/);
    assert.deepEqual(state.planned[0] && { relPath: state.planned[0].relPath, line: state.planned[0].line, character: state.planned[0].character }, { relPath: join("src", "a.cs"), line: 2, character: 25 });
    // the files it changed count as edited by the agent
    assert.deepEqual(c.editedFiles().sort(), [join(cli, "Program.cs"), join(cli, "src", "a.cs")].sort());
  } finally {
    c.dispose();
  }
});

test("rename: Deny with a reason tells the agent, changes nothing, and the card is gone", async () => {
  const cli = fakeEngine("rename-deny", RENAME_ENGINE);
  const { source, state } = renameSource(cli);
  const { c, events, logs } = client(cli, undefined, { rename: source });
  try {
    await c.start();
    const turn = c.prompt("rename it");
    await eventually("the card", () => renameCards(events).length === 1);
    c.respondToApproval("kiro-chat-rename-1", { optionId: "deny", reason: "wrong symbol" });
    await turn;
    assert.equal(state.applied, 0);
    const body = (await renameLine(logs)).body as { success: boolean; message: string };
    assert.equal(body.success, false);
    assert.match(body.message, /denied the rename \(reason: wrong symbol\)\. Nothing was changed/);
    assert.deepEqual(c.editedFiles(), []);
  } finally {
    c.dispose();
  }
});

test("rename: in Autopilot there is no card and the rename goes ahead", async () => {
  const cli = fakeEngine("rename-auto", RENAME_ENGINE);
  const { source, state } = renameSource(cli);
  const { c, events, logs } = client(cli, undefined, { rename: source, trustAllTools: true });
  try {
    await c.start();
    await c.prompt("rename it");
    assert.equal(renameCards(events).length, 0);
    assert.equal(state.applied, 1);
    assert.equal(((await renameLine(logs)).body as { success: boolean }).success, true);
  } finally {
    c.dispose();
  }
});

test("rename: Autopilot turned on with setAutoApprove before the call skips the card", async () => {
  const cli = fakeEngine("rename-toggle", RENAME_ENGINE);
  const { source, state } = renameSource(cli);
  const { c, events } = client(cli, undefined, { rename: source });
  try {
    await c.start();
    c.setAutoApprove(true);
    await c.prompt("rename it");
    assert.equal(renameCards(events).length, 0);
    assert.equal(state.applied, 1);
  } finally {
    c.dispose();
  }
});

test("rename: Esc while the card waits denies it, cancels the turn, answers the tool with an error and changes nothing", async () => {
  const cli = fakeEngine("rename-cancel", RENAME_ENGINE);
  const { source, state } = renameSource(cli);
  const { c, events, logs } = client(cli, undefined, { rename: source });
  try {
    await c.start();
    const turn = c.prompt("rename it");
    await eventually("the card", () => renameCards(events).length === 1);
    c.cancel();
    await turn;
    await eventually("the engine to get the cancel", () => logs.includes("CANCEL"));
    await eventually("the tool's answer", () => logs.some((l) => l.startsWith("RENAME ")));
    assert.deepEqual((await renameLine(logs)).body, { error: "Cancelled." });
    assert.equal(state.applied, 0);
    // answering the card now does nothing (it was dropped)
    assert.doesNotThrow(() => c.respondToApproval("kiro-chat-rename-1", { optionId: "allow" }));
    assert.equal(state.applied, 0);
  } finally {
    c.dispose();
  }
});

test("rename: with the setting off the tool is not offered, and a call anyway is refused with a reason", async () => {
  const cli = fakeEngine("rename-off", RENAME_ENGINE);
  const { source, state } = renameSource(cli);
  state.enabled = false;
  const { c, logs } = client(cli, undefined, { rename: source });
  try {
    await c.start();
    await c.prompt("rename it");
    await eventually("the answer", () => logs.some((l) => l.startsWith("RENAME ")));
    assert.deepEqual(initFlags(logs), { userInput: true });
    assert.match(String(((await renameLine(logs)).body as { error: string }).error), /turned off.*kiroChat\.semanticRename/);
    assert.deepEqual(state.planned, []);
  } finally {
    c.dispose();
  }
});

test("rename: a request the checks refuse never reaches the editor and says why", async () => {
  const cli = fakeEngine("rename-bad", RENAME_ENGINE);
  const { source, state } = renameSource(cli);
  const { c, logs } = client(cli, undefined, { rename: source });
  try {
    await c.start();
    await c.prompt("rename outside");
    const body = (await renameLine(logs)).body as { success: boolean; message: string };
    assert.equal(body.success, false);
    assert.match(body.message, /not inside the workspace folder/);
    assert.deepEqual(state.planned, []);
  } finally {
    c.dispose();
  }
});

test("rename: when the language server cannot rename, or the plan is too big, the agent is told and there is no card", async () => {
  type State = ReturnType<typeof renameSource>["state"];
  const cases: Array<[string, (st: State, folder: string) => void, RegExp]> = [
    ["rename-noplan", (st) => (st.planError = "No language server can rename this symbol."), /No language server can rename/],
    ["rename-big", (st, folder) => (st.files = Array.from({ length: 51 }, (_, i) => ({ file: join(folder, `f${i}.cs`), edits: 1 }))), /more than the limit/],
  ];
  for (const [name, setup, expected] of cases) {
    const cli = fakeEngine(name, RENAME_ENGINE);
    const { source, state } = renameSource(cli);
    setup(state, cli);
    const { c, events, logs } = client(cli, undefined, { rename: source });
    try {
      await c.start();
      await c.prompt("rename it");
      assert.equal(renameCards(events).length, 0);
      assert.equal(state.applied, 0);
      assert.match(String(((await renameLine(logs)).body as { message: string }).message), expected);
    } finally {
      c.dispose();
    }
  }
});

test("rename: a failure while applying is reported as a refusal with the reason, and an exception becomes a plain error", async () => {
  const cli = fakeEngine("rename-applyfail", RENAME_ENGINE);
  const { source, state } = renameSource(cli);
  state.applyError = "Greeter.cs changed while waiting. Ask for the rename again.";
  const { c, logs } = client(cli, undefined, { rename: source, trustAllTools: true });
  try {
    await c.start();
    await c.prompt("rename it");
    const body = (await renameLine(logs)).body as { success: boolean; message: string };
    assert.equal(body.success, false);
    assert.match(body.message, /changed while waiting/);
    assert.deepEqual(c.editedFiles(), [], "a rename that did not happen marks nothing as edited");
  } finally {
    c.dispose();
  }
  const cli2 = fakeEngine("rename-throws", RENAME_ENGINE);
  const second = renameSource(cli2);
  second.source.plan = async () => {
    throw new Error("vscode is gone");
  };
  const { c: c2, logs: logs2 } = client(cli2, undefined, { rename: second.source, trustAllTools: true });
  try {
    await c2.start();
    await c2.prompt("rename it");
    const err = String(((await renameLine(logs2)).body as { error: string }).error);
    assert.match(err, /could not rename through the editor/);
    assert.doesNotMatch(err, /vscode is gone/);
    assert.ok(logs2.some((l) => l.includes("semantic_rename failed: vscode is gone")));
  } finally {
    c2.dispose();
  }
});

test("rename: closing the client releases the copies, and a card still waiting is dropped", async () => {
  const cli = fakeEngine("rename-release", RENAME_ENGINE);
  const { source, state } = renameSource(cli);
  const { c, events } = client(cli, undefined, { rename: source });
  await c.start();
  void c.prompt("rename it").catch(() => undefined);
  await eventually("the card", () => renameCards(events).length === 1);
  c.dispose();
  assert.equal(state.released, 1);
  assert.equal(state.applied, 0);
});

test("cancelling while get_diagnostics waits still cancels the turn and answers the tool", async () => {
  const cli = fakeEngine("tool-cancel", TOOL_ENGINE);
  const { source } = diagSource();
  const wait = { minMs: 5000, quietMs: 50, maxMs: 5000, slowAfterMs: 5000 };
  const { c, logs } = client(cli, undefined, { diagnostics: source, diagnosticsWaitMs: wait });
  try {
    await c.start();
    const turn = c.prompt("edit it");
    await new Promise((r) => setTimeout(r, 300)); // the engine has edited and asked; the client is waiting
    c.cancel();
    await turn;
    await eventually("the engine to get the cancel", () => logs.includes("CANCEL"));
    await eventually("the tool's answer", () => logs.some((l) => l.startsWith("TOOL ")));
    assert.deepEqual(toolLine(logs).body, { error: "Cancelled." });
  } finally {
    c.dispose();
  }
});

test("the agent is told once per chat to check its changes and build, with the tool named when it is offered", async () => {
  const cli = fakeEngine("hint", DIAG_ENGINE);
  const { source, state } = diagSource();
  state.hint = true;
  state.text = "ERR1";
  const { c, events } = client(cli, undefined, { diagnostics: source });
  try {
    await c.start();
    await c.prompt("one");
    const first = sentResources(events);
    assert.deepEqual(first.map((r) => r.resource.uri), ["vscode-diagnostics-note", "vscode-diagnostics"]);
    assert.match(first[0].resource.text, /get_diagnostics tool.*run the project's build/);
    assert.ok(noticesOf(events).includes("Told the agent to check its changes with get_diagnostics and then build."));
    state.text = "ERR2";
    await c.prompt("two");
    assert.deepEqual(sentResources(events).map((r) => r.resource.uri), ["vscode-diagnostics"], "the note is sent once");
  } finally {
    c.dispose();
  }
});

test("the note goes out on the first prompt even when there are no errors, and not when its setting is off", async () => {
  const on = diagSource();
  on.state.hint = true;
  const off = diagSource();
  const results: string[][] = [];
  for (const [name, d] of [["hint-on", on], ["hint-off", off]] as const) {
    const cli = fakeEngine(name, DIAG_ENGINE);
    const { c, events } = client(cli, undefined, { diagnostics: d.source });
    try {
      await c.start();
      await c.prompt("one");
      results.push(sentResources(events).map((r) => r.resource.uri));
    } finally {
      c.dispose();
    }
  }
  assert.deepEqual(results, [["vscode-diagnostics-note"], []]);
});

test("diagnostics turned on after the chat started: the note leaves out the tool and says to reload", async () => {
  const cli = fakeEngine("hint-late", DIAG_ENGINE);
  const { source, state } = diagSource();
  state.hint = true;
  state.enabled = false;
  const { c, events } = client(cli, undefined, { diagnostics: source });
  try {
    await c.start(); // the engine was not told about the tool
    state.enabled = true;
    await c.prompt("one");
    const note = sentResources(events)[0].resource.text;
    assert.doesNotMatch(note, /get_diagnostics/);
    assert.match(note, /run the project's build/);
    assert.ok(noticesOf(events).some((n) => /reload the window/.test(n)));
  } finally {
    c.dispose();
  }
});

test("a prompt cancelled while waiting for the language server does not use up the note", async () => {
  const cli = fakeEngine("hint-cancel", DIAG_ENGINE);
  const { source, state } = diagSource();
  const { c, events } = client(cli, undefined, {
    diagnostics: source,
    diagnosticsWaitMs: { minMs: 5000, quietMs: 50, maxMs: 5000, slowAfterMs: 5000 },
  });
  try {
    await c.start();
    await c.prompt("edit it"); // the agent edits a file: the next prompt waits
    state.hint = true;
    const second = c.prompt("next");
    await new Promise((r) => setTimeout(r, 50));
    c.cancel();
    await second;
    await c.prompt("third");
    assert.deepEqual(sentResources(events).map((r) => r.resource.uri), ["vscode-diagnostics-note"]);
  } finally {
    c.dispose();
  }
});

test("changes to files outside the chat's folder or in build output do not keep the wait going; changes inside do", async () => {
  const cli = fakeEngine("diag-onchange", DIAG_ENGINE);
  const wait = { minMs: 100, quietMs: 100, maxMs: 700, slowAfterMs: 5000 };
  const results: Array<{ ms: number }> = [];
  for (const [name, files] of [
    ["outside", ["/elsewhere/other.cs"]],
    ["build-output", [join(cli, "obj", "x.cs")]],
    ["inside", [join(cli, "src", "b.cs")]],
  ] as const) {
    const { source, state } = diagSource();
    const folder = name === "outside" ? cli : cli;
    const { c } = client(folder, undefined, { diagnostics: source, diagnosticsWaitMs: wait });
    try {
      await c.start();
      await c.prompt("edit it"); // the agent edits src/a.cs: the next prompt waits
      const noise = setInterval(() => state.listeners.forEach((l) => l([...files])), 20);
      const t = Date.now();
      await c.prompt("next");
      clearInterval(noise);
      results.push({ ms: Date.now() - t });
    } finally {
      c.dispose();
    }
  }
  assert.ok(results[0].ms < 450, `outside: ${results[0].ms} ms`);
  assert.ok(results[1].ms < 450, `build output: ${results[1].ms} ms`);
  assert.ok(results[2].ms >= 650, `inside: ${results[2].ms} ms (the changes kept it waiting until the maximum)`);
});

test("a wait that ran out says the list may be incomplete, and 'none now' is not claimed", async () => {
  const cli = fakeEngine("diag-timeout", DIAG_ENGINE);
  const { source, state } = diagSource();
  state.text = "ERR1";
  const wait = { minMs: 50, quietMs: 50, maxMs: 300, slowAfterMs: 5000 };
  const { c, events } = client(cli, undefined, { diagnostics: source, diagnosticsWaitMs: wait });
  const noisy = (): NodeJS.Timeout => setInterval(() => state.listeners.forEach((l) => l([join(cli, "src", "a.cs")])), 20);
  try {
    await c.start();
    await c.prompt("one"); // no edit yet, so no wait
    assert.equal(sentResources(events)[0].resource.text, "ERR1");
    state.text = "ERR2";
    await c.prompt("edit it"); // reported at once; the agent then edits a file
    assert.equal(sentResources(events)[0].resource.text, "ERR2");
    // The server never goes quiet after that edit: the wait times out and the list says it may be incomplete.
    state.text = "ERR3";
    let noise = noisy();
    await c.prompt("next");
    clearInterval(noise);
    assert.match(sentResources(events)[0].resource.text, /^ERR3\n.*still analyzing.*may be incomplete/s);
    assert.ok(noticesOf(events).some((n) => /^Sent diagnostics.*still analyzing/.test(n)));
    // Errors gone, but the server is still busy: do not claim they are fixed.
    await c.prompt("edit again"); // same errors: nothing new to send; the agent edits again
    assert.deepEqual(sentResources(events), []);
    state.text = undefined;
    noise = noisy();
    await c.prompt("after");
    clearInterval(noise);
    const later = sentResources(events)[0].resource.text;
    assert.match(later, /none yet.*still analyzing/s);
    assert.doesNotMatch(later, /none now/);
    // Once the server is quiet, "none now" does go out.
    await c.prompt("quiet now");
    assert.match(sentResources(events)[0].resource.text, /none now/);
  } finally {
    c.dispose();
  }
});

test("a prompt cancelled during the wait: the resent prompt waits again", async () => {
  const cli = fakeEngine("diag-resend", DIAG_ENGINE);
  const { source, state } = diagSource();
  state.text = "ERR1";
  const { c } = client(cli, undefined, {
    diagnostics: source,
    diagnosticsWaitMs: { minMs: 300, quietMs: 50, maxMs: 300, slowAfterMs: 5000 },
  });
  try {
    await c.start();
    await c.prompt("edit it");
    const second = c.prompt("next");
    await new Promise((r) => setTimeout(r, 50));
    c.cancel();
    await second; // cancelled before it was sent
    const t = Date.now();
    await c.prompt("next again");
    assert.ok(Date.now() - t >= 250, `the resent prompt waited ${Date.now() - t} ms`);
  } finally {
    c.dispose();
  }
});

test("cancelling during the wait stops the prompt before it is sent and ends the turn as cancelled", async () => {
  const cli = fakeEngine("diag-cancel", DIAG_ENGINE);
  const { source, state } = diagSource();
  state.text = "ERR1";
  const { c, events, logs } = client(cli, undefined, {
    diagnostics: source,
    diagnosticsWaitMs: { minMs: 5000, quietMs: 50, maxMs: 5000, slowAfterMs: 5000 },
  });
  try {
    await c.start();
    await c.prompt("edit it");
    const prompts = (): number => logs.filter((l) => l === "PROMPT").length;
    await eventually("the first prompt to be logged", () => prompts() === 1);
    const second = c.prompt("next");
    await new Promise((r) => setTimeout(r, 50));
    c.cancel();
    await second;
    assert.deepEqual(events.filter((e) => e.kind === "runFinished").at(-1), { kind: "runFinished", status: "cancelled", stopReason: "cancelled" });
    await new Promise((r) => setTimeout(r, 100));
    assert.equal(prompts(), 1, "the cancelled prompt never reached the engine");
    assert.equal(c.turnRunning, false);
  } finally {
    c.dispose();
  }
});

test("a message sent while the prompt waits for the language server is refused with a clear reason", async () => {
  const cli = fakeEngine("diag-steer", DIAG_ENGINE);
  const { source } = diagSource();
  const { c } = client(cli, undefined, {
    diagnostics: source,
    diagnosticsWaitMs: { minMs: 300, quietMs: 50, maxMs: 300, slowAfterMs: 5000 },
  });
  try {
    await c.start();
    await c.prompt("edit it");
    const second = c.prompt("next");
    await new Promise((r) => setTimeout(r, 50));
    await assert.rejects(c.steer("hello"), /about to start/);
    await second;
  } finally {
    c.dispose();
  }
});

// A turn that stays open until a steer says what to do next:
//   "finish" -> the agent reads it and the turn ends
//   "lose"   -> the engine clears it without the agent reading it
//   "leave"  -> the turn ends with it still unread
//   anything else is queued only
const STEER_ENGINE = `async (msg, send, ask) => {
  (${BASIC})(msg, send, ask);
  const g = globalThis;
  const info = (kind, extra) => send({ method: "session/update", params: { sessionId: "s1", update: { sessionUpdate: "session_info_update", _meta: { kiro: { kind, ...extra } } } } });
  if (msg.method === "session/prompt") g.promptId = msg.id;
  if (msg.method === "_session/steer") {
    const id = "steer-" + msg.params.messageId;
    send({ id: msg.id, result: { queued: true, messageId: id } });
    info("steering_queued", { messageId: id, content: msg.params.message });
    const m = msg.params.message;
    if (m.includes("finish")) {
      info("steering_injected", { messageId: id, content: m });
      info("steering_cleared", { messageIds: [id] });
      send({ id: g.promptId, result: { stopReason: "end_turn" } });
    } else if (m.includes("lose")) {
      info("steering_cleared", { messageIds: [id] });
    } else if (m.includes("leave")) {
      send({ id: g.promptId, result: { stopReason: "end_turn" } });
    }
  }
  if (msg.method === "_session/steer/clear") {
    info("steering_cleared", { messageIds: ["steer-m1"] }); // before the reply, as the real engine does
    send({ id: msg.id, result: { cleared: true } });
  }
}`;

const steers = (events: ChatEvent[]): string[] =>
  events.flatMap((e) => (e.kind === "steer" ? [`${e.state}:${e.messageIds.join(",")}`] : []));

test("a message sent mid-turn is queued, then read by the agent", async () => {
  const { c, events } = client(fakeEngine("steer", STEER_ENGINE));
  try {
    await c.start();
    await assert.rejects(c.steer("too early"), /No reply is running/);
    const turn = c.prompt("work");
    await eventually("the turn to start", () => c.turnRunning);
    await c.steer("hello");
    await eventually("the queued event", () => c.hasQueuedSteers);
    await c.steer("please finish");
    await turn;
    assert.deepEqual(steers(events), ["queued:steer-m1", "queued:steer-m2", "injected:steer-m2", "dropped:steer-m1"]);
    assert.equal(c.hasQueuedSteers, false);
    assert.equal(c.turnRunning, false);
  } finally {
    c.dispose();
  }
});

test("a message the engine clears unread is reported as dropped; one left at turn end too", async () => {
  const { c, events } = client(fakeEngine("steer-lost", STEER_ENGINE));
  try {
    await c.start();
    const turn = c.prompt("work");
    await eventually("the turn to start", () => c.turnRunning);
    await c.steer("lose this");
    await eventually("the drop", () => steers(events).includes("dropped:steer-m1"));
    await c.steer("leave this");
    await turn;
    assert.deepEqual(steers(events), ["queued:steer-m1", "dropped:steer-m1", "queued:steer-m2", "dropped:steer-m2"]);
  } finally {
    c.dispose();
  }
});

test("taking back queued messages reports them as removed", async () => {
  const { c, events } = client(fakeEngine("steer-clear", STEER_ENGINE));
  try {
    await c.start();
    const turn = c.prompt("work");
    await eventually("the turn to start", () => c.turnRunning);
    await c.steer("one");
    await eventually("queued", () => c.hasQueuedSteers);
    await c.clearSteers();
    await eventually("removed", () => steers(events).includes("removed:steer-m1"));
    assert.equal(c.hasQueuedSteers, false);
    await c.steer("finish now");
    await turn;
  } finally {
    c.dispose();
  }
});

test("@file: works in a steering message", async () => {
  const cli = fakeEngine(
    "steer-file",
    `async (msg, send, ask) => {
      (${BASIC})(msg, send, ask);
      if (msg.method === "_session/steer") {
        send({ id: msg.id, result: { queued: true } });
        (${SAY})(send, msg.params.message);
        send({ id: globalThis.promptId, result: { stopReason: "end_turn" } });
      }
      if (msg.method === "session/prompt") globalThis.promptId = msg.id;
    }`
  );
  writeFileSync(join(cli, "steer.txt"), "from the file");
  const { c, events } = client(cli);
  try {
    await c.start();
    const turn = c.prompt("work");
    await eventually("the turn to start", () => c.turnRunning);
    await c.steer("see @file:steer.txt");
    await turn;
    assert.deepEqual(chunks(events), ['see <attached_file path="steer.txt"> from the file </attached_file>']);
    assert.ok(events.some((e) => e.kind === "notice" && e.text === "Attached: steer.txt."));
  } finally {
    c.dispose();
  }
});

test("the engine's rate-limit notification shows as an error notice and does not end the turn", async () => {
  const cli = fakeEngine(
    "ratelimit",
    `async (msg, send, ask) => {
      (${BASIC})(msg, send, ask);
      if (msg.method === "session/prompt") {
        send({ method: "_kiro/error/rate_limit", params: { sessionId: "s1", message: "The model is busy, retrying." } });
        send({ method: "_kiro/error/rate_limit", params: { sessionId: "s1" } });
        send({ id: msg.id, result: { stopReason: "end_turn" } });
      }
    }`
  );
  const { c, events } = client(cli);
  try {
    await c.start();
    await c.prompt("hi");
    const notices = events.flatMap((e) => (e.kind === "notice" ? [[e.text, e.isError]] : []));
    assert.deepEqual(notices, [
      ["The model is busy, retrying.", true],
      ["Rate limit exceeded. Please wait a moment before trying again.", true],
    ]);
    assert.ok(events.some((e) => e.kind === "runFinished" && e.status === "success"));
    assert.equal(events.some((e) => e.kind === "error"), false);
  } finally {
    c.dispose();
  }
});

test("cancelling a reply that waits on an approval ends it and forgets the approval", async () => {
  const cli = fakeEngine(
    "cancel-approval",
    `(msg, send, ask) => {
      (${BASIC})(msg, send, ask);
      const g = globalThis;
      if (msg.method === "session/prompt") {
        g.promptId = msg.id;
        send({ id: "p-1", method: "session/request_permission", params: { sessionId: "s1", toolCall: { toolCallId: "t1", title: "Run find ." }, options: [{ optionId: "allow", name: "Allow", kind: "allow_once" }, { optionId: "deny", name: "Deny", kind: "reject_once" }] } });
      }
      if (msg.method === "session/cancel") send({ id: g.promptId, result: { stopReason: "cancelled" } });
    }`
  );
  const { c, events } = client(cli);
  const pending = c as unknown as { pendingPermissions: Map<unknown, unknown> };
  try {
    await c.start();
    const turn = c.prompt("work");
    await eventually("the approval", () => pending.pendingPermissions.size === 1);
    c.cancel();
    await turn;
    assert.ok(events.some((e) => e.kind === "runFinished" && e.status === "cancelled"));
    assert.equal(pending.pendingPermissions.size, 0);
    assert.equal(c.turnRunning, false);
  } finally {
    c.dispose();
  }
});

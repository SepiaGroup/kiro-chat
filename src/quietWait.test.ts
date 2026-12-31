import { test } from "node:test";
import assert from "node:assert/strict";
import { waitForQuiet } from "./quietWait";

const opts = { minMs: 60, quietMs: 60, maxMs: 400, slowAfterMs: 1000, onSlow: () => undefined };
const idle = (): { dispose(): void } => ({ dispose: () => undefined });

test("with no changes it waits the minimum, then ends", async () => {
  const t = Date.now();
  assert.equal(await waitForQuiet(idle, opts), "quiet");
  const ms = Date.now() - t;
  assert.ok(ms >= 55 && ms < 300, `waited ${ms} ms`);
});

test("changes keep it waiting until they stop, but never past the maximum", async () => {
  let fire: () => void = () => undefined;
  let disposed = false;
  const sub = (cb: () => void): { dispose(): void } => {
    fire = cb;
    return { dispose: () => (disposed = true) };
  };
  const busy = setInterval(() => fire(), 20);
  const t = Date.now();
  assert.equal(await waitForQuiet(sub, opts), "timeout", "changes never stopped, so the wait gave up");
  clearInterval(busy);
  const ms = Date.now() - t;
  assert.ok(ms >= 380 && ms < 700, `waited ${ms} ms`);
  assert.equal(disposed, true);
});

test("changes that stop before the maximum end as quiet, not as a timeout", async () => {
  let fire: () => void = () => undefined;
  const sub = (cb: () => void): { dispose(): void } => {
    fire = cb;
    return { dispose: () => undefined };
  };
  const busy = setInterval(() => fire(), 20);
  setTimeout(() => clearInterval(busy), 120);
  const t = Date.now();
  assert.equal(await waitForQuiet(sub, opts), "quiet");
  assert.ok(Date.now() - t < 350);
});

test("a wait that passes the slow point says so once", async () => {
  let slow = 0;
  await waitForQuiet(idle, { ...opts, minMs: 120, slowAfterMs: 50, onSlow: () => slow++ });
  assert.equal(slow, 1);
});

test("a fast wait never says it is slow", async () => {
  let slow = 0;
  await waitForQuiet(idle, { ...opts, onSlow: () => slow++ });
  assert.equal(slow, 0);
});

test("aborting ends the wait at once with false and drops the subscription", async () => {
  let disposed = false;
  const ctl = new AbortController();
  const p = waitForQuiet(() => ({ dispose: () => (disposed = true) }), { ...opts, minMs: 5000, maxMs: 5000, signal: ctl.signal });
  setTimeout(() => ctl.abort(), 30);
  assert.equal(await p, "aborted");
  assert.equal(disposed, true);
});

test("an already aborted signal returns false without waiting", async () => {
  const ctl = new AbortController();
  ctl.abort();
  const t = Date.now();
  assert.equal(await waitForQuiet(idle, { ...opts, signal: ctl.signal }), "aborted");
  assert.ok(Date.now() - t < 50);
});

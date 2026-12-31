// Keeps the remote page (a phone's browser) from growing without end: it
// counts what each prompt and its reply brought in, and once the page holds
// more than the budget, the oldest prompts and replies are taken off the page.
// The chat on the Mac keeps everything. Pure (no DOM globals): the page passes
// its elements in, so the tests can use plain objects.

import { SNAPSHOT_CHARS } from "../remote/remoteSnapshot";

/** What the page keeps once it trims: the same as a new page gets. */
export const PAGE_CHARS = SNAPSHOT_CHARS;
/** While the user has scrolled up to read, trimming waits up to this much. */
export const PAGE_HARD_CHARS = 2 * SNAPSHOT_CHARS;

/**
 * Sizes in JSON characters, one entry per prompt. What came before the first
 * prompt (it may draw nothing: `ready`, settings) is an entry of its own,
 * marked, so the page removes the same group as the budget drops.
 */
export class PageBudget {
  private turns: Array<{ size: number; beforePrompts: boolean }> = [];
  private sum = 0;

  constructor(
    private readonly limit = PAGE_CHARS,
    private readonly hardLimit = PAGE_HARD_CHARS
  ) {}

  get total(): number {
    return this.sum;
  }

  /** A message the page showed; `turnStart` when it is a prompt. */
  add(size: number, turnStart: boolean): void {
    if (turnStart || this.turns.length === 0) {
      this.turns.push({ size: 0, beforePrompts: !turnStart });
    }
    this.turns[this.turns.length - 1].size += size;
    this.sum += size;
  }

  /** Over budget with an older group to take off. The current prompt always stays. Scrolled up, only over the hard limit. */
  shouldTrim(atBottom: boolean): boolean {
    return this.turns.length > 1 && this.sum > (atBottom ? this.limit : this.hardLimit);
  }

  /** Drop the oldest group; true when it was what came before the first prompt. */
  dropOldest(): boolean {
    const t = this.turns.shift();
    this.sum -= t?.size ?? 0;
    return t?.beforePrompts ?? false;
  }

  /** The page was cleared (a new snapshot follows). */
  reset(): void {
    this.turns = [];
    this.sum = 0;
  }
}

export interface ElementLike {
  classList: { contains(name: string): boolean };
  remove(): void;
}

/** Never taken off: cards still waiting for an answer, the spinner, and the note itself. */
const KEEP = ["approval", "cmd-confirm", "working", "login-card", "earlier-note"];

function isPrompt(el: ElementLike): boolean {
  return el.classList.contains("msg") && el.classList.contains("user");
}

/**
 * Take one group off the page. `beforePrompts`: what is shown before the
 * first prompt bubble (maybe nothing). Otherwise the first prompt and its
 * reply: everything up to the next prompt bubble.
 */
export function removeOldestTurn(children: ArrayLike<ElementLike>, beforePrompts = false): void {
  let inTurn = false;
  for (const el of Array.from(children)) {
    if (isPrompt(el)) {
      if (beforePrompts || inTurn) {
        return;
      }
      inTurn = true;
    }
    if (!KEEP.some((c) => el.classList.contains(c))) {
      el.remove();
    }
  }
}

/** Trim until under budget. True when anything was taken off (the page then shows its note). */
export function trimTurns(budget: PageBudget, children: ArrayLike<ElementLike>, atBottom: boolean): boolean {
  let trimmed = false;
  while (budget.shouldTrim(atBottom)) {
    removeOldestTurn(children, budget.dropOldest());
    trimmed = true;
  }
  return trimmed;
}

/**
 * A tool card's updates replace its output: count only what an update adds,
 * or a long build's many updates would push every earlier prompt off the page.
 */
export class UpdateSizes {
  private sizes = new Map<string, number>();

  /** What `msg` (of JSON length `size`) adds to the page. */
  growth(msg: unknown, size: number): number {
    const m = msg as { type?: unknown; event?: { kind?: unknown; toolCallId?: unknown } } | undefined;
    const id = m?.type === "event" && m.event?.kind === "toolUpdate" ? m.event.toolCallId : undefined;
    if (typeof id !== "string") {
      return size;
    }
    const before = this.sizes.get(id) ?? 0;
    this.sizes.set(id, Math.max(before, size));
    return Math.max(0, size - before);
  }

  clear(): void {
    this.sizes.clear();
  }
}

/**
 * "At the end" after a scroll event. A scroll event can arrive after more
 * content was added (our own scroll to the end, then a message, then the
 * event), so "not at the end" alone does not mean the user scrolled away:
 * only a move up does. A move down that doesn't reach the end keeps what
 * was known.
 */
export function atEndAfterScroll(was: boolean, atEnd: boolean, top: number, lastTop: number): boolean {
  if (atEnd) {
    return true;
  }
  return top < lastTop - 1 ? false : was;
}

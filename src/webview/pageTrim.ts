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

/** Sizes in JSON characters, one entry per prompt (the first may be what came before any prompt). */
export class PageBudget {
  private turns: number[] = [];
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
      this.turns.push(0);
    }
    this.turns[this.turns.length - 1] += size;
    this.sum += size;
  }

  /** Over budget with an older prompt to take off. The current prompt always stays. Scrolled up, only over the hard limit. */
  shouldTrim(atBottom: boolean): boolean {
    return this.turns.length > 1 && this.sum > (atBottom ? this.limit : this.hardLimit);
  }

  dropOldest(): void {
    this.sum -= this.turns.shift() ?? 0;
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
 * Take the oldest prompt and its reply off the page: everything from the
 * start up to the next prompt bubble (what came before the first prompt
 * counts as a turn of its own, like in PageBudget).
 */
export function removeOldestTurn(children: ArrayLike<ElementLike>): void {
  let removed = false;
  for (const el of Array.from(children)) {
    if (removed && isPrompt(el)) {
      return;
    }
    if (KEEP.some((c) => el.classList.contains(c))) {
      continue;
    }
    el.remove();
    removed = true;
  }
}

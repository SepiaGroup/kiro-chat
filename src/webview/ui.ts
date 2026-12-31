// Shared pieces of the webview UI: the VS Code API handle, the busy/starting
// state, the main elements and small DOM helpers. Browser context.

interface VsCodeApi {
  postMessage(msg: unknown): void;
  getState(): unknown;
  setState(state: unknown): void;
}
declare function acquireVsCodeApi(): VsCodeApi;

/** The extension host. `acquireVsCodeApi` may be called only once. */
export const vscode = acquireVsCodeApi();

/** Chat state read by several parts of the UI; main.ts changes it. */
export const state = {
  /** A reply is running. */
  busy: false,
  /** The engine is starting: the UI is disabled. */
  starting: true,
  enterToSend: true,
};

export function byId(id: string): HTMLElement {
  const el = document.getElementById(id);
  if (!el) {
    throw new Error("missing element #" + id);
  }
  return el;
}

export function div(className: string): HTMLElement {
  const el = document.createElement("div");
  el.className = className;
  return el;
}

export const messagesEl = byId("messages");
export const inputEl = byId("input") as HTMLTextAreaElement;

// Reading scrollHeight makes the browser lay out the whole chat. Doing that
// for every message is quadratic: replaying 2,800 messages took 8.5 s in
// WebKit. So "at the end" is worked out in scroll events only, and
// scrolling to the end happens once per frame.

function measureAtBottom(el: HTMLElement): boolean {
  return el.scrollHeight - el.scrollTop - el.clientHeight < 40;
}

/** Whether each box (the chat, a command's output) was at its end when last scrolled. */
const pinned = new WeakMap<HTMLElement, boolean>();
const toEnd = new Set<HTMLElement>();
let frame = false;

/** Start tracking a box that should follow its end; it starts at the end. */
export function trackScroll(el: HTMLElement): void {
  if (pinned.has(el)) {
    return;
  }
  pinned.set(el, true);
  // Scrolls that come from scrollToEnd measure at the end, so they keep it pinned.
  el.addEventListener("scroll", () => pinned.set(el, measureAtBottom(el)), { passive: true });
}

/** Scroll a box to its end on the next frame (many calls in a frame cost one layout). */
export function scrollToEnd(el: HTMLElement): void {
  trackScroll(el);
  pinned.set(el, true);
  toEnd.add(el);
  if (!frame) {
    frame = true;
    requestAnimationFrame(() => {
      frame = false;
      for (const e of toEnd) {
        if (e.isConnected) {
          e.scrollTop = e.scrollHeight;
        }
      }
      toEnd.clear();
    });
  }
}

export function scrollToBottom(): void {
  scrollToEnd(messagesEl);
}

/** Scrolled to the end (or nearly): new content should keep it there. False when the user scrolled up to read. No layout. */
export function isAtBottom(el: HTMLElement = messagesEl): boolean {
  trackScroll(el);
  return pinned.get(el) ?? true;
}

trackScroll(messagesEl);

/** A system line in the chat (notices and errors). */
export function addSystem(text: string, cls = ""): void {
  const el = div("msg system " + cls);
  el.textContent = text;
  messagesEl.appendChild(el);
  scrollToBottom();
}

/** Size the input to its content: one row when empty, up to 200px. */
export function autoGrow(): void {
  inputEl.style.height = "auto";
  // border-box: scrollHeight covers content + padding; add the borders.
  const border = inputEl.offsetHeight - inputEl.clientHeight;
  inputEl.style.height = Math.min(inputEl.scrollHeight + border, 200) + "px";
}

export function insertAtCursor(el: HTMLTextAreaElement, text: string): void {
  const start = el.selectionStart ?? el.value.length;
  const end = el.selectionEnd ?? el.value.length;
  el.value = el.value.slice(0, start) + text + el.value.slice(end);
  const pos = start + text.length;
  el.setSelectionRange(pos, pos);
  el.focus();
}

// Toolbar panels (Resume, Settings): only one is open at a time.
const panelHiders: Array<() => void> = [];

/** Register a panel's hide function, so others can close it. */
export function registerPanel(hide: () => void): void {
  panelHiders.push(hide);
}

export function hidePanels(): void {
  for (const hide of panelHiders) {
    hide();
  }
}

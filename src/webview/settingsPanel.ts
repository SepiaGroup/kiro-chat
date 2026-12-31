// The ⚙ Settings panel and the toolbar's model and mode dropdowns, filled
// from the engine's config options. Browser context.

import { byId, hidePanels, registerPanel, vscode } from "./ui";

interface ConfigChoiceLike {
  value: string;
  name: string;
  description?: string;
}
export interface ConfigOptionLike {
  id: string;
  name: string;
  category?: string;
  type: string;
  currentValue?: unknown;
  options?: ConfigChoiceLike[];
}

const settingsEl = byId("settings");
const modeSel = byId("sel-mode") as HTMLSelectElement;
const modelSel = byId("sel-model") as HTMLSelectElement;
const autopilotChk = byId("chk-autopilot") as HTMLInputElement;
const effortRow = byId("effort-row");
const effortSel = byId("sel-effort") as HTMLSelectElement;
const memorySel = byId("sel-memory") as HTMLSelectElement;
const contentSel = byId("sel-content") as HTMLSelectElement;
// The engine offers these two only in some versions and accounts; a row with an empty list is worse than none.
const memoryRows = [byId("memory-row"), byId("memory-note")];
const contentRows = [byId("content-row"), byId("content-note")];

const remoteChk = byId("chk-remote") as HTMLInputElement;
const remoteLinkRow = byId("remote-link-row");

// The extension's own settings (not the engine's): each checkbox is one kiroChat.* setting.
const extChecks: Array<[string, HTMLInputElement]> = [
  ["shareDiagnostics", byId("chk-diag") as HTMLInputElement],
  ["diagnosticsIncludeWarnings", byId("chk-diag-warn") as HTMLInputElement],
  ["diagnosticsIncludeSource", byId("chk-diag-src") as HTMLInputElement],
  ["semanticRename", byId("chk-rename") as HTMLInputElement],
  ["codeIntelligence", byId("chk-code") as HTMLInputElement],
];

/** The extension's settings as they are now (also after a change in VS Code's Settings page). */
const diagScopeSel = byId("sel-diag-scope") as HTMLSelectElement;
const codeIntelFolderNote = byId("code-intel-folder");

export function setExtSettings(values: Record<string, unknown>): void {
  for (const [key, box] of extChecks) {
    box.checked = values[key] === true;
  }
  diagScopeSel.value = values.diagnosticsScope === "open" ? "open" : "workspace";
  // Turned on by hand in a folder without C#: say what it will use instead of a popup.
  codeIntelFolderNote.classList.toggle("hidden", !(values.codeIntelligence === true && typeof values.csharpProject !== "string"));
}

/** Whether remote access is on, as the checkbox and the link button show it. */
export function setRemoteState(running: boolean): void {
  remoteChk.checked = running;
  remoteLinkRow.classList.toggle("hidden", !running);
}

export function hideSettingsPanel(): void {
  settingsEl.classList.add("hidden");
}

/** The engine's autopilot setting, as the checkbox shows it. */
export function setAutopilotChecked(on: boolean): void {
  autopilotChk.checked = on;
}

export function initSettingsPanel(): void {
  registerPanel(hideSettingsPanel);
  const button = byId("btn-settings");
  button.addEventListener("click", () => {
    const willOpen = settingsEl.classList.contains("hidden");
    hidePanels();
    settingsEl.classList.toggle("hidden", !willOpen);
  });
  byId("settings-close").addEventListener("click", () => hideSettingsPanel());
  // Clicking anywhere outside the open panel (or its toolbar button) closes it.
  document.addEventListener("mousedown", (e) => {
    const t = e.target as Node | null;
    if (t && !settingsEl.classList.contains("hidden") && !settingsEl.contains(t) && !button.contains(t)) {
      hideSettingsPanel();
    }
  });

  modeSel.addEventListener("change", () => {
    vscode.postMessage({ type: "setMode", modeId: modeSel.value });
  });

  modelSel.addEventListener("change", () => {
    vscode.postMessage({ type: "setConfig", id: "model", value: modelSel.value });
    modelSel.title = "Model: " + (modelSel.selectedOptions[0]?.textContent ?? "");
  });

  effortSel.addEventListener("change", () => {
    vscode.postMessage({ type: "setConfig", id: "effortLevel", value: effortSel.value });
  });

  memorySel.addEventListener("change", () => {
    vscode.postMessage({ type: "setConfig", id: "memoryReflection", value: memorySel.value });
  });

  contentSel.addEventListener("change", () => {
    vscode.postMessage({ type: "setConfig", id: "contentCollection", value: contentSel.value });
  });

  remoteChk.addEventListener("change", () => {
    vscode.postMessage({ type: "remoteAccess", on: remoteChk.checked });
  });
  byId("btn-remote-link").addEventListener("click", () => {
    vscode.postMessage({ type: "remoteLink" });
  });

  for (const [key, box] of extChecks) {
    box.addEventListener("change", () => {
      vscode.postMessage({ type: "setExtSetting", key, value: box.checked });
    });
  }
  diagScopeSel.addEventListener("change", () => {
    vscode.postMessage({ type: "setExtSetting", key: "diagnosticsScope", value: diagScopeSel.value });
  });
  byId("btn-ext-settings").addEventListener("click", () => {
    vscode.postMessage({ type: "openExtSettings" });
  });

  autopilotChk.addEventListener("change", () => {
    // Autopilot is a real engine option ("on"/"off").
    vscode.postMessage({
      type: "setConfig",
      id: "autopilot",
      value: autopilotChk.checked ? "on" : "off",
    });
  });
}

function fillSelect(sel: HTMLSelectElement, opt: ConfigOptionLike): void {
  const current = String(opt.currentValue ?? "");
  sel.innerHTML = "";
  for (const choice of opt.options ?? []) {
    const o = document.createElement("option");
    o.value = choice.value;
    o.textContent = choice.name || choice.value;
    if (choice.value === current) {
      o.selected = true;
    }
    sel.appendChild(o);
  }
}

export function updateSettings(options: ConfigOptionLike[]): void {
  let sawEffort = false;
  let sawModel = false;
  for (const opt of options) {
    switch (opt.id) {
      case "mode":
        fillSelect(modeSel, opt);
        modeSel.disabled = false;
        break;
      case "model":
        sawModel = true;
        fillSelect(modelSel, opt);
        modelSel.disabled = false;
        modelSel.title = "Model: " + (modelSel.selectedOptions[0]?.textContent ?? "");
        break;
      case "effortLevel":
        sawEffort = true;
        fillSelect(effortSel, opt);
        effortRow.classList.remove("hidden");
        break;
      case "autopilot":
        autopilotChk.checked = String(opt.currentValue ?? "") === "on";
        break;
      case "memoryReflection":
        fillSelect(memorySel, opt);
        memoryRows.forEach((r) => r.classList.toggle("hidden", memorySel.options.length === 0));
        break;
      case "contentCollection":
        fillSelect(contentSel, opt);
        contentRows.forEach((r) => r.classList.toggle("hidden", contentSel.options.length === 0));
        break;
      default:
        break;
    }
  }
  // Only re-evaluate effort visibility on updates that include the model (i.e.
  // full/model-changing updates), so a partial update doesn't wrongly hide it.
  if (sawModel && !sawEffort) {
    effortRow.classList.add("hidden");
  }
  // A remote page has nothing else to set: no ⚙ button rather than an empty panel.
  if (document.body.classList.contains("remote-page") && !document.body.classList.contains("slash-chat")) {
    const empty = effortRow.classList.contains("hidden");
    byId("btn-settings").classList.toggle("hidden", empty);
    if (empty) {
      hideSettingsPanel();
    }
  }
}

// The extension's own settings that a chat may change (the Settings panel and
// /diagnostics), and the check of what a webview posts. Pure. An allow-list:
// a key that is not here can't be written, whatever the page sends.

export const BOOLEAN_KEYS = ["shareDiagnostics", "diagnosticsIncludeWarnings", "diagnosticsIncludeSource", "semanticRename", "codeIntelligence"] as const;
export type BooleanKey = (typeof BOOLEAN_KEYS)[number];

/** Which files' diagnostics are sent: every file in the chat's folder, or only the files open in the editor. */
export const DIAGNOSTICS_SCOPES = ["workspace", "open"] as const;
export type DiagnosticsScope = (typeof DIAGNOSTICS_SCOPES)[number];

export type ExtSettingKey = BooleanKey | "diagnosticsScope";
export type ExtSettingChange = { key: BooleanKey; value: boolean } | { key: "diagnosticsScope"; value: DiagnosticsScope };
export type ExtSettings = Record<BooleanKey, boolean> & {
  diagnosticsScope: DiagnosticsScope;
  /** The chat folder's C# solution or project (relative), if any: the auto settings are on there by default. */
  csharpProject?: string;
};

/** The key and value of a `setExtSetting` message, or undefined when it is not an allowed setting with a valid value. */
export function validateExtSetting(key: unknown, value: unknown): ExtSettingChange | undefined {
  if (typeof key !== "string") {
    return undefined;
  }
  if (key === "diagnosticsScope") {
    const scope = DIAGNOSTICS_SCOPES.find((s) => s === value);
    return scope ? { key, value: scope } : undefined;
  }
  const found = BOOLEAN_KEYS.find((k) => k === key);
  return found && typeof value === "boolean" ? { key: found, value } : undefined;
}

export type DiagnosticsCommand = { kind: "show" } | ({ kind: "set" } & ExtSettingChange) | { kind: "usage" };

// A Map, so words like "constructor" are never found through the prototype.
const SWITCH = new Map<string, boolean>([
  ["on", true],
  ["off", false],
]);

/** `/diagnostics`, `on|off`, `warnings on|off`, `source on|off`, `scope workspace|open`. */
export function parseDiagnosticsArg(arg: string): DiagnosticsCommand {
  const words = arg.trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0 || (words.length === 1 && words[0] === "show")) {
    return { kind: "show" };
  }
  const first = SWITCH.get(words[0]);
  if (words.length === 1 && first !== undefined) {
    return { kind: "set", key: "shareDiagnostics", value: first };
  }
  if (words.length === 2) {
    const second = SWITCH.get(words[1]);
    if (words[0] === "warnings" && second !== undefined) {
      return { kind: "set", key: "diagnosticsIncludeWarnings", value: second };
    }
    if (words[0] === "source" && second !== undefined) {
      return { kind: "set", key: "diagnosticsIncludeSource", value: second };
    }
    const scope = DIAGNOSTICS_SCOPES.find((s) => s === words[1]);
    if (words[0] === "scope" && scope) {
      return { kind: "set", key: "diagnosticsScope", value: scope };
    }
  }
  return { kind: "usage" };
}

export const DIAGNOSTICS_USAGE = "Usage: /diagnostics [show | on | off | warnings on|off | source on|off | scope workspace|open]";

// The settings that default to on in C# folders and off elsewhere (`auto`), and
// how a value becomes on or off for one chat's folder. Pure.

export const AUTO_KEYS = ["shareDiagnostics", "semanticRename", "codeIntelligence"] as const;
export type AutoKey = (typeof AUTO_KEYS)[number];
export type AutoValue = "auto" | "on" | "off";

export function isAutoKey(key: string): key is AutoKey {
  return (AUTO_KEYS as readonly string[]).includes(key);
}

/** A stored value. `true`/`false` are what these settings were before `auto`, so they still mean on/off. */
export function parseAutoValue(value: unknown): AutoValue {
  if (value === true || value === "on") {
    return "on";
  }
  if (value === false || value === "off") {
    return "off";
  }
  return "auto";
}

/**
 * Whether the setting is on for a chat. `auto` is on only in a trusted folder that has a C# solution or
 * project: someone who opens a chat there is working on the code, and an untrusted folder must not
 * switch anything on by itself.
 */
export function resolveAuto(value: AutoValue, csharpFolder: boolean, trusted: boolean): boolean {
  return value === "on" || (value === "auto" && csharpFolder && trusted);
}

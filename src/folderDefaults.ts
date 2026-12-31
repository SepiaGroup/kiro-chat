// The settings that default to on in C# folders and off elsewhere (`auto`), and
// how a value becomes on or off for one chat's folder. Pure.

import { inside, pathKey } from "./editorContext";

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

/**
 * Whether a chat in `cwd` is in one of the open folders (or below one). Only then does a C# project make
 * `auto` on: a chat with no folder runs in the home folder, and a project somewhere below it says nothing
 * about the chat.
 */
export function inOpenFolder(folders: readonly string[], cwd: string, platform: NodeJS.Platform = process.platform): boolean {
  return folders.some((f) => pathKey(f, platform) === pathKey(cwd, platform) || inside(f, cwd));
}

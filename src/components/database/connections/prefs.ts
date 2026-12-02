// Per-device view preferences of the connection library (layout, sort,
// collapsed folders). Conveniences only: storage failures fall back to defaults.
import { useState } from "react";

const PREFIX = "voltius.database.library.";

export function readPref<T>(name: string, fallback: T, valid: (value: unknown) => value is T): T {
  try {
    const raw = localStorage.getItem(PREFIX + name);
    if (raw === null) return fallback;
    const value: unknown = JSON.parse(raw);
    return valid(value) ? value : fallback;
  } catch {
    return fallback;
  }
}

export function writePref(name: string, value: unknown) {
  try {
    localStorage.setItem(PREFIX + name, JSON.stringify(value));
  } catch {
    // Storage blocked: the preference lasts for this session only.
  }
}

/** useState that also remembers the value on this device. */
export function usePref<T>(name: string, fallback: T, valid: (value: unknown) => value is T) {
  const [value, setValue] = useState<T>(() => readPref(name, fallback, valid));
  const set = (next: T) => {
    setValue(next);
    writePref(name, next);
  };
  return [value, set] as const;
}

export const isOneOf =
  <T extends string>(...values: T[]) =>
  (value: unknown): value is T =>
    typeof value === "string" && (values as string[]).includes(value);

export const isStringList = (value: unknown): value is string[] =>
  Array.isArray(value) && value.every((v) => typeof v === "string");

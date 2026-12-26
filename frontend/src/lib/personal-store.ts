import { useAuthStore } from "../stores/auth";

/** A list that belongs to the signed-in user and is kept in this browser only. */
export function readPersonalList<T>(name: string): T[] {
  try {
    const raw = window.localStorage.getItem(keyFor(name));
    const value: unknown = raw ? JSON.parse(raw) : [];
    return Array.isArray(value) ? (value as T[]) : [];
  } catch {
    return [];
  }
}

/** False when the browser refused to store it, for example because it is full. */
export function writePersonalList<T>(name: string, items: T[]): boolean {
  try {
    window.localStorage.setItem(keyFor(name), JSON.stringify(items));
    return true;
  } catch {
    return false;
  }
}

function keyFor(name: string): string {
  return `empulz_${name}_${useAuthStore.getState().user?.id ?? "anon"}`;
}

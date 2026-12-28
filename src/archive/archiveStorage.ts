/*
 * Browser storage keys and legacy migration helpers for Coswaifus Archive.
 *
 * Canonical keys live under `coswaifus:archive:*`. Existing deployments may
 * still hold data under `umbra:archive:*`; reads fall back to the legacy key
 * and copy the value to the canonical key, writes target the canonical key and
 * clear the legacy one, and removals clear both.
 */

export const STORAGE_NAMESPACE = "coswaifus:archive:";
export const LEGACY_STORAGE_NAMESPACE = "umbra:archive:";

export const CATALOG_STORAGE_KEY = `${STORAGE_NAMESPACE}catalog`;
export const LEGACY_CATALOG_STORAGE_KEY = `${LEGACY_STORAGE_NAMESPACE}catalog`;
export const FAVORITES_STORAGE_KEY = `${STORAGE_NAMESPACE}favorites`;
export const LEGACY_FAVORITES_STORAGE_KEY = `${LEGACY_STORAGE_NAMESPACE}favorites`;
export const SESSION_STORAGE_KEY = `${STORAGE_NAMESPACE}session`;
export const LEGACY_SESSION_STORAGE_KEY = `${LEGACY_STORAGE_NAMESPACE}session`;
export const AGE_OK_STORAGE_KEY = `${STORAGE_NAMESPACE}age-ok`;
export const LEGACY_AGE_OK_STORAGE_KEY = `${LEGACY_STORAGE_NAMESPACE}age-ok`;
export const CATALOG_REVISION_KEY = `${STORAGE_NAMESPACE}catalog:rev`;
export const LEGACY_CATALOG_REVISION_KEY = `${LEGACY_STORAGE_NAMESPACE}catalog:rev`;

function getStorage(): Storage | null {
  if (typeof window === "undefined") return null;
  try {
    return window.localStorage ?? null;
  } catch {
    return null;
  }
}

export function readStorageItem(canonicalKey: string, legacyKey: string): string | null {
  const storage = getStorage();
  if (!storage) return null;
  try {
    const current = storage.getItem(canonicalKey);
    if (current !== null) return current;
    const legacy = storage.getItem(legacyKey);
    if (legacy === null) return null;
    try {
      storage.setItem(canonicalKey, legacy);
    } catch {
      /* keep reading the legacy value even if migration cannot be persisted */
    }
    return legacy;
  } catch {
    return null;
  }
}

export function writeStorageItem(canonicalKey: string, legacyKey: string, value: string): void {
  const storage = getStorage();
  if (!storage) return;
  try {
    storage.setItem(canonicalKey, value);
  } catch {
    return;
  }
  try {
    storage.removeItem(legacyKey);
  } catch {
    /* a stale legacy key is harmless once the canonical write succeeded */
  }
}

export function removeStorageItem(canonicalKey: string, legacyKey: string): void {
  const storage = getStorage();
  if (!storage) return;
  try {
    storage.removeItem(canonicalKey);
  } catch {
    /* ignore */
  }
  try {
    storage.removeItem(legacyKey);
  } catch {
    /* ignore */
  }
}

export function isStorageKey(key: string | null, canonicalKey: string, legacyKey: string): boolean {
  return key === canonicalKey || key === legacyKey;
}

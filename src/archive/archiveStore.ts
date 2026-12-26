/*
 * Umbra Archive local store.
 *
 * A tiny SSR-safe, localStorage-backed store built for React
 * `useSyncExternalStore`. It holds the three pieces of state the archive shell
 * needs today and that later workers (detail / favorites / login pages) will
 * share:
 *
 *   - favorites : string[]  of work/collection ids
 *   - session   : { email, name } | null  demo user, no backend
 *   - catalog   : ArchiveCatalog  seed data, overridable for testing
 *
 * Every getter is safe to call on the server (no `window`): it returns the
 * seed/empty value and only reads storage after mount. `getServerSnapshot`
 * helpers mirror that for hydration.
 *
 * Catalog override: if `localStorage["umbra:archive:catalog"]` holds valid JSON
 * matching the catalog shape, it replaces the seed arrays. That lets a
 * verification script inject placeholder fixtures without committing content.
 */
import { useSyncExternalStore } from "react";
import {
  CATALOG_STORAGE_KEY,
  FAVORITES_STORAGE_KEY,
  SESSION_STORAGE_KEY,
  SEED_CATALOG,
  type ArchiveCatalog,
} from "./archiveData";

/* ------------------------------------------------------------------ */
/* Types                                                              */
/* ------------------------------------------------------------------ */

export interface Session {
  email: string;
  name: string;
}

export interface FavoritesState {
  ids: string[];
}

/* ------------------------------------------------------------------ */
/* Low-level storage helpers                                          */
/* ------------------------------------------------------------------ */

const hasWindow = (): boolean =>
  typeof window !== "undefined" && typeof window.localStorage !== "undefined";

function readJson<T>(key: string): T | null {
  if (!hasWindow()) return null;
  try {
    const raw = window.localStorage.getItem(key);
    if (!raw) return null;
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

function writeJson(key: string, value: unknown): void {
  if (!hasWindow()) return;
  try {
    window.localStorage.setItem(key, JSON.stringify(value));
  } catch {
    /* quota / private-mode failures are non-fatal */
  }
}

function removeKey(key: string): void {
  if (!hasWindow()) return;
  try {
    window.localStorage.removeItem(key);
  } catch {
    /* ignore */
  }
}

/* ------------------------------------------------------------------ */
/* Subscription plumbing                                              */
/* ------------------------------------------------------------------ */

type Listener = () => void;

function createEmitter() {
  const listeners = new Set<Listener>();
  return {
    subscribe(listener: Listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    emit() {
      listeners.forEach((listener) => listener());
    },
  };
}

const favoritesEmitter = createEmitter();
const sessionEmitter = createEmitter();
const catalogEmitter = createEmitter();

/*
 * Cross-tab sync: a storage event fired by another tab nudges every local
 * subscriber so favorites/session stay consistent everywhere.
 */
if (hasWindow()) {
  window.addEventListener("storage", (event) => {
    if (
      event.key === FAVORITES_STORAGE_KEY ||
      event.key === SESSION_STORAGE_KEY ||
      event.key === CATALOG_STORAGE_KEY ||
      event.key === null
    ) {
      favoritesLoaded = false;
      sessionLoaded = false;
      catalogLoaded = false;
      favoritesEmitter.emit();
      sessionEmitter.emit();
      catalogEmitter.emit();
    }
  });
}

/* ------------------------------------------------------------------ */
/* Favorites                                                          */
/* ------------------------------------------------------------------ */

function loadFavorites(): FavoritesState {
  const stored = readJson<string[]>(FAVORITES_STORAGE_KEY);
  const ids = Array.isArray(stored) ? stored.filter((id) => typeof id === "string") : [];
  return { ids };
}

let favoritesCache: FavoritesState = { ids: [] };
let favoritesLoaded = false;

function ensureFavorites(): void {
  if (favoritesLoaded) return;
  favoritesCache = loadFavorites();
  favoritesLoaded = true;
}

export function getFavoritesSnapshot(): FavoritesState {
  ensureFavorites();
  return favoritesCache;
}

const SERVER_FAVORITES: FavoritesState = { ids: [] };

export function getFavoritesServerSnapshot(): FavoritesState {
  return SERVER_FAVORITES;
}

export function isFavorite(id: string): boolean {
  return getFavoritesSnapshot().ids.includes(id);
}

export function toggleFavorite(id: string): boolean {
  ensureFavorites();
  const set = new Set(favoritesCache.ids);
  let nowFavorite: boolean;
  if (set.has(id)) {
    set.delete(id);
    nowFavorite = false;
  } else {
    set.add(id);
    nowFavorite = true;
  }
  favoritesCache = { ids: [...set] };
  writeJson(FAVORITES_STORAGE_KEY, favoritesCache.ids);
  favoritesEmitter.emit();
  return nowFavorite;
}

export function clearFavorites(): void {
  favoritesCache = { ids: [] };
  favoritesLoaded = true;
  removeKey(FAVORITES_STORAGE_KEY);
  favoritesEmitter.emit();
}

export function useFavorites(): FavoritesState {
  return useSyncExternalStore(
    favoritesEmitter.subscribe,
    getFavoritesSnapshot,
    getFavoritesServerSnapshot,
  );
}

/* ------------------------------------------------------------------ */
/* Session                                                            */
/* ------------------------------------------------------------------ */

function loadSession(): Session | null {
  const stored = readJson<Session>(SESSION_STORAGE_KEY);
  if (
    stored &&
    typeof stored.email === "string" &&
    typeof stored.name === "string" &&
    stored.email.length > 0
  ) {
    return { email: stored.email, name: stored.name };
  }
  return null;
}

let sessionCache: Session | null = null;
let sessionLoaded = false;

function ensureSession(): void {
  if (sessionLoaded) return;
  sessionCache = loadSession();
  sessionLoaded = true;
}

export function getSessionSnapshot(): Session | null {
  ensureSession();
  return sessionCache;
}

export function getSessionServerSnapshot(): Session | null {
  return null;
}

/* Derive a display name from an email when none is given: "ada@x.io" -> "ada". */
function deriveName(email: string): string {
  const local = email.split("@")[0] ?? email;
  const cleaned = local.replace(/[._-]+/g, " ").trim();
  if (!cleaned) return "Member";
  return cleaned
    .split(" ")
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(" ");
}

export function login(email: string, name?: string): Session | null {
  const trimmed = email.trim().toLowerCase();
  if (!trimmed || !trimmed.includes("@")) return null;
  const next: Session = {
    email: trimmed,
    name: name?.trim() || deriveName(trimmed),
  };
  sessionCache = next;
  sessionLoaded = true;
  writeJson(SESSION_STORAGE_KEY, next);
  sessionEmitter.emit();
  emitToast({ kind: "success", message: `Signed in as ${next.name}.` });
  return next;
}

export function logout(): void {
  sessionCache = null;
  sessionLoaded = true;
  removeKey(SESSION_STORAGE_KEY);
  sessionEmitter.emit();
  emitToast({ kind: "info", message: "Signed out." });
}

export function useSession(): Session | null {
  return useSyncExternalStore(
    sessionEmitter.subscribe,
    getSessionSnapshot,
    getSessionServerSnapshot,
  );
}

/* ------------------------------------------------------------------ */
/* Catalog (seed, with test override)                                 */
/* ------------------------------------------------------------------ */

function isCatalogShape(value: unknown): value is ArchiveCatalog {
  if (!value || typeof value !== "object") return false;
  const candidate = value as Record<string, unknown>;
  return Array.isArray(candidate.works);
}

function loadCatalog(): ArchiveCatalog {
  const override = readJson<unknown>(CATALOG_STORAGE_KEY);
  if (isCatalogShape(override)) {
    return {
      works: override.works ?? [],
      trending: Array.isArray(override.trending) ? override.trending : [],
      recentlyUpdated: Array.isArray(override.recentlyUpdated)
        ? override.recentlyUpdated
        : [],
      collections: Array.isArray(override.collections) ? override.collections : [],
      creators: Array.isArray(override.creators) ? override.creators : [],
      popularTags: Array.isArray(override.popularTags) ? override.popularTags : [],
    };
  }
  return SEED_CATALOG;
}

let catalogCache: ArchiveCatalog = SEED_CATALOG;
let catalogLoaded = false;

function ensureCatalog(): void {
  if (catalogLoaded) return;
  catalogCache = loadCatalog();
  catalogLoaded = true;
}

export function getCatalogSnapshot(): ArchiveCatalog {
  ensureCatalog();
  return catalogCache;
}

export function getCatalogServerSnapshot(): ArchiveCatalog {
  return SEED_CATALOG;
}

export function getCatalog(): ArchiveCatalog {
  return getCatalogSnapshot();
}

/* Force a re-read after writing the override key (used by test fixtures). */
export function reloadCatalog(): ArchiveCatalog {
  catalogCache = loadCatalog();
  catalogLoaded = true;
  catalogEmitter.emit();
  return catalogCache;
}

export function useCatalog(): ArchiveCatalog {
  return useSyncExternalStore(
    catalogEmitter.subscribe,
    getCatalogSnapshot,
    getCatalogServerSnapshot,
  );
}

/* ------------------------------------------------------------------ */
/* Toasts (small event bus for later pages)                           */
/* ------------------------------------------------------------------ */

export type ToastKind = "info" | "success" | "error";

export interface Toast {
  id: number;
  kind: ToastKind;
  message: string;
}

type ToastListener = (toast: Toast) => void;

const toastListeners = new Set<ToastListener>();
let toastSeq = 0;

function emitToast(input: { kind: ToastKind; message: string }): Toast {
  toastSeq += 1;
  const toast: Toast = { id: toastSeq, kind: input.kind, message: input.message };
  toastListeners.forEach((listener) => listener(toast));
  return toast;
}

/* Public helper so pages can fire the shared toast. */
export function pushToast(kind: ToastKind, message: string): Toast {
  return emitToast({ kind, message });
}

export function subscribeToasts(listener: ToastListener): () => void {
  toastListeners.add(listener);
  return () => {
    toastListeners.delete(listener);
  };
}

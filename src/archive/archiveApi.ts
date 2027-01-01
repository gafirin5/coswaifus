/*
 * Typed client for the Coswaifus Archive backend API.
 *
 * Base path is `/api` (same origin in production; Vite proxies it to the dev
 * server in development). All mutations notify the local catalog store so
 * pages refresh without a manual reload.
 */
import type {
  ArchiveCatalog,
  ArchiveCollection,
  ArchivePhoto,
  ArchiveWork,
  PhotoVariantTier,
  Tier,
} from "./archiveData";
import {
  CATALOG_REVISION_KEY,
  LEGACY_CATALOG_REVISION_KEY,
  writeStorageItem,
} from "./archiveStorage";

export type {
  ArchiveCatalog,
  ArchiveCollection,
  ArchivePhoto,
  ArchivePhotoVariant,
  ArchiveWork,
  PhotoVariantTier,
  Tier,
} from "./archiveData";

export { CATALOG_REVISION_KEY, LEGACY_CATALOG_REVISION_KEY } from "./archiveStorage";

export const API_BASE = "/api";
export const CATALOG_CHANGED_EVENT = "coswaifus:archive:catalog-changed";
export const LEGACY_CATALOG_CHANGED_EVENT = "umbra:archive:catalog-changed";
export const ADMIN_UNAUTHORIZED_EVENT = "coswaifus:archive:admin-unauthorized";
export const LEGACY_ADMIN_UNAUTHORIZED_EVENT = "umbra:archive:admin-unauthorized";
export const CSRF_HEADER = "x-coswaifus-csrf";
export const LEGACY_CSRF_HEADER = "x-umbra-csrf";

export interface WorkCreateInput {
  title: string;
  creator: string;
  tier: Tier;
  description?: string;
  tags?: string[];
  collectionSlug?: string | null;
  views?: number;
}

export interface WorkUpdateInput {
  title?: string;
  creator?: string;
  tier?: Tier;
  description?: string | null;
  tags?: string[];
  collectionSlug?: string | null;
  views?: number;
  coverPhotoId?: string | null;
}

export interface CollectionCreateInput {
  title: string;
  creator: string;
  slug?: string;
  tiers?: Tier[];
  description?: string;
  tags?: string[];
  coverPhotoId?: string | null;
}

export interface CollectionUpdateInput {
  title?: string;
  creator?: string;
  tiers?: Tier[];
  description?: string | null;
  tags?: string[];
  coverPhotoId?: string | null;
}

export class ArchiveApiError extends Error {
  status: number;
  code: string;
  retryAfter?: number;
  constructor(status: number, code: string, message: string, retryAfter?: number) {
    super(message);
    this.name = "ArchiveApiError";
    this.status = status;
    this.code = code;
    this.retryAfter = retryAfter;
  }
}

/* ------------------------------------------------------------------ */
/* Admin session (HttpOnly cookie + in-memory CSRF token)             */
/* ------------------------------------------------------------------ */

export interface AdminSession {
  authenticated: boolean;
  csrfToken?: string | null;
  expiresAt?: string | null;
  remember?: boolean;
  method?: "cookie" | "token";
}

let csrfTokenMemory: string | null = null;

function setCsrfToken(token: string | null | undefined): void {
  csrfTokenMemory = token || null;
}

function notifyAdminUnauthorized(): void {
  if (typeof window === "undefined") return;
  window.dispatchEvent(new CustomEvent(ADMIN_UNAUTHORIZED_EVENT));
  window.dispatchEvent(new CustomEvent(LEGACY_ADMIN_UNAUTHORIZED_EVENT));
}

export async function getAdminSession(signal?: AbortSignal): Promise<AdminSession> {
  const session = await request<AdminSession>("/admin/session", {
    signal,
    skipUnauthorizedEvent: true,
  });
  setCsrfToken(session.authenticated ? session.csrfToken : null);
  return session;
}

export async function adminLogin(password: string, remember = false): Promise<AdminSession> {
  const session = await request<AdminSession>("/admin/login", {
    method: "POST",
    body: { password, remember },
    skipUnauthorizedEvent: true,
  });
  setCsrfToken(session.csrfToken);
  return session;
}

export async function adminLogout(): Promise<void> {
  try {
    await request<{ ok: true }>("/admin/logout", {
      method: "POST",
      skipUnauthorizedEvent: true,
    });
  } catch (err) {
    if (err instanceof ArchiveApiError && err.status === 403 && err.code === "csrf_required") {
      await getAdminSession();
      await request<{ ok: true }>("/admin/logout", {
        method: "POST",
        skipUnauthorizedEvent: true,
      });
    } else {
      throw err;
    }
  } finally {
    setCsrfToken(null);
  }
}

/* ------------------------------------------------------------------ */
/* Helpers                                                            */
/* ------------------------------------------------------------------ */

export const PHOTO_VARIANT_TIERS: readonly PhotoVariantTier[] = ["sm", "md", "lg"];
const VARIANT_FALLBACK_WIDTH: Record<PhotoVariantTier, number> = { sm: 480, md: 960, lg: 1600 };

/** Public URL for a stored media filename. */
export function mediaUrl(file: string): string {
  return `/media/${encodeURIComponent(file)}`;
}

/** Public URL for a photo's original file. */
export function photoImageUrl(photo: ArchivePhoto): string {
  return photo.url || mediaUrl(photo.file);
}

/** Public URL for one generated variant, or undefined when it is absent. */
export function photoVariantUrl(photo: ArchivePhoto, tier: PhotoVariantTier): string | undefined {
  const variant = photo.variants?.[tier];
  if (!variant || typeof variant.file !== "string" || !variant.file) return undefined;
  return variant.url || mediaUrl(variant.file);
}

/*
 * Responsive srcSet from the generated WebP variants plus the original as the
 * largest fallback. Returns undefined when no variants exist so callers can
 * fall back to a plain <img src={original}>.
 */
export function photoSrcSet(photo: ArchivePhoto | null | undefined): string | undefined {
  if (!photo) return undefined;
  const entries: { url: string; width: number }[] = [];
  for (const tier of PHOTO_VARIANT_TIERS) {
    const variant = photo.variants?.[tier];
    if (!variant || typeof variant.file !== "string" || !variant.file) continue;
    const width = Number(variant.width) || VARIANT_FALLBACK_WIDTH[tier];
    if (width > 0) entries.push({ url: variant.url || mediaUrl(variant.file), width });
  }
  if (entries.length === 0) return undefined;
  if (photo.width && Number.isFinite(photo.width) && photo.width > 0) {
    entries.push({ url: photoImageUrl(photo), width: photo.width });
  }
  entries.sort((a, b) => a.width - b.width);
  return entries.map((entry) => `${entry.url} ${Math.round(entry.width)}w`).join(", ");
}

/** Lightbox source: lg variant when present, otherwise the original. */
export function photoLightboxUrl(photo: ArchivePhoto): string {
  return photoVariantUrl(photo, "lg") ?? photoImageUrl(photo);
}

/** The photo used as a work's cover (chosen cover, then first photo). */
export function workCoverPhoto(work: ArchiveWork): ArchivePhoto | undefined {
  const photos = [...(work.photos ?? [])].sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
  return photos.find((p) => p.id === work.coverPhotoId) ?? photos[0];
}

/** URL of the current cover for a work (falls back to its first photo). */
export function coverUrl(work: ArchiveWork): string | undefined {
  if (work.cover) return work.cover;
  const cover = workCoverPhoto(work);
  return cover ? photoImageUrl(cover) : undefined;
}

/** The photo used as a collection's cover (first member work with an image). */
export function collectionCoverPhoto(
  collection: ArchiveCollection,
  works: ArchiveWork[],
): ArchivePhoto | undefined {
  const members = works.filter((work) => work.collectionSlug === collection.slug);
  for (const work of members) {
    const photo = workCoverPhoto(work);
    if (photo) return photo;
  }
  return undefined;
}

function notifyCatalogChanged(): void {
  if (typeof window === "undefined") return;
  window.dispatchEvent(new CustomEvent(CATALOG_CHANGED_EVENT));
  window.dispatchEvent(new CustomEvent(LEGACY_CATALOG_CHANGED_EVENT));
  try {
    const rev = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    writeStorageItem(CATALOG_REVISION_KEY, LEGACY_CATALOG_REVISION_KEY, rev);
  } catch {
    /* storage failures are non-fatal */
  }
}

async function parseError(res: Response): Promise<ArchiveApiError> {
  let code = "request_failed";
  let message = `Request failed with status ${res.status}`;
  let retryAfter: number | undefined;
  try {
    const data = (await res.json()) as {
      error?: { code?: string; message?: string; retryAfter?: number };
    };
    if (data?.error?.code) code = data.error.code;
    if (data?.error?.message) message = data.error.message;
    if (typeof data?.error?.retryAfter === "number") retryAfter = data.error.retryAfter;
  } catch {
    /* non-JSON error body */
  }
  if (retryAfter === undefined) {
    const header = res.headers.get("retry-after");
    if (header && Number.isFinite(Number(header))) retryAfter = Number(header);
  }
  return new ArchiveApiError(res.status, code, message, retryAfter);
}

interface RequestOptions {
  method?: "GET" | "POST" | "PATCH" | "DELETE";
  body?: unknown;
  signal?: AbortSignal;
  skipUnauthorizedEvent?: boolean;
}

async function request<T>(path: string, options: RequestOptions = {}): Promise<T> {
  const method = options.method ?? "GET";
  const headers: Record<string, string> = { Accept: "application/json" };
  let body: BodyInit | undefined;

  if (options.body !== undefined) {
    headers["Content-Type"] = "application/json";
    body = JSON.stringify(options.body);
  }
  if (method !== "GET" && csrfTokenMemory) {
    headers[CSRF_HEADER] = csrfTokenMemory;
  }

  let res: Response;
  try {
    res = await fetch(`${API_BASE}${path}`, {
      method,
      headers,
      body,
      credentials: "same-origin",
      signal: options.signal,
    });
  } catch (err) {
    if (err instanceof DOMException && err.name === "AbortError") throw err;
    throw new ArchiveApiError(0, "network_error", "Could not reach the archive server");
  }

  if (!res.ok) {
    const error = await parseError(res);
    if (res.status === 401 && !options.skipUnauthorizedEvent) {
      setCsrfToken(null);
      notifyAdminUnauthorized();
    }
    throw error;
  }
  if (res.status === 204) return undefined as T;
  return (await res.json()) as T;
}

/* ------------------------------------------------------------------ */
/* Catalog                                                            */
/* ------------------------------------------------------------------ */

export function getCatalog(signal?: AbortSignal): Promise<ArchiveCatalog> {
  return request<ArchiveCatalog>("/catalog", { signal });
}

/* ------------------------------------------------------------------ */
/* Works                                                              */
/* ------------------------------------------------------------------ */

export async function createWork(input: WorkCreateInput): Promise<ArchiveWork> {
  const work = await request<ArchiveWork>("/works", { method: "POST", body: input });
  notifyCatalogChanged();
  return work;
}

export async function updateWork(id: string, patch: WorkUpdateInput): Promise<ArchiveWork> {
  const work = await request<ArchiveWork>(`/works/${encodeURIComponent(id)}`, {
    method: "PATCH",
    body: patch,
  });
  notifyCatalogChanged();
  return work;
}

export async function deleteWork(id: string): Promise<{ ok: true; id: string }> {
  const result = await request<{ ok: true; id: string }>(`/works/${encodeURIComponent(id)}`, {
    method: "DELETE",
  });
  notifyCatalogChanged();
  return result;
}

/* ------------------------------------------------------------------ */
/* Photos                                                             */
/* ------------------------------------------------------------------ */

export type UploadFile = File | Blob;
export type UploadProgress = (loadedBytes: number, totalBytes: number) => void;

/*
 * Upload one or more images (multipart field `photos`) with progress
 * reporting. XHR is used because fetch has no upload progress event.
 */
export function uploadPhotos(
  workId: string,
  files: UploadFile[] | FileList,
  onProgress?: UploadProgress,
  signal?: AbortSignal,
): Promise<ArchiveWork> {
  const list = Array.from(files as ArrayLike<UploadFile>);
  if (list.length === 0) {
    return Promise.reject(new ArchiveApiError(400, "no_files", "Choose at least one image to upload"));
  }

  return new Promise<ArchiveWork>((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("POST", `${API_BASE}/works/${encodeURIComponent(workId)}/photos`);
    xhr.responseType = "json";
    xhr.setRequestHeader("Accept", "application/json");
    if (csrfTokenMemory) xhr.setRequestHeader(CSRF_HEADER, csrfTokenMemory);
    xhr.withCredentials = true;

    if (onProgress && xhr.upload) {
      xhr.upload.onprogress = (event) => {
        if (event.lengthComputable) onProgress(event.loaded, event.total);
      };
    }
    const abort = () => xhr.abort();
    if (signal) {
      if (signal.aborted) {
        reject(new DOMException("Upload aborted", "AbortError"));
        return;
      }
      signal.addEventListener("abort", abort, { once: true });
    }
    const cleanup = () => signal?.removeEventListener("abort", abort);

    xhr.onerror = () => {
      cleanup();
      reject(new ArchiveApiError(0, "network_error", "Could not reach the archive server"));
    };
    xhr.onabort = () => {
      cleanup();
      reject(new DOMException("Upload aborted", "AbortError"));
    };
    xhr.onload = () => {
      cleanup();
      const body = xhr.response as
        | ArchiveWork
        | { error?: { code?: string; message?: string } }
        | null;
      if (xhr.status >= 200 && xhr.status < 300 && body) {
        notifyCatalogChanged();
        resolve(body as ArchiveWork);
        return;
      }
      const errorBody = (body ?? {}) as {
        error?: { code?: string; message?: string; retryAfter?: number };
      };
      if (xhr.status === 401) {
        setCsrfToken(null);
        notifyAdminUnauthorized();
      }
      reject(
        new ArchiveApiError(
          xhr.status,
          errorBody.error?.code ?? "upload_failed",
          errorBody.error?.message ?? `Upload failed with status ${xhr.status}`,
          errorBody.error?.retryAfter,
        ),
      );
    };

    const form = new FormData();
    for (const file of list) {
      form.append("photos", file, file instanceof File ? file.name : "upload");
    }
    xhr.send(form);
  });
}

export async function deletePhoto(workId: string, photoId: string): Promise<ArchiveWork> {
  const work = await request<ArchiveWork>(
    `/works/${encodeURIComponent(workId)}/photos/${encodeURIComponent(photoId)}`,
    { method: "DELETE" },
  );
  notifyCatalogChanged();
  return work;
}

export async function reorderPhotos(workId: string, photoIds: string[]): Promise<ArchiveWork> {
  const work = await request<ArchiveWork>(`/works/${encodeURIComponent(workId)}/photos/order`, {
    method: "PATCH",
    body: { photoIds },
  });
  notifyCatalogChanged();
  return work;
}

export function setCover(workId: string, photoId: string | null): Promise<ArchiveWork> {
  return updateWork(workId, { coverPhotoId: photoId });
}

/* ------------------------------------------------------------------ */
/* Collections                                                        */
/* ------------------------------------------------------------------ */

export async function createCollection(input: CollectionCreateInput): Promise<ArchiveCollection> {
  const collection = await request<ArchiveCollection>("/collections", { method: "POST", body: input });
  notifyCatalogChanged();
  return collection;
}

export async function updateCollection(
  slug: string,
  patch: CollectionUpdateInput,
): Promise<ArchiveCollection> {
  const collection = await request<ArchiveCollection>(`/collections/${encodeURIComponent(slug)}`, {
    method: "PATCH",
    body: patch,
  });
  notifyCatalogChanged();
  return collection;
}

export async function deleteCollection(slug: string): Promise<{ ok: true; slug: string }> {
  const result = await request<{ ok: true; slug: string }>(
    `/collections/${encodeURIComponent(slug)}`,
    { method: "DELETE" },
  );
  notifyCatalogChanged();
  return result;
}

/* ------------------------------------------------------------------ */
/* Backup / restore (owner safety)                                    */
/* ------------------------------------------------------------------ */

export interface BackupDownload {
  blob: Blob;
  filename: string;
  bytes: number;
}

export interface DownloadBackupOptions {
  signal?: AbortSignal;
  /* Trigger a browser download (default true). Set false to only get the blob. */
  save?: boolean;
}

export interface RestoreOptions {
  onProgress?: UploadProgress;
  signal?: AbortSignal;
}

/*
 * Summary returned by POST /api/restore.
 * `media` = original files restored, `variants` = variant files restored,
 * `generatedVariants` = variants regenerated from originals after restore.
 */
export interface RestoreSummary {
  ok: true;
  works: number;
  collections: number;
  photos: number;
  media: number;
  variants: number;
  generatedVariants: number;
  backupBytes: number;
  restoredAt: number;
}

/* URL of GET /api/backup. Requires the admin session cookie; prefer
 * downloadBackup() for error handling and a consistent saved filename. */
export function backupUrl(): string {
  return `${API_BASE}/backup`;
}

function timestampForFilename(): string {
  return new Date().toISOString().replace(/[-:]/g, "").replace(/\.\d{3}Z$/, "Z");
}

function filenameFromDisposition(header: string | null): string | undefined {
  if (!header) return undefined;
  const utf8 = /filename\*=UTF-8''([^;]+)/i.exec(header);
  if (utf8?.[1]) {
    try {
      return decodeURIComponent(utf8[1].trim());
    } catch {
      /* fall through */
    }
  }
  const plain = /filename="?([^";]+)"?/i.exec(header);
  return plain?.[1]?.trim() || undefined;
}

/*
 * Download a full ZIP backup (catalog.json + media originals + variants) and,
 * by default, save it in the browser as coswaifus-backup-<timestamp>.zip.
 */
export async function downloadBackup(options: DownloadBackupOptions = {}): Promise<BackupDownload> {
  const headers: Record<string, string> = { Accept: "application/zip" };

  let res: Response;
  try {
    res = await fetch(backupUrl(), {
      method: "GET",
      headers,
      credentials: "same-origin",
      cache: "no-store",
      signal: options.signal,
    });
  } catch (err) {
    if (err instanceof DOMException && err.name === "AbortError") throw err;
    throw new ArchiveApiError(0, "network_error", "Could not reach the archive server");
  }

  if (!res.ok) {
    const error = await parseError(res);
    if (res.status === 401) {
      setCsrfToken(null);
      notifyAdminUnauthorized();
    }
    throw error;
  }
  const blob = await res.blob();
  const filename =
    filenameFromDisposition(res.headers.get("content-disposition")) ??
    `coswaifus-backup-${timestampForFilename()}.zip`;
  const result: BackupDownload = { blob, filename, bytes: blob.size };

  if (options.save !== false && typeof document !== "undefined") {
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = filename;
    anchor.rel = "noopener";
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
  return result;
}

/*
 * Upload a backup ZIP to POST /api/restore (multipart field `backup`) with
 * optional progress reporting. Replaces the catalog + media and refreshes the
 * shared catalog store on success.
 */
export function restoreBackup(file: Blob | File, options: RestoreOptions = {}): Promise<RestoreSummary> {
  if (!file) {
    return Promise.reject(new ArchiveApiError(400, "no_backup", "Choose a backup .zip to restore"));
  }

  return new Promise<RestoreSummary>((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("POST", `${API_BASE}/restore`);
    xhr.responseType = "json";
    xhr.setRequestHeader("Accept", "application/json");
    if (csrfTokenMemory) xhr.setRequestHeader(CSRF_HEADER, csrfTokenMemory);
    xhr.withCredentials = true;

    if (options.onProgress && xhr.upload) {
      xhr.upload.onprogress = (event) => {
        if (event.lengthComputable) options.onProgress?.(event.loaded, event.total);
      };
    }
    const abort = () => xhr.abort();
    if (options.signal) {
      if (options.signal.aborted) {
        reject(new DOMException("Restore aborted", "AbortError"));
        return;
      }
      options.signal.addEventListener("abort", abort, { once: true });
    }
    const cleanup = () => options.signal?.removeEventListener("abort", abort);

    xhr.onerror = () => {
      cleanup();
      reject(new ArchiveApiError(0, "network_error", "Could not reach the archive server"));
    };
    xhr.onabort = () => {
      cleanup();
      reject(new DOMException("Restore aborted", "AbortError"));
    };
    xhr.onload = () => {
      cleanup();
      const body = xhr.response as
        | RestoreSummary
        | { error?: { code?: string; message?: string } }
        | null;
      if (xhr.status >= 200 && xhr.status < 300 && body && "ok" in body) {
        notifyCatalogChanged();
        resolve(body as RestoreSummary);
        return;
      }
      const errorBody = (body ?? {}) as {
        error?: { code?: string; message?: string; retryAfter?: number };
      };
      if (xhr.status === 401) {
        setCsrfToken(null);
        notifyAdminUnauthorized();
      }
      reject(
        new ArchiveApiError(
          xhr.status,
          errorBody.error?.code ?? "restore_failed",
          errorBody.error?.message ?? `Restore failed with status ${xhr.status}`,
          errorBody.error?.retryAfter,
        ),
      );
    };

    const form = new FormData();
    const name = file instanceof File && file.name ? file.name : "coswaifus-backup.zip";
    form.append("backup", file, name);
    xhr.send(form);
  });
}

/* ------------------------------------------------------------------ */
/* Gateway / shortlink admin                                          */
/* ------------------------------------------------------------------ */

export interface GatewayLink {
  slug: string;
  destination_url: string;
  target_label: string;
  click_count: number;
  is_active: boolean;
  created_at: number;
  vip_direct_url?: string;
}

export interface GatewayLinkCreateInput {
  slug?: string;
  destination_url: string;
  target_label?: string;
  is_active?: boolean;
  vip_direct_url?: string | null;
}

export interface GatewayLinkUpdateInput {
  destination_url?: string;
  target_label?: string;
  is_active?: boolean;
  vip_direct_url?: string | null;
}

export interface GatewaySettings {
  global_smartlink_url: string;
  ad_banner_160x600: string;
  ad_banner_160x300: string;
  ad_banner_728x90: string;
  ad_banner_468x60: string;
  ad_banner_300x250: string;
  ad_banner_320x50: string;
  ad_native: string;
  ad_social_bar: string;
  adblock_modal_text: string;
}

export interface GatewayAdminState {
  settings: GatewaySettings;
  captcha: { required: boolean; siteKey: string; devMode: boolean };
  baseUrl: string;
}

export function listGatewayLinks(signal?: AbortSignal): Promise<GatewayLink[]> {
  return request<GatewayLink[]>("/gateway/links", { signal });
}

export function createGatewayLink(input: GatewayLinkCreateInput): Promise<GatewayLink> {
  return request<GatewayLink>("/gateway/links", { method: "POST", body: input });
}

export function updateGatewayLink(slug: string, patch: GatewayLinkUpdateInput): Promise<GatewayLink> {
  return request<GatewayLink>(`/gateway/links/${encodeURIComponent(slug)}`, {
    method: "PATCH",
    body: patch,
  });
}

export function deleteGatewayLink(slug: string): Promise<{ ok: true; slug: string }> {
  return request<{ ok: true; slug: string }>(`/gateway/links/${encodeURIComponent(slug)}`, {
    method: "DELETE",
  });
}

export function resetGatewayLinkClicks(slug: string): Promise<GatewayLink> {
  return request<GatewayLink>(`/gateway/links/${encodeURIComponent(slug)}/reset-clicks`, {
    method: "POST",
  });
}

export function getGatewayAdminState(signal?: AbortSignal): Promise<GatewayAdminState> {
  return request<GatewayAdminState>("/gateway/settings", { signal });
}

export function updateGatewaySettings(patch: Partial<GatewaySettings>): Promise<GatewaySettings> {
  return request<GatewaySettings>("/gateway/settings", { method: "PATCH", body: patch });
}

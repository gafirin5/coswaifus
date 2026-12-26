/*
 * Typed client for the Umbra Archive backend API.
 *
 * Base path is `/api` (same origin in production; Vite proxies it to the dev
 * server in development). All mutations notify the local catalog store so
 * pages refresh without a manual reload.
 */
import type {
  ArchiveCatalog,
  ArchiveCollection,
  ArchiveWork,
  Tier,
} from "./archiveData";

export const API_BASE = "/api";
export const CATALOG_CHANGED_EVENT = "umbra:archive:catalog-changed";
export const CATALOG_REVISION_KEY = "umbra:archive:catalog:rev";
export const ADMIN_TOKEN_STORAGE_KEY = "umbra:archive:adminToken";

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
  constructor(status: number, code: string, message: string) {
    super(message);
    this.name = "ArchiveApiError";
    this.status = status;
    this.code = code;
  }
}

/* ------------------------------------------------------------------ */
/* Admin token (only needed when the server sets UMBRA_ADMIN_TOKEN)    */
/* ------------------------------------------------------------------ */

let adminTokenMemory: string | null = null;

export function getAdminToken(): string | null {
  if (adminTokenMemory) return adminTokenMemory;
  try {
    return typeof sessionStorage !== "undefined" ? sessionStorage.getItem(ADMIN_TOKEN_STORAGE_KEY) : null;
  } catch {
    return null;
  }
}

export function setAdminToken(token: string | null): void {
  const trimmed = token?.trim() || null;
  adminTokenMemory = trimmed;
  try {
    if (typeof sessionStorage === "undefined") return;
    if (trimmed) sessionStorage.setItem(ADMIN_TOKEN_STORAGE_KEY, trimmed);
    else sessionStorage.removeItem(ADMIN_TOKEN_STORAGE_KEY);
  } catch {
    /* private-mode failures are non-fatal */
  }
}

/* ------------------------------------------------------------------ */
/* Helpers                                                            */
/* ------------------------------------------------------------------ */

/** Public URL for a stored media filename. */
export function mediaUrl(file: string): string {
  return `/media/${encodeURIComponent(file)}`;
}

/** URL of the current cover for a work (falls back to its first photo). */
export function coverUrl(work: ArchiveWork): string | undefined {
  if (work.cover) return work.cover;
  const photos = [...(work.photos ?? [])].sort((a, b) => a.order - b.order);
  const cover = photos.find((p) => p.id === work.coverPhotoId) ?? photos[0];
  return cover ? mediaUrl(cover.file) : undefined;
}

function notifyCatalogChanged(): void {
  if (typeof window === "undefined") return;
  window.dispatchEvent(new CustomEvent(CATALOG_CHANGED_EVENT));
  try {
    const rev = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    window.localStorage.setItem(CATALOG_REVISION_KEY, rev);
  } catch {
    /* storage failures are non-fatal */
  }
}

async function parseError(res: Response): Promise<ArchiveApiError> {
  let code = "request_failed";
  let message = `Request failed with status ${res.status}`;
  try {
    const data = (await res.json()) as { error?: { code?: string; message?: string } };
    if (data?.error?.code) code = data.error.code;
    if (data?.error?.message) message = data.error.message;
  } catch {
    /* non-JSON error body */
  }
  return new ArchiveApiError(res.status, code, message);
}

interface RequestOptions {
  method?: "GET" | "POST" | "PATCH" | "DELETE";
  body?: unknown;
  signal?: AbortSignal;
}

async function request<T>(path: string, options: RequestOptions = {}): Promise<T> {
  const method = options.method ?? "GET";
  const headers: Record<string, string> = { Accept: "application/json" };
  let body: BodyInit | undefined;

  if (options.body !== undefined) {
    headers["Content-Type"] = "application/json";
    body = JSON.stringify(options.body);
  }
  if (method !== "GET") {
    const token = getAdminToken();
    if (token) headers.Authorization = `Bearer ${token}`;
  }

  let res: Response;
  try {
    res = await fetch(`${API_BASE}${path}`, { method, headers, body, signal: options.signal });
  } catch (err) {
    if (err instanceof DOMException && err.name === "AbortError") throw err;
    throw new ArchiveApiError(0, "network_error", "Could not reach the archive server");
  }

  if (!res.ok) throw await parseError(res);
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
    const token = getAdminToken();
    if (token) xhr.setRequestHeader("Authorization", `Bearer ${token}`);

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
      const errorBody = (body ?? {}) as { error?: { code?: string; message?: string } };
      reject(
        new ArchiveApiError(
          xhr.status,
          errorBody.error?.code ?? "upload_failed",
          errorBody.error?.message ?? `Upload failed with status ${xhr.status}`,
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

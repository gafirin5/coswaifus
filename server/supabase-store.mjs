/*
 * Coswaifus Archive — Supabase/PostgREST data driver.
 *
 * Talks to PostgREST directly with plain Node 22 `fetch` (no Supabase SDK):
 * `apikey` + `Authorization: Bearer <serviceRoleKey>` headers, JSON bodies,
 * query params (`select`, `eq`, `in`, `order`, `limit`, `offset`) and Prefer
 * headers (`return=representation`, `resolution=merge-duplicates` with
 * `on_conflict=<unique column>`) for upserts. Table/view names match the
 * already-applied schema in project `coswives`:
 *
 *   creators(id uuid, slug unique, name, bio, created_at, updated_at)
 *   characters(id uuid, slug unique, name, series, description, ...)
 *   tags(id uuid, slug unique, name)
 *   collections(id uuid, slug unique, title, creator_id, description,
 *               cover_photo_id, added_at, updated_at)
 *   works(id uuid, title, creator_id, character_id, collection_id, tier,
 *         description, views bigint, cover_photo_id, published bool,
 *         added_at, updated_at)
 *   photos(id uuid, work_id, file, original_name, width, height, bytes,
 *          dominant_color, position, added_at)
 *   photo_variants(photo_id, tier sm|md|lg, file, width, height, bytes)
 *   work_tags(work_id, tag_id)
 *   collection_tags(collection_id, tag_id)
 *   links(slug varchar(8) primary key, destination_url text not null, target_label text default '',
 *          click_count int default 0, is_active bool default true, vip_direct_url text, created_at bigint)
 *   settings(key varchar(64) primary key, value text) -- global_smartlinks / global_smartlink_url / the six
 *          ad_banner_<size> slots, ad_native, ad_social_bar, adblock_modal_text (with DEFAULT_GATEWAY_SETTINGS)
 *
 * Views (security_invoker, public read published only):
 *   catalog_works: work rows + creator_name/creator_slug, character_name/
 *                  character_slug, collection_slug/collection_title,
 *                  photos jsonb array with variants jsonb, tags text[]
 *   catalog_collections (slug, title, description, cover_photo_id, added_at,
 *                        updated_at, creator_name, works count, views sum,
 *                        tags text[])
 *   catalog_creators(slug, name, bio, works, views)
 *   catalog_characters(slug, name, series, description, works, views)
 *   catalog_tags(slug, name, works, collections)
 *   catalog_trending, catalog_recently_updated, catalog_photos
 *
 * The store instance returned by `createSupabaseStore(...)` mirrors the
 * `createStorage()` object in server/storage.mjs (`init`, `load`, `getState`,
 * `mutate`, `saveMedia`, `resolveMedia`, `readMedia`, `mediaExists`,
 * `listMedia`, `deleteMedia`, `deletePhotoMedia`, `ensureVariants`,
 * `replaceWithStaging`, `lastRecovery`, `getAllowedMime`) and additionally
 * implements the CRUD operations the Express server needs
 * (/api/catalog, /api/works, /api/works/:id, /api/collections/*, photo CRUD +
 * reorder, tags/work_tags/collection_tags sync). Media files are still stored
 * locally under `<COSWAIFUS_STORAGE_DIR>/media` (legacy `UMBRA_STORAGE_DIR`); only the catalog metadata lives
 * in Postgres. Default driver remains the local `catalog.json` driver unchanged.
 */

import { promises as fs } from "node:fs";
import path from "node:path";
import { randomBytes, randomUUID } from "node:crypto";
import AdmZip from "adm-zip";

import { VARIANT_TIERS } from "./images.mjs";
import {
  DEFAULT_GATEWAY_SETTINGS,
  GATEWAY_SETTING_KEYS,
  isUsableGatewaySlug,
  normalizeDestinationUrl,
} from "../shared/gateway.mjs";
import {
  CATALOG_VERSION,
  emptyCatalog,
  StorageError,
} from "./storage.mjs";
import { publicWork, publicCollection, deriveCatalog, mediaPublicUrl } from "./projections.mjs";
import { readEnv } from "./env.mjs";

const EXT_BY_MIME = { jpg: "image/jpeg", jpeg: "image/jpeg", png: "image/png", webp: "image/webp", gif: "image/gif", avif: "image/avif" };
const SLUG_RE = /^[a-z0-9][a-z0-9-]{0,79}$/;
const ID_RE = /^[a-z0-9][a-z0-9-]{0,99}$/;
const PHOTO_ID_RE = /^[a-z0-9][a-z0-9-]{0,79}$/;
const MAX_BACKUP_BYTES = 500 * 1024 * 1024;
const MAX_ENTRIES = 20000;
const MAX_UNCOMPRESSED_BYTES = 1024 * 1024 * 1024;
const MAX_CATALOG_BYTES = 50 * 1024 * 1024;

export class SupabaseConfigError extends Error {
  constructor(message) {
    super(message);
    this.name = "SupabaseConfigError";
    this.status = 503;
    this.code = "supabase_unavailable";
  }
}

function slugify(text, fallback = "collection") {
  const base = String(text || "")
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60)
    .replace(/-+$/g, "");
  return base || fallback;
}

function normalizeTags(value) {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) throw new StorageError(400, "invalid_tags", "tags must be an array of strings");
  if (value.length > 40) throw new StorageError(400, "invalid_tags", "tags accepts at most 40 entries");
  const out = [];
  for (const raw of value) {
    if (typeof raw !== "string") throw new StorageError(400, "invalid_tags", "tags must be an array of strings");
    const tag = raw.trim().replace(/^#+/, "").toLowerCase();
    if (!tag) continue;
    if (tag.length > 40) throw new StorageError(400, "invalid_tags", "each tag must be 40 characters or fewer");
    if (!out.includes(tag)) out.push(tag);
  }
  return out;
}

function optDescription(value) {
  if (value === undefined) return undefined;
  if (value === null) return "";
  if (typeof value !== "string") throw new StorageError(400, "invalid_field", "description must be a string");
  if (value.length > 5000) throw new StorageError(400, "invalid_field", "description must be 5000 characters or fewer");
  return value;
}

function optCharacter(value) {
  if (value === undefined) return undefined;
  if (value === null) return null;
  if (typeof value !== "string") throw new StorageError(400, "invalid_field", "character must be a string");
  const trimmed = value.trim();
  if (trimmed.length > 120) throw new StorageError(400, "invalid_field", "character must be 120 characters or fewer");
  return trimmed || null;
}

function optId(value, field) {
  if (value === undefined) return undefined;
  if (value === null || value === "") return null;
  if (typeof value !== "string" || !PHOTO_ID_RE.test(value)) {
    throw new StorageError(400, "invalid_field", `${field} must be a valid id or null`);
  }
  return value;
}

function assertCollectionExists(collections, slug) {
  if (slug === null || slug === undefined) return;
  if (!collections.some((c) => c.slug === slug)) {
    throw new StorageError(400, "unknown_collection", `collection '${slug}' does not exist`);
  }
}

export function loadDataDriver(env = process.env) {
  const driver = String(readEnv(env, "DATA_DRIVER") || "local").trim().toLowerCase();
  if (driver === "local" || driver === "") return "local";
  if (driver === "supabase") return "supabase";
  throw new SupabaseConfigError(`Unsupported COSWAIFUS_DATA_DRIVER "${driver}" (expected local or supabase)`);
}

export function loadSupabaseConfig(env = process.env) {
  if (String(readEnv(env, "DATA_DRIVER") || "").trim().toLowerCase() !== "supabase") return null;
  const fileDir = path.resolve(String(readEnv(env, "STORAGE_DIR") || "./storage"));
  const supabaseConfigPath = readEnv(env, "SUPABASE_CONFIG");
  const fileCandidates = supabaseConfigPath ? [supabaseConfigPath] : [];
  let fromFile = null;
  for (const p of fileCandidates) {
    try {
      fromFile = JSON.parse(fs.readFileSync(p, "utf8"));
    } catch (err) {
      if (err && err.code === "ENOENT") continue;
      throw new SupabaseConfigError(err?.message ?? "Supabase config file is invalid");
    }
  }
  const url =
    (fromFile && (fromFile.url || fromFile.SUPABASE_URL)) ||
    readEnv(env, "SUPABASE_URL", ["SUPABASE_URL"]) ||
    "";
  const serviceRoleKey =
    (fromFile && (fromFile.serviceRoleKey || fromFile.SUPABASE_SERVICE_ROLE_KEY)) ||
    readEnv(env, "SUPABASE_SERVICE_ROLE_KEY", ["SUPABASE_SERVICE_ROLE_KEY"]) ||
    "";
  const anonKey =
    (fromFile && fromFile.anonKey) ||
    readEnv(env, "SUPABASE_ANON_KEY", ["SUPABASE_ANON_KEY"]) ||
    "";

  if (!String(url).trim()) {
    throw new SupabaseConfigError(
      "COSWAIFUS_DATA_DRIVER=supabase requires a Supabase project URL (COSWAIFUS_SUPABASE_URL, legacy SUPABASE_URL, or <storage>/supabase.json)",
    );
  }
  if (!String(serviceRoleKey).trim()) {
    throw new SupabaseConfigError(
      "COSWAIFUS_DATA_DRIVER=supabase requires the Supabase service role key (COSWAIFUS_SUPABASE_SERVICE_ROLE_KEY, legacy SUPABASE_SERVICE_ROLE_KEY, or <storage>/supabase.json)",
    );
  }
  const config = { url: String(url).replace(/\/+$/, ""), serviceRoleKey: String(serviceRoleKey) };
  if (anonKey) config.anonKey = String(anonKey);
  return config;
}

class SupabaseRestClient {
  constructor({ url, serviceRoleKey, fetchImpl = globalThis.fetch }) {
    if (!url || !serviceRoleKey) throw new SupabaseConfigError("Supabase url and serviceRoleKey are required");
    this.baseUrl = url.replace(/\/+$/, "");
    this.serviceRoleKey = serviceRoleKey;
    this.fetch = fetchImpl;
  }

  async request(tableOrView, { method = "GET", query = {}, body = undefined, prefer = null } = {}) {
    let url = `${this.baseUrl}/rest/v1/${tableOrView}`;
    if (query && typeof query === "object" && !Array.isArray(query)) {
      const usp = new URLSearchParams();
      for (const [k, v] of Object.entries(query)) {
        if (v == null) continue;
        if (Array.isArray(v)) usp.set(k, v.filter(Boolean).join(","));
        else usp.set(k, String(v));
      }
      const q = usp.toString();
      if (q) url += (url.includes("?") ? "&" : "?") + q;
    }
    const headers = {
      apikey: this.serviceRoleKey,
      Authorization: `Bearer ${this.serviceRoleKey}`,
      "Content-Type": "application/json",
    };
    if (prefer) headers["Prefer"] = prefer;
    const res = await this.fetch(url, {
      method,
      headers,
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    if (!res.ok) throw await postgrestError(res);
    if (res.status === 204) return null;
    const text = await res.text();
    return text ? JSON.parse(text) : null;
  }
}

async function postgrestError(res) {
  let code = "";
  let message = res.statusText || "PostgREST request failed";
  try {
    const json = await res.json();
    if (typeof json?.code === "string") code = json.code;
    if (typeof json?.message === "string") message = json.message;
  } catch {
    /* non-JSON body */
  }
  if (res.status === 409 || code === "23505") {
    return new StorageError(409, "slug_taken", message || "That slug is already taken");
  }
  if (code === "23503") {
    return new StorageError(400, "unknown_reference", message || "Referenced record does not exist");
  }
  return new StorageError(res.status, code || `http_${res.status}`, message || `PostgREST ${res.status}`);
}

function toMs(value) {
  if (value === undefined || value === null || value === "") return Date.now();
  const numeric = Number(value);
  if (Number.isFinite(numeric)) return numeric;
  const parsed = Date.parse(String(value));
  return Number.isFinite(parsed) ? parsed : Date.now();
}

function toUuidString(value) {
  return value == null ? null : String(value);
}

export function normalizeLinkRow(row) {
  if (!row || typeof row !== "object") return null;
  const slug = typeof row.slug === "string" ? row.slug.trim().toLowerCase() : "";
  if (!isUsableGatewaySlug(slug)) return null;
  let destination = null;
  try {
    destination = normalizeDestinationUrl(row.destination_url);
  } catch {
    return null;
  }
  if (!destination) return null;
  const link = {
    slug,
    destination_url: destination,
    target_label: typeof row.target_label === "string" ? row.target_label.trim().slice(0, 40) : "",
    click_count: Number.isInteger(row.click_count) && row.click_count >= 0 ? row.click_count : 0,
    is_active: row.is_active !== false,
    created_at: Number.isInteger(row.created_at) ? row.created_at : Date.now(),
  };
  const vip = normalizeDestinationUrl(row.vip_direct_url);
  if (vip) link.vip_direct_url = vip;
  return link;
}

export function mapPhotosFromRows(rows) {
  if (!Array.isArray(rows)) return [];
  return rows
    .map((p, idx) => {
      const variants = {};
      if (p.variants && typeof p.variants === "object") {
        for (const tier of VARIANT_TIERS) {
          const v = p.variants[tier];
          if (v && typeof v.file === "string") {
            variants[tier] = {
              file: v.file,
              ...(v.width ? { width: Number(v.width) } : {}),
              ...(v.height ? { height: Number(v.height) } : {}),
              ...(v.bytes !== undefined && v.bytes !== null ? { bytes: Number(v.bytes) } : {}),
            };
          }
        }
      }
      return {
        id: toUuidString(p.id),
        file: p.file,
        ...(p.original_name ? { originalName: String(p.original_name).trim().slice(0, 120) || undefined } : {}),
        ...(p.width ? { width: Number(p.width) } : {}),
        ...(p.height ? { height: Number(p.height) } : {}),
        ...(p.bytes !== undefined && p.bytes !== null ? { bytes: Number(p.bytes) } : {}),
        ...(p.dominant_color ? { dominantColor: String(p.dominant_color) } : {}),
        variants,
        addedAt: toMs(p.added_at),
        order: p.position != null ? Number(p.position) : idx,
      };
    })
    .sort((a, b) => a.order - b.order);
}

export function mapWorkFromRows(w) {
  const work = {
    id: toUuidString(w.id),
    title: w.title,
    creator: w.creator_name,
    ...(w.character_name ? { character: String(w.character_name).trim() } : {}),
    tier: w.tier,
    description: w.description ?? "",
    tags: Array.isArray(w.tags) ? w.tags.map(String).map((t) => t.toLowerCase()).filter(Boolean) : [],
    collectionSlug: w.collection_slug ?? null,
    views: Number(w.views ?? 0),
    addedAt: toMs(w.added_at),
    updatedAt: toMs(w.updated_at ?? w.added_at),
    photos: mapPhotosFromRows(w.photos),
    coverPhotoId: toUuidString(w.cover_photo_id),
  };
  return work;
}

export function mapCollectionFromRows(c) {
  return {
    slug: c.slug,
    title: c.title,
    creator: c.creator_name,
    tiers: Array.isArray(c.tiers) ? c.tiers : [],
    description: c.description ?? "",
    tags: Array.isArray(c.tags) ? c.tags.map(String).map((t) => t.toLowerCase()) : [],
    coverPhotoId: toUuidString(c.cover_photo_id),
    addedAt: toMs(c.added_at),
    updatedAt: toMs(c.updated_at ?? c.added_at),
  };
}

export class SupabaseStore {
  constructor({ url, serviceRoleKey, storageDir = "./storage" } = {}, diskStorage = null, driver = "supabase") {
    this.client = new SupabaseRestClient({ url, serviceRoleKey });
    this.diskStorage = diskStorage;
    this.storageDir = path.resolve(storageDir);
    this.mediaDir = path.join(this.storageDir, "media");
    this.catalogPath = path.join(this.storageDir, "catalog.json");
    this.restoreUploadDir = path.join(this.storageDir, ".restore-uploads");
    this.usesObjectStore = false;
    this.state = null;
    this.lastRecovery = { interrupted: false };
    this.recoveryDone = false;
    this.queue = Promise.resolve();
    this.supabaseDriver = driver === "supabase";
  }

  get root() {
    return this.storageDir;
  }

  async recoverInterruptedRestore() {
    return { interrupted: false };
  }

  async init() {
    await fs.mkdir(this.mediaDir, { recursive: true });
    await fs.mkdir(this.restoreUploadDir, { recursive: true });
    if (!this.recoveryDone) {
      this.lastRecovery = await this.recoverInterruptedRestore();
      this.recoveryDone = true;
    }
    if (this.supabaseDriver) {
      await this.refreshFromDatabase();
    } else {
      try {
        await fs.access(this.catalogPath);
      } catch {
        const tmp = `${this.catalogPath}.${process.pid}.${randomUUID()}.tmp`;
        await fs.writeFile(tmp, `${JSON.stringify(emptyCatalog(), null, 2)}\n`, "utf8");
        await fs.rename(tmp, this.catalogPath);
      }
    }
  }

  async refreshFromDatabase() {
    const [worksRows, collectionsRows, creatorsRows, charactersRows, tagsRows] = await Promise.all([
      this.client.request("catalog_works"),
      this.client.request("catalog_collections"),
      this.client.request("catalog_creators"),
      this.client.request("catalog_characters"),
      this.client.request("catalog_tags"),
    ]);
    const works = (worksRows || []).map(mapWorkFromRows);
    const collections = (collectionsRows || []).map(mapCollectionFromRows);
    this.state = { version: CATALOG_VERSION, updatedAt: Date.now(), works, collections };
    return this.state;
  }

  async load() {
    await fs.mkdir(this.mediaDir, { recursive: true });
    await fs.mkdir(this.restoreUploadDir, { recursive: true });
    if (!this.recoveryDone) {
      this.lastRecovery = await this.recoverInterruptedRestore();
      this.recoveryDone = true;
    }
    if (!this.supabaseDriver) {
      try {
        const raw = JSON.parse(await fs.readFile(this.catalogPath, "utf8"));
        this.state = {
          version: CATALOG_VERSION,
          updatedAt: typeof raw.updatedAt === "number" ? raw.updatedAt : Date.now(),
          works: Array.isArray(raw.works) ? raw.works : [],
          collections: Array.isArray(raw.collections) ? raw.collections : [],
        };
      } catch (err) {
        if (err && err.code === "ENOENT") {
          this.state = emptyCatalog();
        } else {
          throw err;
        }
      }
    } else if (!this.state) {
      this.state = emptyCatalog();
    }
    return this.state;
  }

  async getState() {
    if (!this.state) await this.load();
    return this.state;
  }

  async enqueue(task) {
    const run = this.queue.then(task);
    this.queue = run.then(() => undefined, () => undefined);
    return run;
  }

  mutate(fn) {
    return this.enqueue(async () => {
      const previous = await this.getState();
      const draft = structuredClone(previous);
      const result = await fn(draft);
      draft.updatedAt = Date.now();
      try {
        await this.syncCatalogToDatabase(previous, draft);
      } catch (err) {
        this.state = previous;
        throw err;
      }
      this.state = draft;
      return result;
    });
  }

  async syncCatalogToDatabase(previous, next) {
    const prevWorks = new Map((previous.works || []).map((w) => [w.id, w]));
    const nextWorks = new Map((next.works || []).map((w) => [w.id, w]));
    for (const [id, nw] of nextWorks) {
      if (!prevWorks.has(id)) {
        await this.createWork(nw);
      } else {
        const pw = prevWorks.get(id);
        const patch = this.workPatch(pw, nw);
        if (Object.keys(patch).length) await this.updateWork(id, patch);
      }
    }
    for (const id of prevWorks.keys()) {
      if (!nextWorks.has(id)) {
        await this.deleteWorkCascade(id, { cascadeMedia: false });
      }
    }
    const prevCollections = new Map((previous.collections || []).map((c) => [c.slug, c]));
    const nextCollections = new Map((next.collections || []).map((c) => [c.slug, c]));
    for (const [slug, nc] of nextCollections) {
      if (!prevCollections.has(slug)) {
        await this.createCollectionFromLocal(nc);
      } else {
        const pc = prevCollections.get(slug);
        const patch = this.collectionPatch(pc, nc);
        if (Object.keys(patch).length) await this.updateCollection(slug, patch);
      }
    }
    for (const slug of prevCollections.keys()) {
      if (!nextCollections.has(slug)) {
        for (const work of (next.works || []).filter((w) => w.collectionSlug === slug)) {
          await this.updateWork(work.id, { collectionSlug: null });
        }
        await this.deleteCollection(slug);
      }
    }
  }

  workPatch(prev, next) {
    const patch = {};
    const keys = ["title", "creator", "character", "tier", "description", "tags", "views", "collectionSlug", "coverPhotoId"];
    for (const key of keys) {
      const before = prev[key];
      const after = next[key];
      if (JSON.stringify(before) !== JSON.stringify(after)) patch[key] = after;
    }
    return patch;
  }

  collectionPatch(prev, next) {
    const patch = {};
    const keys = ["title", "creator", "tiers", "description", "tags", "coverPhotoId"];
    for (const key of keys) {
      const before = prev[key];
      const after = next[key];
      if (JSON.stringify(before) !== JSON.stringify(after)) patch[key] = after;
    }
    return patch;
  }

  /* ---------------------------- reads ------------------------------- */

  async getCatalog() {
    const state = await this.getState();
    return deriveCatalog(state);
  }

  /* --------------------------- gateway ----------------------------- */

  async listLinks() {
    const rows = await this.client.request("links", { query: { select: "*", order: "created_at.desc" } });
    return (Array.isArray(rows) ? rows : []).map(normalizeLinkRow).filter((row) => row !== null);
  }

  async getLink(slug) {
    if (!isUsableGatewaySlug(slug)) return null;
    const rows = await this.client.request("links", { query: { slug: `eq.${slug}`, select: "*" } });
    return Array.isArray(rows) ? normalizeLinkRow(rows[0]) ?? null : null;
  }

  async insertLink(link) {
    const row = {
      slug: link.slug,
      destination_url: link.destination_url,
      target_label: link.target_label || "",
      click_count: Number.isInteger(link.click_count) ? link.click_count : 0,
      is_active: link.is_active !== false,
      created_at: Number.isInteger(link.created_at) ? link.created_at : Date.now(),
      vip_direct_url: link.vip_direct_url || null,
    };
    const rows = await this.client.request("links", {
      method: "POST",
      body: [row],
      prefer: "return=representation",
    });
    return normalizeLinkRow(Array.isArray(rows) ? rows[0] : rows) ?? row;
  }

  async updateLink(slug, patch) {
    const body = {};
    if (patch.destination_url !== undefined) {
      const destination = normalizeDestinationUrl(patch.destination_url);
      if (!destination) throw new StorageError(400, "invalid_field", "destination_url harus berupa URL http(s) yang valid");
      body.destination_url = destination;
    }
    if (patch.target_label !== undefined) body.target_label = String(patch.target_label ?? "").trim().slice(0, 40);
    if (patch.is_active !== undefined) body.is_active = Boolean(patch.is_active);
    if (patch.vip_direct_url !== undefined) {
      if (patch.vip_direct_url === null || patch.vip_direct_url === "") body.vip_direct_url = null;
      else {
        const vip = normalizeDestinationUrl(patch.vip_direct_url);
        if (!vip) throw new StorageError(400, "invalid_field", "vip_direct_url harus berupa URL http(s) yang valid atau kosong");
        body.vip_direct_url = vip;
      }
    }
    if (patch.click_count !== undefined) {
      if (!Number.isInteger(patch.click_count) || patch.click_count < 0) {
        throw new StorageError(400, "invalid_field", "click_count harus bilangan bulat non-negatif");
      }
      body.click_count = patch.click_count;
    }
    if (Object.keys(body).length > 0) {
      await this.client.request("links", {
        method: "PATCH",
        query: { slug: `eq.${slug}` },
        body,
        prefer: "return=representation",
      });
    }
    const updated = await this.getLink(slug);
    return updated ?? { slug };
  }

  async deleteLink(slug) {
    await this.client.request("links", {
      method: "DELETE",
      query: { slug: `eq.${slug}` },
      prefer: "return=representation",
    });
  }

  async incrementLinkClick(slug) {
    const current = await this.getLink(slug);
    if (!current) throw new StorageError(404, "link_not_found", "Tautan tidak ditemukan");
    const next = (Number(current.click_count) || 0) + 1;
    await this.client.request("links", {
      method: "PATCH",
      query: { slug: `eq.${slug}` },
      body: { click_count: next },
      prefer: "return=minimal",
    });
    return { ...current, click_count: next };
  }

  async getSettings() {
    const rows = await this.client.request("settings", { query: { select: "*" } });
    const settings = { ...DEFAULT_GATEWAY_SETTINGS };
    if (Array.isArray(rows)) {
      for (const row of rows) {
        if (GATEWAY_SETTING_KEYS.includes(row.key) && typeof row.value === "string") settings[row.key] = row.value;
      }
    }
    return settings;
  }

  async setSettings(patch) {
    if (!patch || typeof patch !== "object" || Array.isArray(patch)) {
      throw new StorageError(400, "invalid_body", "JSON object body required");
    }
    const rows = [];
    for (const key of GATEWAY_SETTING_KEYS) {
      if (Object.prototype.hasOwnProperty.call(patch, key) && typeof patch[key] === "string") {
        rows.push({ key, value: patch[key] });
      }
    }
    if (rows.length > 0) {
      await this.client.request("settings", {
        method: "POST",
        query: { on_conflict: "key" },
        body: rows,
        prefer: "resolution=merge-duplicates,return=minimal",
      });
    }
    return await this.getSettings();
  }

  /* ---------------------------- works ------------------------------- */

  async createWork({
    title,
    creator,
    character,
    tier,
    description,
    tags,
    collectionSlug,
    views = 0,
  }) {
    const draft = await this.getState();
    assertCollectionExists(draft.collections, collectionSlug);
    const creatorRows = await this.client.request("creators?on_conflict=slug", {
      method: "POST",
      query: { on_conflict: "slug" },
      body: [{ slug: slugify(creator, "creator"), name: creator }],
      prefer: "resolution=merge-duplicates,return=representation",
    });
    const creatorRow = creatorRows?.[0];
    let characterId = null;
    if (character) {
      const charRows = await this.client.request("characters?on_conflict=slug", {
        method: "POST",
        query: { on_conflict: "slug" },
        body: [{ slug: slugify(character, "character"), name: character }],
        prefer: "resolution=merge-duplicates,return=representation",
      });
      characterId = charRows?.[0]?.id;
    }
    const collectionId = collectionSlug ? await this.findCollectionId(collectionSlug) : null;
    const inserted = await this.client.request("works?select=*", {
      method: "POST",
      query: {
        creator_id: `eq.${creatorRow.id}`,
        ...(characterId ? { character_id: `eq.${characterId}` } : {}),
        ...(collectionId ? { collection_id: `eq.${collectionId}` } : {}),
      },
      body: {
        title,
        creator_id: creatorRow.id,
        ...(characterId ? { character_id: characterId } : {}),
        collection_id: collectionId,
        tier,
        description: description ?? "",
        tags: tags ?? [],
        views,
        added_at: Date.now(),
        updated_at: Date.now(),
      },
      prefer: "return=representation",
    });
    const work = inserted?.[0];
    if (!work) throw new StorageError(500, "insert_failed", "Could not create the work");
    await this.syncWorkTags(toUuidString(work.id), tags ?? []);
    return {
      id: toUuidString(work.id),
      title: work.title,
      creator,
      ...(character ? { character } : {}),
      tier: work.tier,
      description: work.description,
      tags: work.tags ?? [],
      collectionSlug: collectionSlug ?? null,
      views: Number(work.views ?? 0),
      addedAt: Date.now(),
      updatedAt: Date.now(),
      photos: [],
      coverPhotoId: null,
    };
  }

  async updateWork(id, patch = {}) {
    const body = {};
    if (patch.title !== undefined) body.title = patch.title;
    if (patch.creator !== undefined) {
      const rows = await this.client.request("creators?on_conflict=slug", {
        method: "POST",
        query: { on_conflict: "slug" },
        body: [{ slug: slugify(patch.creator, "creator"), name: patch.creator }],
        prefer: "resolution=merge-duplicates,return=representation",
      });
      body.creator_id = rows?.[0]?.id;
    }
    if (patch.character !== undefined) {
      if (patch.character === null || patch.character === "") {
        body.character_id = null;
      } else {
        const rows = await this.client.request("characters?on_conflict=slug", {
          method: "POST",
          query: { on_conflict: "slug" },
          body: [{ slug: slugify(patch.character, "character"), name: patch.character }],
          prefer: "resolution=merge-duplicates,return=representation",
        });
        body.character_id = rows?.[0]?.id;
      }
    }
    if (patch.tier !== undefined) body.tier = patch.tier;
    if (patch.description !== undefined) body.description = patch.description;
    if (patch.tags !== undefined) {
      await this.syncWorkTags(id, patch.tags);
      body.tags = patch.tags;
    }
    if (patch.views !== undefined) body.views = patch.views;
    if (patch.collectionSlug !== undefined) {
      body.collection_id = patch.collectionSlug ? await this.findCollectionId(patch.collectionSlug) : null;
    }
    if (patch.coverPhotoId !== undefined) body.cover_photo_id = patch.coverPhotoId;
    await this.client.request(`works?id=eq.${encodeURIComponent(id)}`, {
      method: "PATCH",
      body,
      prefer: "return=representation",
    });
  }

  async syncWorkTags(workId, tags) {
    if (!workId) return;
    await this.client.request(`work_tags?work_id=eq.${encodeURIComponent(workId)}`, { method: "DELETE" });
    for (const tag of tags || []) {
      const tagRows = await this.client.request("tags?on_conflict=slug", {
        method: "POST",
        query: { on_conflict: "slug" },
        body: [{ slug: tag, name: tag }],
        prefer: "resolution=merge-duplicates,return=representation",
      });
      await this.client.request("work_tags", {
        method: "POST",
        query: { on_conflict: "work_id,tag_id" },
        body: [{ work_id: workId, tag_id: tagRows?.[0]?.id }],
        prefer: "resolution=merge-duplicates,return=minimal",
      });
    }
  }

  async deleteWorkCascade(id, { cascadeMedia = true } = {}) {
    const encodedId = encodeURIComponent(id);
    const photoRows = await this.client.request(`photos?work_id=eq.${encodedId}&select=id`);
    const photoIds = (photoRows || []).map((p) => p.id);
    if (photoIds.length) {
      await this.client.request(`photo_variants?photo_id=in.(${photoIds.join(",")})`, { method: "DELETE" });
      await this.client.request(`work_tags?work_id=eq.${encodedId}`, { method: "DELETE" });
    }
    await this.client.request(`photos?work_id=eq.${encodedId}`, { method: "DELETE" });
    const removed = await this.client.request(`works?id=eq.${encodedId}`, { method: "DELETE", prefer: "return=representation" });
    if (cascadeMedia) {
      for (const photo of photoRows || []) await this.deletePhotoMedia(photo);
    }
    return removed || [];
  }

  /* -------------------------- collections --------------------------- */

  async createCollection({ title, creator, slug, tiers = [], description = "", tags = [], coverPhotoId = null }) {
    if (slug && this.state?.collections?.some((c) => c.slug === slug)) {
      throw new StorageError(409, "slug_taken", `collection '${slug}' already exists`);
    }
    const creatorRows = await this.client.request("creators?on_conflict=slug", {
      method: "POST",
      query: { on_conflict: "slug" },
      body: [{ slug: slugify(creator, "creator"), name: creator }],
      prefer: "resolution=merge-duplicates,return=representation",
    });
    const inserted = await this.client.request("collections?select=*", {
      method: "POST",
      query: { on_conflict: "slug" },
      body: [{
        slug: slug || slugify(title, "collection"),
        title,
        creator_id: creatorRows?.[0]?.id,
        tiers,
        description: description ?? "",
        tags: tags ?? [],
        cover_photo_id: coverPhotoId,
        added_at: Date.now(),
        updated_at: Date.now(),
      }],
      prefer: "resolution=merge-duplicates,return=representation",
    });
    return inserted?.[0] ?? null;
  }

  async createCollectionFromLocal(localCollection) {
    return this.createCollection(localCollection);
  }

  async updateCollection(slug, patch = {}) {
    const body = {};
    if (patch.title !== undefined) body.title = patch.title;
    if (patch.creator !== undefined) {
      const rows = await this.client.request("creators?on_conflict=slug", {
        method: "POST",
        query: { on_conflict: "slug" },
        body: [{ slug: slugify(patch.creator, "creator"), name: patch.creator }],
        prefer: "resolution=merge-duplicates,return=representation",
      });
      body.creator_id = rows?.[0]?.id;
    }
    if (patch.tiers !== undefined) body.tiers = patch.tiers;
    if (patch.description !== undefined) body.description = patch.description;
    if (patch.tags !== undefined) body.tags = patch.tags;
    if (patch.coverPhotoId !== undefined) body.cover_photo_id = patch.coverPhotoId;
    await this.client.request(`collections?slug=eq.${encodeURIComponent(slug)}`, { method: "PATCH", body, prefer: "return=representation" });
  }

  async deleteCollection(slug) {
    return this.client.request(`collections?slug=eq.${encodeURIComponent(slug)}`, { method: "DELETE", prefer: "return=representation" });
  }

  async findCollectionId(slug) {
    const rows = await this.client.request(`collections?slug=eq.${encodeURIComponent(slug)}&select=id`);
    return rows?.[0]?.id;
  }

  /* ---------------------------- photos ------------------------------ */

  async addPhoto({ workId, file, info, originalName, width, height, bytes, dominantColor, position = 0 }) {
    const photoId = randomBytes(8).toString("hex");
    const inserted = await this.client.request("photos?select=*", {
      method: "POST",
      body: [{
        id: photoId,
        work_id: workId,
        file,
        original_name: originalName ?? null,
        width: width ?? info.width ?? null,
        height: height ?? info.height ?? null,
        bytes: bytes ?? null,
        dominant_color: dominantColor ?? null,
        position,
        added_at: Date.now(),
      }],
      prefer: "return=representation",
    });
    return { photo: inserted?.[0], file, photoId };
  }

  async addVariants({ photoId, variants }) {
    for (const tier of VARIANT_TIERS) {
      const variant = variants?.[tier];
      if (!variant || typeof variant.file !== "string") continue;
      await this.client.request("photo_variants", {
        method: "POST",
        query: { on_conflict: "photo_id,tier" },
        body: [{ photo_id: photoId, tier, file: variant.file, width: variant.width, height: variant.height, bytes: variant.bytes }],
        prefer: "resolution=merge-duplicates,return=minimal",
      });
    }
  }

  async updatePhoto(photoId, patch = {}) {
    const body = {};
    if (patch.file !== undefined) body.file = patch.file;
    if (patch.originalName !== undefined) body.original_name = patch.originalName ?? null;
    if (patch.width !== undefined) body.width = patch.width;
    if (patch.height !== undefined) body.height = patch.height;
    if (patch.bytes !== undefined) body.bytes = patch.bytes;
    if (patch.dominantColor !== undefined) body.dominant_color = patch.dominantColor ?? null;
    if (patch.variants !== undefined) body.variants = patch.variants;
    await this.client.request(`photos?id=eq.${encodeURIComponent(photoId)}`, { method: "PATCH", body, prefer: "return=minimal" });
  }

  async reorderPhotos(workId, photoIds) {
    await Promise.all(
      photoIds.map((photoId, order) =>
        this.client.request(`photos?id=eq.${encodeURIComponent(photoId)}`, {
          method: "PATCH",
          body: { position: order },
          prefer: "return=minimal",
        }),
      ),
    );
  }

  async deletePhoto(photoId) {
    return this.client.request(`photos?id=eq.${encodeURIComponent(photoId)}`, { method: "DELETE", prefer: "return=representation" });
  }

  /* --------------------- delegated media helpers -------------------- */

  getAllowedMime(mime) { return EXT_BY_MIME[String(mime || "").toLowerCase()] ?? null; }
  saveMedia(buffer, info) {
    if (this.diskStorage) return this.diskStorage.saveMedia(buffer, info);
    throw new StorageError(500, "saveMedia_unavailable", "Media storage unavailable");
  }
  resolveMedia(file) { return this.diskStorage?.resolveMedia(file) ?? null; }
  readMedia(file) { return this.diskStorage?.readMedia(file) ?? Promise.resolve(null); }
  mediaExists(file) { return this.diskStorage?.mediaExists(file) ?? Promise.resolve(false); }
  listMedia() { return this.diskStorage?.listMedia() ?? null; }
  deleteMedia(file) { return this.diskStorage?.deleteMedia(file) ?? Promise.resolve(); }
  deletePhotoMedia(photo) { return this.diskStorage?.deletePhotoMedia(photo) ?? Promise.resolve(); }
  ensureVariants() { return this.diskStorage?.ensureVariants() ?? Promise.resolve({ checked: 0, processed: 0, failed: 0, variants: 0 }); }
  replaceWithStaging(stagingDir) { return this.diskStorage?.replaceWithStaging(stagingDir) ?? Promise.reject(new StorageError(400, "invalid_backup", "Invalid restore staging directory")); }
  collectReferencedMediaNames(catalog) {
    const originals = new Set();
    for (const work of (catalog && catalog.works) || []) {
      for (const photo of (work && work.photos) || []) {
        if (typeof photo.file === "string") originals.add(photo.file);
        const variants = photo.variants;
        if (variants && typeof variants === "object") {
          for (const tier of VARIANT_TIERS) {
            const variant = variants[tier];
            if (variant && typeof variant.file === "string") originals.add(variant.file);
          }
        }
      }
    }
    return [...originals];
  }
}

export function createSupabaseStore(config, diskStorage = null, driver = "supabase") {
  return new SupabaseStore(config, diskStorage, driver);
}

export default createSupabaseStore;

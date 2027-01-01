/*
 * Coswaifus Archive storage layer.
 *
 * Owns everything that touches COSWAIFUS_STORAGE_DIR (legacy UMBRA_STORAGE_DIR):
 *
 *   catalog.json   persisted { version, updatedAt, works, collections }
 *   media/         uploaded image originals + generated WebP variants
 *
 * All catalog mutations go through a single promise queue and are persisted
 * atomically (write temp file in the same directory, then rename), so
 * concurrent requests cannot corrupt catalog.json.
 */
import { promises as fs } from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { processImage, VARIANT_TIERS } from "./images.mjs";
import {
  DEFAULT_GATEWAY_SETTINGS,
  GATEWAY_SETTING_KEYS,
  isUsableGatewaySlug,
  normalizeDestinationUrl,
} from "../shared/gateway.mjs";

export const GATEWAY_FILE = "gateway.json";

export const RESTORE_MARKER_FILE = ".restore-in-progress.json";
const ROLLBACK_MEDIA_RE = /^\.rollback-media-[0-9a-f-]+$/;
const ROLLBACK_CATALOG_RE = /^\.rollback-catalog-[0-9a-f-]+\.json$/;

export const ALLOWED_IMAGE_TYPES = {
  jpg: "image/jpeg",
  png: "image/png",
  webp: "image/webp",
  gif: "image/gif",
  avif: "image/avif",
};

const EXT_BY_MIME = {
  "image/jpeg": "jpg",
  "image/jpg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
  "image/gif": "gif",
  "image/avif": "avif",
};

const UUID_SRC = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
const ORIGINAL_MEDIA_RE = new RegExp(`^${UUID_SRC}\\.(jpg|jpeg|png|webp|gif|avif)$`);
const VARIANT_MEDIA_RE = new RegExp(`^(${UUID_SRC})-(sm|md|lg)\\.webp$`);
const MEDIA_FILENAME_RE = new RegExp(
  `^${UUID_SRC}(?:\\.(?:jpg|jpeg|png|webp|gif|avif)|-(?:sm|md|lg)\\.webp)$`,
);
export const CATALOG_VERSION = 1;
const MEDIA_MIME = {
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  png: "image/png",
  webp: "image/webp",
  gif: "image/gif",
  avif: "image/avif",
};

const GATEWAY_SCHEMA_VERSION = 1;

function contentTypeFor(name) {
  const ext = String(name || "").split(".").pop().toLowerCase();
  return MEDIA_MIME[ext] || "application/octet-stream";
}

export class StorageError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

export function emptyCatalog() {
  return { version: CATALOG_VERSION, updatedAt: Date.now(), works: [], collections: [] };
}

export function isMediaFilename(name) {
  return typeof name === "string" && MEDIA_FILENAME_RE.test(name);
}

export function isOriginalMediaFilename(name) {
  return typeof name === "string" && ORIGINAL_MEDIA_RE.test(name);
}

export function isVariantMediaFilename(name) {
  return typeof name === "string" && VARIANT_MEDIA_RE.test(name);
}

export function variantTierOf(name) {
  if (typeof name !== "string") return null;
  const match = VARIANT_MEDIA_RE.exec(name);
  return match ? match[2] : null;
}

export function baseMediaName(file) {
  return String(file || "").replace(/\.[^.]+$/, "");
}

export function expectedVariantName(originalFile, tier) {
  return `${baseMediaName(originalFile)}-${tier}.webp`;
}

/* ------------------------------------------------------------------ */
/* Image sniffing (magic bytes + intrinsic dimensions)                */
/* ------------------------------------------------------------------ */

function pngInfo(buf) {
  if (buf.length < 24) return null;
  const sig = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  for (let i = 0; i < sig.length; i += 1) if (buf[i] !== sig[i]) return null;
  return { ext: "png", mime: "image/png", width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
}

function gifInfo(buf) {
  if (buf.length < 10) return null;
  const head = buf.toString("ascii", 0, 6);
  if (head !== "GIF87a" && head !== "GIF89a") return null;
  return { ext: "gif", mime: "image/gif", width: buf.readUInt16LE(6), height: buf.readUInt16LE(8) };
}

function jpegInfo(buf) {
  if (buf.length < 4 || buf[0] !== 0xff || buf[1] !== 0xd8 || buf[2] !== 0xff) return null;
  let offset = 2;
  let width = 0;
  let height = 0;
  while (offset + 3 < buf.length) {
    if (buf[offset] !== 0xff) break;
    let marker = buf[offset + 1];
    while (marker === 0xff && offset + 2 < buf.length) {
      offset += 1;
      marker = buf[offset + 1];
    }
    offset += 2;
    if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue;
    if (marker === 0xd9 || marker === 0xda) break;
    if (offset + 2 > buf.length) break;
    const length = buf.readUInt16BE(offset);
    if (length < 2) break;
    // SOF0..SOF3, SOF5..SOF7, SOF9..SOF11, SOF13..SOF15 hold frame dimensions.
    const isSof =
      (marker >= 0xc0 && marker <= 0xc3) ||
      (marker >= 0xc5 && marker <= 0xc7) ||
      (marker >= 0xc9 && marker <= 0xcb) ||
      (marker >= 0xcd && marker <= 0xcf);
    if (isSof && offset + 7 <= buf.length) {
      height = buf.readUInt16BE(offset + 3);
      width = buf.readUInt16BE(offset + 5);
      break;
    }
    offset += length;
  }
  return { ext: "jpg", mime: "image/jpeg", width, height };
}

function webpInfo(buf) {
  if (buf.length < 16) return null;
  if (buf.toString("ascii", 0, 4) !== "RIFF" || buf.toString("ascii", 8, 12) !== "WEBP") return null;
  const chunk = buf.toString("ascii", 12, 16);
  let width = 0;
  let height = 0;
  if (chunk === "VP8X" && buf.length >= 30) {
    width = 1 + (buf[24] | (buf[25] << 8) | (buf[26] << 16));
    height = 1 + (buf[27] | (buf[28] << 8) | (buf[29] << 16));
  } else if (chunk === "VP8 " && buf.length >= 30) {
    if (buf[23] === 0x9d && buf[24] === 0x01 && buf[25] === 0x2a) {
      width = buf.readUInt16LE(26) & 0x3fff;
      height = buf.readUInt16LE(28) & 0x3fff;
    }
  } else if (chunk === "VP8L" && buf.length >= 25 && buf[20] === 0x2f) {
    const bits = buf.readUInt32LE(21);
    width = (bits & 0x3fff) + 1;
    height = ((bits >> 14) & 0x3fff) + 1;
  }
  return { ext: "webp", mime: "image/webp", width, height };
}

function avifInfo(buf) {
  if (buf.length < 16) return null;
  if (buf.toString("ascii", 4, 8) !== "ftyp") return null;
  const brand = buf.toString("ascii", 8, 12);
  if (brand !== "avif" && brand !== "avis" && brand !== "mif1" && brand !== "msf1") return null;
  return { ext: "avif", mime: "image/avif", width: 0, height: 0 };
}

/*
 * Returns { ext, mime, width, height } when the buffer is a supported raster
 * image, otherwise null. SVG and anything unrecognised are rejected.
 */
export function sniffImage(buf) {
  if (!Buffer.isBuffer(buf) || buf.length === 0) return null;
  const info = pngInfo(buf) ?? jpegInfo(buf) ?? gifInfo(buf) ?? webpInfo(buf) ?? avifInfo(buf);
  if (!info) return null;
  return info;
}

/* ------------------------------------------------------------------ */
/* Storage instance                                                   */
/* ------------------------------------------------------------------ */

export function createStorage(storageDir, options = {}) {
  const objectStore = options && options.objectStore ? options.objectStore : null;
  const usesObjectStore = Boolean(objectStore);
  const root = path.resolve(storageDir);
  const mediaDir = path.join(root, "media");
  const catalogPath = path.join(root, "catalog.json");
  const restoreUploadDir = path.join(root, ".restore-uploads");
  const restoreMarkerPath = path.join(root, RESTORE_MARKER_FILE);

  let state = null;
  let lastRecovery = { interrupted: false };
  let recoveryDone = false;
  let queue = Promise.resolve();
  // Gateway (shortlink) state persisted under gateway.json in the same dir.
  let gatewayState = null;

  function gatewayPath() {
    return path.join(root, GATEWAY_FILE);
  }

  function gatewayDefaults() {
    return {
      version: GATEWAY_SCHEMA_VERSION,
      links: [],
      settings: { ...DEFAULT_GATEWAY_SETTINGS },
      updatedAt: Date.now(),
    };
  }

  async function persistGatewayState() {
    if (!gatewayState) return;
    await fs.mkdir(root, { recursive: true });
    await atomicWriteJson(gatewayPath(), {
      version: GATEWAY_SCHEMA_VERSION,
      links: gatewayState.links,
      settings: gatewayState.settings,
      updatedAt: gatewayState.updatedAt,
    });
  }

  async function loadGatewayState() {
    if (gatewayState) return gatewayState;
    let raw = null;
    try {
      raw = JSON.parse(await fs.readFile(gatewayPath(), "utf8"));
    } catch (err) {
      if (err && err.code !== "ENOENT") {
        throw new StorageError(500, "gateway_corrupt", "gateway.json could not be parsed");
      }
    }
    const settings = { ...DEFAULT_GATEWAY_SETTINGS };
    if (raw && typeof raw.settings === "object" && raw.settings) {
      for (const key of GATEWAY_SETTING_KEYS) {
        if (typeof raw.settings[key] === "string") settings[key] = raw.settings[key];
      }
    }
    const links = Array.isArray(raw && raw.links)
      ? raw.links.map(normalizeGatewayLink).filter((link) => link !== null)
      : [];
    gatewayState = {
      version: GATEWAY_SCHEMA_VERSION,
      links,
      settings,
      updatedAt: Date.now(),
    };
    if (!raw) {
      await persistGatewayState();
    }
    return gatewayState;
  }

  function normalizeGatewayLink(raw) {
    if (!raw || typeof raw !== "object") return null;
    const slug = typeof raw.slug === "string" ? raw.slug.trim().toLowerCase() : "";
    if (!isUsableGatewaySlug(slug)) return null;
    let destination;
    try {
      destination = normalizeDestinationUrl(raw.destination_url);
    } catch {
      return null;
    }
    if (!destination) return null;
    const clickCount = Number.isInteger(raw.click_count) && raw.click_count >= 0 ? raw.click_count : 0;
    const isActive = raw.is_active !== false;
    let vip = null;
    if (raw.vip_direct_url !== null && raw.vip_direct_url !== undefined && raw.vip_direct_url !== "") {
      vip = normalizeDestinationUrl(raw.vip_direct_url);
    }
    const link = {
      slug,
      destination_url: destination,
      target_label: typeof raw.target_label === "string" ? raw.target_label.trim().slice(0, 40) : "",
      click_count: clickCount,
      is_active: isActive,
      created_at: Number.isInteger(raw.created_at) ? raw.created_at : Date.now(),
    };
    if (vip !== null) link.vip_direct_url = vip;
    return link;
  }

  function gatewayMutate(fn) {
    return enqueue(async () => {
      await loadGatewayState();
      const draft = structuredClone(gatewayState);
      const result = await fn(draft);
      gatewayState = draft;
      await persistGatewayState();
      return result;
    });
  }

  async function listGatewayLinks() {
    await loadGatewayState();
    return [...gatewayState.links].sort((a, b) => b.created_at - a.created_at || a.slug.localeCompare(b.slug));
  }

  async function getGatewayLink(slug) {
    await loadGatewayState();
    return gatewayState.links.find((link) => link.slug === slug) || null;
  }

  async function insertGatewayLink(link) {
    return gatewayMutate((draft) => {
      const normalized = normalizeGatewayLink(link);
      if (!normalized) throw new StorageError(400, "invalid_link", "Data tautan tidak valid");
      if (draft.links.some((existing) => existing.slug === normalized.slug)) {
        throw new StorageError(409, "slug_taken", `Slug '${normalized.slug}' sudah dipakai`);
      }
      draft.links.push(normalized);
      return normalized;
    });
  }

  async function updateGatewayLink(slug, patch) {
    return gatewayMutate((draft) => {
      const link = draft.links.find((existing) => existing.slug === slug);
      if (!link) throw new StorageError(404, "link_not_found", "Tautan tidak ditemukan");
      if (patch && typeof patch === "object") {
        if (patch.destination_url !== undefined) {
          const destination = normalizeDestinationUrl(patch.destination_url);
          if (!destination) throw new StorageError(400, "invalid_field", "destination_url harus berupa URL http(s) yang valid");
          link.destination_url = destination;
        }
        if (patch.target_label !== undefined) {
          if (typeof patch.target_label !== "string") throw new StorageError(400, "invalid_field", "target_label harus berupa teks");
          link.target_label = patch.target_label.trim().slice(0, 40);
        }
        if (patch.is_active !== undefined) {
          if (typeof patch.is_active !== "boolean") throw new StorageError(400, "invalid_field", "is_active harus boolean");
          link.is_active = patch.is_active;
        }
        if (patch.vip_direct_url !== undefined) {
          if (patch.vip_direct_url === null || patch.vip_direct_url === "") {
            link.vip_direct_url = null;
          } else {
            const vip = normalizeDestinationUrl(patch.vip_direct_url);
            if (!vip) throw new StorageError(400, "invalid_field", "vip_direct_url harus berupa URL http(s) yang valid atau kosong");
            link.vip_direct_url = vip;
          }
        }
        if (patch.click_count !== undefined) {
          if (!Number.isInteger(patch.click_count) || patch.click_count < 0) {
            throw new StorageError(400, "invalid_field", "click_count harus bilangan bulat non-negatif");
          }
          link.click_count = patch.click_count;
        }
      }
      return { ...link };
    });
  }

  async function deleteGatewayLink(slug) {
    return gatewayMutate((draft) => {
      const index = draft.links.findIndex((existing) => existing.slug === slug);
      if (index === -1) throw new StorageError(404, "link_not_found", "Tautan tidak ditemukan");
      draft.links.splice(index, 1);
      return { ok: true, slug };
    });
  }

  async function incrementGatewayLinkClick(slug) {
    return gatewayMutate((draft) => {
      const link = draft.links.find((existing) => existing.slug === slug);
      if (!link) throw new StorageError(404, "link_not_found", "Tautan tidak ditemukan");
      link.click_count += 1;
      return { ...link };
    });
  }

  async function listGatewaySettings() {
    await loadGatewayState();
    return { ...gatewayState.settings };
  }

  async function setGatewaySettings(patch) {
    if (!patch || typeof patch !== "object" || Array.isArray(patch)) {
      throw new StorageError(400, "invalid_body", "JSON object body required");
    }
    return gatewayMutate((draft) => {
      for (const key of GATEWAY_SETTING_KEYS) {
        if (Object.prototype.hasOwnProperty.call(patch, key) && typeof patch[key] === "string") {
          draft.settings[key] = patch[key];
        }
      }
      return { ...draft.settings };
    });
  }

  async function atomicWriteJson(targetPath, value) {
    const tmp = `${targetPath}.${process.pid}.${randomUUID()}.tmp`;
    await fs.writeFile(tmp, `${JSON.stringify(value, null, 2)}\n`, "utf8");
    await fs.rename(tmp, targetPath);
  }

  function normalizeLoaded(raw) {
    const base = emptyCatalog();
    if (!raw || typeof raw !== "object") return base;
    return {
      version: CATALOG_VERSION,
      updatedAt: typeof raw.updatedAt === "number" ? raw.updatedAt : Date.now(),
      works: Array.isArray(raw.works) ? raw.works : [],
      collections: Array.isArray(raw.collections) ? raw.collections : [],
    };
  }

  /*
   * A restore swaps media/ and catalog.json with renames. If the process dies
   * mid-swap, the marker file stays behind along with `.rollback-*` leftovers.
   * Put the previous media/catalog back (when the rollback copy exists and the
   * live catalog is missing) and report what happened so the server can log
   * and surface it instead of silently starting from a half-restored archive.
   */
  async function recoverInterruptedRestore() {
    let markerRaw = null;
    try {
      markerRaw = await fs.readFile(restoreMarkerPath, "utf8");
    } catch (err) {
      if (err && err.code === "ENOENT") return { interrupted: false };
      return { interrupted: false };
    }
    let marker = null;
    try {
      marker = JSON.parse(markerRaw);
    } catch {
      marker = null;
    }
    const token = marker && typeof marker.token === "string" ? marker.token : "";
    const oldMedia = token ? path.join(root, `.rollback-media-${token}`) : "";
    const oldCatalog = token ? path.join(root, `.rollback-catalog-${token}.json`) : "";

    const exists = async (target) => {
      try {
        await fs.access(target);
        return true;
      } catch {
        return false;
      }
    };

    let rolledBack = false;
    try {
      const liveCatalog = await exists(catalogPath);
      const liveMedia = await exists(mediaDir);
      const backupCatalog = oldCatalog ? await exists(oldCatalog) : false;
      const backupMedia = oldMedia ? await exists(oldMedia) : false;
      if (!liveCatalog && backupCatalog) {
        await fs.rename(oldCatalog, catalogPath);
        rolledBack = true;
      }
      if (!liveMedia && backupMedia) {
        await fs.rename(oldMedia, mediaDir);
        rolledBack = true;
      }
    } catch {
      /* best-effort recovery; the marker is removed so boot is not blocked */
    }

    await fs.unlink(restoreMarkerPath).catch(() => undefined);
    return {
      interrupted: true,
      rolledBack,
      startedAt: marker && marker.startedAt ? marker.startedAt : null,
      catalogPresent: await exists(catalogPath),
    };
  }

  async function cleanupStaleFiles(current) {
    // Best-effort cleanup of leftover temp files, staging dirs and orphaned
    // media (files no longer referenced by any work photo, including variants).
    // Never blocks startup on errors.
    const referenced = new Set();
    for (const work of current.works || []) {
      for (const photo of work.photos || []) {
        if (!photo) continue;
        if (typeof photo.file === "string") referenced.add(photo.file);
        const variants = photo.variants;
        if (variants && typeof variants === "object") {
          for (const tier of VARIANT_TIERS) {
            const variant = variants[tier];
            if (variant && typeof variant.file === "string") referenced.add(variant.file);
          }
        }
      }
    }
    try {
      const rootEntries = await fs.readdir(root, { withFileTypes: true });
      for (const entry of rootEntries) {
        const name = entry.name;
        const full = path.join(root, name);
        if (/^catalog\.json\..*\.tmp$/.test(name)) {
          await fs.unlink(full).catch(() => undefined);
        } else if (/^\.restore-staging-[0-9a-f-]+$/.test(name) && entry.isDirectory()) {
          await fs.rm(full, { recursive: true, force: true }).catch(() => undefined);
        } else if (ROLLBACK_MEDIA_RE.test(name) && entry.isDirectory()) {
          await fs.rm(full, { recursive: true, force: true }).catch(() => undefined);
        } else if (ROLLBACK_CATALOG_RE.test(name)) {
          await fs.unlink(full).catch(() => undefined);
        }
      }
      try {
        const uploadEntries = await fs.readdir(restoreUploadDir);
        for (const name of uploadEntries) {
          if (/^upload-[0-9a-f-]+\.zip$/.test(name)) {
            await fs.unlink(path.join(restoreUploadDir, name)).catch(() => undefined);
          }
        }
      } catch {
        /* restore temp dir may not exist yet */
      }
    } catch {
      /* ignore */
    }
    let entries;
    try {
      entries = await fs.readdir(mediaDir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (!entry.isFile()) continue;
      const name = entry.name;
      if (name.startsWith(".upload-") && name.endsWith(".tmp")) {
        await fs.unlink(path.join(mediaDir, name)).catch(() => undefined);
      } else if (MEDIA_FILENAME_RE.test(name) && !referenced.has(name)) {
        await fs.unlink(path.join(mediaDir, name)).catch(() => undefined);
      }
    }
  }

  async function init() {
    await fs.mkdir(mediaDir, { recursive: true });
    await fs.mkdir(restoreUploadDir, { recursive: true });
    // Recover BEFORE creating a fresh catalog: an empty catalog would
    // otherwise mask a half-finished restore from the previous run.
    if (!recoveryDone) {
      lastRecovery = await recoverInterruptedRestore();
      recoveryDone = true;
    }
    try {
      await fs.access(catalogPath);
    } catch {
      await atomicWriteJson(catalogPath, emptyCatalog());
    }
  }

  async function load() {
    await init();
    try {
      const raw = await fs.readFile(catalogPath, "utf8");
      state = normalizeLoaded(JSON.parse(raw));
    } catch (err) {
      if (err && err.code === "ENOENT") {
        state = emptyCatalog();
        await atomicWriteJson(catalogPath, state);
      } else {
        throw err;
      }
    }
    await cleanupStaleFiles(state);
    return state;
  }

  async function getState() {
    if (!state) await load();
    return state;
  }

  function enqueue(task) {
    const run = queue.then(task);
    queue = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  /*
   * Run `fn(draft)` exclusively. The draft is a structured clone, so a throw
   * leaves the in-memory catalog untouched. On success the draft is persisted
   * atomically before becoming the new in-memory state.
   */
  function mutate(fn) {
    return enqueue(async () => {
      const current = await getState();
      const draft = structuredClone(current);
      const result = await fn(draft);
      draft.updatedAt = Date.now();
      await atomicWriteJson(catalogPath, draft);
      state = draft;
      return result;
    });
  }

  async function writeMediaFile(name, buffer) {
    if (!MEDIA_FILENAME_RE.test(name)) throw new StorageError(400, "invalid_field", "Invalid media filename");
    if (objectStore) {
      await objectStore.put(`media/${name}`, buffer, {
        contentType: contentTypeFor(name),
        cacheControl: "public, max-age=31536000, immutable",
      });
      return;
    }
    const tmp = path.join(mediaDir, `.upload-${randomUUID()}.tmp`);
    const dest = path.join(mediaDir, name);
    try {
      await fs.writeFile(tmp, buffer);
      await fs.rename(tmp, dest);
    } catch (err) {
      await fs.unlink(tmp).catch(() => undefined);
      throw err;
    }
  }

  /*
   * Save one already-validated image original and generate its WebP variants.
   * Sharp failures never break the upload: the original is stored and whatever
   * variants succeeded are recorded.
   */
  async function saveMedia(buffer, info) {
    const file = `${randomUUID()}.${info.ext}`;
    await writeMediaFile(file, buffer);

    let width = info.width || undefined;
    let height = info.height || undefined;
    const bytes = buffer.length;
    const variants = {};
    let dominantColor;

    let processed = null;
    try {
      processed = await processImage(buffer, { width: info.width, height: info.height });
    } catch (err) {
      console.warn(`[coswaifus] image optimization failed for ${file}: ${err && err.message ? err.message : err}`);
    }

    if (processed) {
      if (processed.width) width = processed.width;
      if (processed.height) height = processed.height;
      if (processed.dominantColor) dominantColor = processed.dominantColor;
      const base = baseMediaName(file);
      for (const tier of VARIANT_TIERS) {
        const variant = processed.variants?.[tier];
        if (!variant) continue;
        const variantFile = `${base}-${tier}.webp`;
        try {
          await writeMediaFile(variantFile, variant.buffer);
          variants[tier] = {
            file: variantFile,
            width: variant.width,
            height: variant.height,
            bytes: variant.bytes,
          };
        } catch (err) {
          console.warn(`[coswaifus] could not store ${tier} variant for ${file}: ${err && err.message ? err.message : err}`);
        }
      }
      if (processed.errors?.length) {
        console.warn(`[coswaifus] image optimization partial for ${file}: ${processed.errors.join("; ")}`);
      }
    }

    return {
      file,
      width,
      height,
      bytes,
      variants,
      ...(dominantColor ? { dominantColor } : {}),
    };
  }

  /* Resolve a stored media filename safely, or null when it is not ours. */
  function resolveMedia(file) {
    if (!isMediaFilename(file)) return null;
    const resolved = path.resolve(mediaDir, file);
    if (path.dirname(resolved) !== path.resolve(mediaDir)) return null;
    return resolved;
  }

  async function deleteMedia(file) {
    if (!isMediaFilename(file)) return;
    if (objectStore) {
      await objectStore.delete(`media/${file}`);
      return;
    }
    const resolved = resolveMedia(file);
    if (!resolved) return;
    try {
      await fs.unlink(resolved);
    } catch (err) {
      if (!err || err.code !== "ENOENT") throw err;
    }
  }

  /* Read a stored media file into memory (local disk or object store). */
  async function readMedia(file) {
    if (!isMediaFilename(file)) return null;
    if (objectStore) {
      try {
        const object = await objectStore.get(`media/${file}`);
        return object && object.body && object.body.length > 0 ? object.body : null;
      } catch {
        return null;
      }
    }
    const resolved = resolveMedia(file);
    if (!resolved) return null;
    try {
      return await fs.readFile(resolved);
    } catch {
      return null;
    }
  }

  /* Whether a stored media file exists (local disk or object store). */
  async function mediaExists(file) {
    if (!isMediaFilename(file)) return false;
    if (objectStore) {
      try {
        return await objectStore.exists(`media/${file}`);
      } catch {
        return false;
      }
    }
    const resolved = resolveMedia(file);
    if (!resolved) return false;
    try {
      const stat = await fs.stat(resolved);
      return stat.isFile();
    } catch {
      return false;
    }
  }

  /* Delete a photo's original plus every recorded variant. */
  async function deletePhotoMedia(photo) {
    if (!photo || typeof photo !== "object") return;
    const names = new Set();
    if (typeof photo.file === "string") names.add(photo.file);
    const variants = photo.variants;
    if (variants && typeof variants === "object") {
      for (const tier of VARIANT_TIERS) {
        const variant = variants[tier];
        if (variant && typeof variant.file === "string") names.add(variant.file);
      }
    }
    await Promise.all([...names].map((name) => deleteMedia(name).catch(() => undefined)));
  }

  async function declaredVariantsExist(variants) {
    for (const tier of VARIANT_TIERS) {
      const variant = variants[tier];
      if (!variant) continue;
      if (!variant || typeof variant.file !== "string" || !isVariantMediaFilename(variant.file)) return false;
      if (!(await mediaExists(variant.file))) return false;
    }
    return true;
  }

  /*
   * Backfill / repair variants for photos that lack them (older catalogs,
   * restored backups without variants, or missing variant files). Safe to run
   * when there are no photos. Failures are counted, never thrown.
   */
  async function ensureVariants() {
    const summary = { checked: 0, processed: 0, failed: 0, variants: 0 };
    let snapshot;
    try {
      snapshot = await getState();
    } catch {
      return summary;
    }

    const candidates = [];
    const seen = new Set();
    for (const work of snapshot.works || []) {
      for (const photo of work.photos || []) {
        if (!photo || typeof photo.file !== "string") continue;
        if (seen.has(photo.file)) continue;
        seen.add(photo.file);
        candidates.push(photo);
      }
    }

    for (const photo of candidates) {
      summary.checked += 1;
      let needsProcessing = false;
      const currentVariants =
        photo.variants && typeof photo.variants === "object" && !Array.isArray(photo.variants)
          ? photo.variants
          : null;
      if (!currentVariants) {
        needsProcessing = true;
      } else if (!(await declaredVariantsExist(currentVariants))) {
        needsProcessing = true;
      }
      if (!needsProcessing) continue;

      const buffer = await readMedia(photo.file);
      if (!buffer) {
        summary.failed += 1;
        continue;
      }

      let processed;
      try {
        processed = await processImage(buffer, { width: photo.width, height: photo.height });
      } catch (err) {
        summary.failed += 1;
        console.warn(`[coswaifus] variant backfill failed for ${photo.file}: ${err && err.message ? err.message : err}`);
        continue;
      }

      const base = baseMediaName(photo.file);
      const newVariants = {};
      for (const tier of VARIANT_TIERS) {
        const variant = processed.variants?.[tier];
        if (!variant) continue;
        const variantFile = `${base}-${tier}.webp`;
        try {
          await writeMediaFile(variantFile, variant.buffer);
          newVariants[tier] = {
            file: variantFile,
            width: variant.width,
            height: variant.height,
            bytes: variant.bytes,
          };
        } catch (err) {
          console.warn(`[coswaifus] variant backfill could not store ${tier} for ${photo.file}: ${err && err.message ? err.message : err}`);
        }
      }

      let updated = false;
      try {
        await mutate((draft) => {
          for (const work of draft.works || []) {
            for (const candidate of work.photos || []) {
              if (!candidate || candidate.file !== photo.file) continue;
              if (processed.width) candidate.width = processed.width;
              if (processed.height) candidate.height = processed.height;
              candidate.bytes = buffer.length;
              candidate.variants = newVariants;
              if (processed.dominantColor) candidate.dominantColor = processed.dominantColor;
              updated = true;
            }
          }
        });
      } catch (err) {
        console.warn(`[coswaifus] variant backfill could not update catalog for ${photo.file}: ${err && err.message ? err.message : err}`);
      }

      if (!updated) {
        for (const variant of Object.values(newVariants)) {
          await deleteMedia(variant.file).catch(() => undefined);
        }
        continue;
      }
      summary.processed += 1;
      summary.variants += Object.keys(newVariants).length;
      if (processed.errors?.length && Object.keys(newVariants).length === 0) summary.failed += 1;
    }

    return summary;
  }

  /*
   * Atomically-ish replace media/ + catalog.json from a validated staging dir
   * under the storage root. Old files are kept as rollback copies until the
   * new catalog loads successfully.
   */
  function collectPhotoMediaNames(catalog) {
    const names = new Set();
    for (const work of (catalog && catalog.works) || []) {
      for (const photo of work.photos || []) {
        if (!photo) continue;
        if (typeof photo.file === "string") names.add(photo.file);
        const variants = photo.variants;
        if (variants && typeof variants === "object") {
          for (const tier of VARIANT_TIERS) {
            const variant = variants[tier];
            if (variant && typeof variant.file === "string") names.add(variant.file);
          }
        }
      }
    }
    return names;
  }

  /*
   * Object-store restore: upload every staged media file to the bucket, then
   * atomically swap catalog.json and drop objects no longer referenced.
   * Staged filenames are UUID-based, so new uploads never overwrite old
   * objects; a failure before the catalog swap removes only what this call
   * uploaded and leaves the previous catalog + media untouched.
   */
  async function replaceWithStagingRemote(resolvedStaging) {
    const newMediaDir = path.join(resolvedStaging, "media");
    const newCatalogPath = path.join(resolvedStaging, "catalog.json");
    let next;
    let stagedNames;
    try {
      const raw = await fs.readFile(newCatalogPath, "utf8");
      next = normalizeLoaded(JSON.parse(raw));
      stagedNames = (await fs.readdir(newMediaDir, { withFileTypes: true }))
        .filter((entry) => entry.isFile() && isMediaFilename(entry.name))
        .map((entry) => entry.name);
    } catch {
      throw new StorageError(400, "invalid_backup", "Invalid restore staging directory");
    }

    const previous = state;
    const previousNames = previous ? collectPhotoMediaNames(previous) : new Set();
    const uploaded = [];
    try {
      for (const name of stagedNames) {
        const buffer = await fs.readFile(path.join(newMediaDir, name));
        await writeMediaFile(name, buffer);
        uploaded.push(name);
      }
      await atomicWriteJson(catalogPath, next);
    } catch {
      const orphaned = uploaded.filter((name) => !previousNames.has(name));
      await Promise.all(orphaned.map((name) => deleteMedia(name).catch(() => undefined)));
      throw new StorageError(500, "restore_failed", "Could not replace storage; previous data restored");
    }

    state = next;
    if (previous) {
      const keep = collectPhotoMediaNames(next);
      const stale = [...previousNames].filter((name) => !keep.has(name));
      await Promise.all(stale.map((name) => deleteMedia(name).catch(() => undefined)));
    }
    return state;
  }

  function replaceWithStaging(stagingDir) {
    const resolvedStaging = path.resolve(stagingDir);
    return enqueue(async () => {
      if (path.dirname(resolvedStaging) !== root) {
        throw new StorageError(400, "invalid_backup", "Invalid restore staging directory");
      }
      if (objectStore) return replaceWithStagingRemote(resolvedStaging);
      const token = randomUUID();
      const oldMedia = path.join(root, `.rollback-media-${token}`);
      const oldCatalog = path.join(root, `.rollback-catalog-${token}.json`);
      const newMedia = path.join(resolvedStaging, "media");
      const newCatalog = path.join(resolvedStaging, "catalog.json");

      let movedOldMedia = false;
      let movedOldCatalog = false;
      let installedMedia = false;
      let installedCatalog = false;

      await fs
        .writeFile(
          restoreMarkerPath,
          `${JSON.stringify({ token, startedAt: new Date().toISOString(), staging: path.basename(resolvedStaging) })}\n`,
          "utf8",
        )
        .catch(() => undefined);

      try {
        await fs.rename(mediaDir, oldMedia);
        movedOldMedia = true;
        await fs.rename(catalogPath, oldCatalog);
        movedOldCatalog = true;
        await fs.rename(newMedia, mediaDir);
        installedMedia = true;
        await fs.rename(newCatalog, catalogPath);
        installedCatalog = true;
        const raw = await fs.readFile(catalogPath, "utf8");
        const next = normalizeLoaded(JSON.parse(raw));
        state = next;
      } catch (err) {
        try {
          if (installedCatalog) await fs.unlink(catalogPath).catch(() => undefined);
          if (installedMedia) await fs.rm(mediaDir, { recursive: true, force: true }).catch(() => undefined);
          if (movedOldCatalog) await fs.rename(oldCatalog, catalogPath).catch(() => undefined);
          if (movedOldMedia) await fs.rename(oldMedia, mediaDir).catch(() => undefined);
        } catch {
          /* best-effort rollback */
        }
        await fs.unlink(restoreMarkerPath).catch(() => undefined);
        throw new StorageError(500, "restore_failed", "Could not replace storage; previous data restored");
      }

      await fs.rm(oldMedia, { recursive: true, force: true }).catch(() => undefined);
      await fs.unlink(oldCatalog).catch(() => undefined);
      await fs.unlink(restoreMarkerPath).catch(() => undefined);
      return state;
    });
  }

  /*
   * Inventory of stored media names -> { size, etag, lastModified }.
   * Remote mode lists the bucket under the configured prefix; local mode
   * returns null (callers stat files themselves).
   */
  async function listMedia() {
    if (!objectStore) return null;
    const out = new Map();
    const prefix = objectStore.config.prefix ? `${objectStore.config.prefix}/` : "";
    const objects = await objectStore.list("media/");
    for (const object of objects) {
      const fullKey = object.key || "";
      if (prefix && !fullKey.startsWith(prefix)) continue;
      const name = fullKey.slice(prefix.length).replace(/^media\//, "");
      if (!isMediaFilename(name)) continue;
      out.set(name, {
        size: object.size,
        etag: object.etag,
        lastModified: object.lastModified,
      });
    }
    return out;
  }

  return {
    root,
    mediaDir,
    catalogPath,
    restoreUploadDir,
    init,
    load,
    getState,
    mutate,
    getSettings: listGatewaySettings,
    setSettings: setGatewaySettings,
    listLinks: listGatewayLinks,
    getLink: getGatewayLink,
    insertLink: insertGatewayLink,
    updateLink: updateGatewayLink,
    deleteLink: deleteGatewayLink,
    incrementLinkClick: incrementGatewayLinkClick,
    saveMedia,
    resolveMedia,
    readMedia,
    mediaExists,
    listMedia,
    usesObjectStore,
    deleteMedia,
    deletePhotoMedia,
    ensureVariants,
    replaceWithStaging,
    lastRecovery() {
      return lastRecovery;
    },
    getAllowedMime(mime) {
      return EXT_BY_MIME[String(mime || "").toLowerCase()] ?? null;
    },
  };
}

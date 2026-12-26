/*
 * Umbra Archive storage layer.
 *
 * Owns everything that touches UMBRA_STORAGE_DIR:
 *
 *   catalog.json   persisted { version, updatedAt, works, collections }
 *   media/         uploaded image files (generated names only)
 *
 * All catalog mutations go through a single promise queue and are persisted
 * atomically (write temp file in the same directory, then rename), so
 * concurrent requests cannot corrupt catalog.json.
 */
import { promises as fs } from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";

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

const MEDIA_FILENAME_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(jpg|jpeg|png|webp|gif|avif)$/i;
const CATALOG_VERSION = 1;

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

export function createStorage(storageDir) {
  const root = path.resolve(storageDir);
  const mediaDir = path.join(root, "media");
  const catalogPath = path.join(root, "catalog.json");

  let state = null;
  let queue = Promise.resolve();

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

  async function cleanupStaleFiles(current) {
    // Best-effort cleanup of leftover temp files and orphaned media (files no
    // longer referenced by any work photo). Never blocks startup on errors.
    const referenced = new Set();
    for (const work of current.works || []) {
      for (const photo of work.photos || []) {
        if (photo && typeof photo.file === "string") referenced.add(photo.file);
      }
    }
    try {
      const rootEntries = await fs.readdir(root);
      for (const name of rootEntries) {
        if (/^catalog\.json\..*\.tmp$/.test(name)) {
          await fs.unlink(path.join(root, name)).catch(() => undefined);
        }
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

  /*
   * Run `fn(draft)` exclusively. The draft is a structured clone, so a throw
   * leaves the in-memory catalog untouched. On success the draft is persisted
   * atomically before becoming the new in-memory state.
   */
  function mutate(fn) {
    const run = queue.then(async () => {
      const current = await getState();
      const draft = structuredClone(current);
      const result = await fn(draft);
      draft.updatedAt = Date.now();
      await atomicWriteJson(catalogPath, draft);
      state = draft;
      return result;
    });
    queue = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  /* Save one already-validated image; returns { file, width, height }. */
  async function saveMedia(buffer, info) {
    const file = `${randomUUID()}.${info.ext}`;
    const tmp = path.join(mediaDir, `.upload-${randomUUID()}.tmp`);
    const dest = path.join(mediaDir, file);
    try {
      await fs.writeFile(tmp, buffer);
      await fs.rename(tmp, dest);
    } catch (err) {
      await fs.unlink(tmp).catch(() => undefined);
      throw err;
    }
    return { file, width: info.width || undefined, height: info.height || undefined };
  }

  /* Resolve a stored media filename safely, or null when it is not ours. */
  function resolveMedia(file) {
    if (typeof file !== "string" || !MEDIA_FILENAME_RE.test(file)) return null;
    const resolved = path.resolve(mediaDir, file);
    if (path.dirname(resolved) !== path.resolve(mediaDir)) return null;
    return resolved;
  }

  async function deleteMedia(file) {
    const resolved = resolveMedia(file);
    if (!resolved) return;
    try {
      await fs.unlink(resolved);
    } catch (err) {
      if (!err || err.code !== "ENOENT") throw err;
    }
  }

  return {
    root,
    mediaDir,
    catalogPath,
    init,
    load,
    getState,
    mutate,
    saveMedia,
    resolveMedia,
    deleteMedia,
    getAllowedMime(mime) {
      return EXT_BY_MIME[String(mime || "").toLowerCase()] ?? null;
    },
  };
}

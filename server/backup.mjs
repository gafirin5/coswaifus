/*
 * Backup archive validation + staging for POST /api/restore.
 *
 * A valid backup ZIP may contain only:
 *   catalog.json
 *   media/<generated-original-name>.<ext>
 *   media/<generated-original-name>-{sm|md|lg}.webp
 *
 * Every entry name is validated against the generated filename grammars, so
 * path traversal / zip-slip entries are rejected before anything is written.
 * Files are extracted only into a fresh staging dir under the storage root.
 */
import { promises as fs, createWriteStream } from "node:fs";
import path from "node:path";
import { randomBytes } from "node:crypto";
import AdmZip from "adm-zip";
import { ZipArchive } from "archiver";
import { VARIANT_TIERS } from "./images.mjs";
import {
  expectedVariantName,
  isMediaFilename,
  isOriginalMediaFilename,
  isVariantMediaFilename,
} from "./storage.mjs";

export class BackupError extends Error {
  constructor(status, code, message) {
    super(message);
    this.name = "BackupError";
    this.status = status;
    this.code = code;
  }
}

const TIERS = new Set(["innocent", "lewd", "sinful"]);
const SLUG_RE = /^[a-z0-9][a-z0-9-]{0,79}$/;
const WORK_ID_RE = /^[a-z0-9][a-z0-9-]{0,99}$/;
const PHOTO_ID_RE = /^[a-z0-9][a-z0-9-]{0,79}$/;
const COLOR_RE = /^#[0-9a-f]{6}$/i;

const MAX_ENTRIES = 20000;
const MAX_UNCOMPRESSED_BYTES = 1024 * 1024 * 1024;
const MAX_CATALOG_BYTES = 50 * 1024 * 1024;

function invalid(message) {
  throw new BackupError(400, "invalid_backup", message);
}

function isPlainObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function text(value, where, { min = 0, max = 5000 } = {}) {
  if (typeof value !== "string") invalid(`${where} must be a string`);
  if (value.length < min || value.length > max) invalid(`${where} has an invalid length`);
  return value;
}

function optionalNumber(value, where, { min = 0, max = Number.MAX_SAFE_INTEGER, integer = false } = {}) {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "number" || !Number.isFinite(value)) invalid(`${where} must be a number`);
  if (value < min || value > max) invalid(`${where} is out of range`);
  if (integer && !Number.isInteger(value)) invalid(`${where} must be an integer`);
  return value;
}

function normalizeTags(value, where) {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) invalid(`${where} must be an array of strings`);
  if (value.length > 40) invalid(`${where} accepts at most 40 tags`);
  const out = [];
  for (const raw of value) {
    if (typeof raw !== "string") invalid(`${where} must be an array of strings`);
    const tag = raw.trim().replace(/^#+/, "").toLowerCase();
    if (!tag) continue;
    if (tag.length > 40) invalid(`${where} entries must be 40 characters or fewer`);
    if (!out.includes(tag)) out.push(tag);
  }
  return out;
}

function normalizeVariants(raw, file, where, mediaNames) {
  if (raw === undefined) return { variants: undefined, hasMissing: false };
  if (!isPlainObject(raw)) invalid(`${where}.variants must be an object`);
  const variants = {};
  let hasMissing = false;
  let hasDeclared = false;

  for (const tier of VARIANT_TIERS) {
    const value = raw[tier];
    if (value === undefined || value === null) continue;
    hasDeclared = true;
    if (!isPlainObject(value)) invalid(`${where}.variants.${tier} must be an object`);
    if (typeof value.file !== "string" || !isVariantMediaFilename(value.file)) {
      invalid(`${where}.variants.${tier}.file is not a valid variant filename`);
    }
    if (value.file !== expectedVariantName(file, tier)) {
      invalid(`${where}.variants.${tier}.file does not match its original photo`);
    }
    const width = optionalNumber(value.width, `${where}.variants.${tier}.width`, { min: 1, integer: true });
    const height = optionalNumber(value.height, `${where}.variants.${tier}.height`, { min: 1, integer: true });
    const bytes = optionalNumber(value.bytes, `${where}.variants.${tier}.bytes`, { min: 0, integer: true });
    if (width === undefined || height === undefined) {
      invalid(`${where}.variants.${tier} must include width and height`);
    }
    if (!mediaNames.has(value.file)) {
      hasMissing = true;
      continue;
    }
    const entry = { file: value.file, width, height };
    if (bytes !== undefined) entry.bytes = bytes;
    variants[tier] = entry;
  }

  if (!hasDeclared) return { variants: variants, hasMissing: false };
  if (hasMissing) return { variants: undefined, hasMissing: true };
  return { variants, hasMissing: false };
}

function normalizePhoto(raw, index, where, mediaNames) {
  if (!isPlainObject(raw)) invalid(`${where} must be an object`);
  if (typeof raw.id !== "string" || !PHOTO_ID_RE.test(raw.id)) invalid(`${where}.id is invalid`);
  if (typeof raw.file !== "string" || !isOriginalMediaFilename(raw.file)) {
    invalid(`${where}.file is not a valid original media filename`);
  }
  if (!mediaNames.has(raw.file)) {
    invalid(`Backup is missing media file '${raw.file}' referenced by catalog.json`);
  }

  const photo = {
    id: raw.id,
    file: raw.file,
    addedAt: optionalNumber(raw.addedAt, `${where}.addedAt`) ?? Date.now(),
    order: optionalNumber(raw.order, `${where}.order`, { integer: true }) ?? index,
  };

  if (raw.originalName !== undefined && raw.originalName !== null) {
    if (typeof raw.originalName !== "string") invalid(`${where}.originalName must be a string`);
    const cleaned = raw.originalName.replace(/[\u0000-\u001f\u007f]/g, "").trim().slice(0, 120);
    if (cleaned) photo.originalName = cleaned;
  }
  const width = optionalNumber(raw.width, `${where}.width`, { min: 0, max: 100000, integer: true });
  const height = optionalNumber(raw.height, `${where}.height`, { min: 0, max: 100000, integer: true });
  if (width) photo.width = width;
  if (height) photo.height = height;
  const bytes = optionalNumber(raw.bytes, `${where}.bytes`, { min: 0, integer: true });
  if (bytes !== undefined) photo.bytes = bytes;
  if (raw.dominantColor !== undefined && raw.dominantColor !== null) {
    if (typeof raw.dominantColor !== "string" || !COLOR_RE.test(raw.dominantColor)) {
      invalid(`${where}.dominantColor must be a #rrggbb color`);
    }
    photo.dominantColor = raw.dominantColor.toLowerCase();
  }

  const { variants } = normalizeVariants(raw.variants, raw.file, where, mediaNames);
  if (variants !== undefined) photo.variants = variants;

  return photo;
}

function normalizeWork(raw, index, mediaNames) {
  const where = `works[${index}]`;
  if (!isPlainObject(raw)) invalid(`${where} must be an object`);
  if (typeof raw.id !== "string" || !WORK_ID_RE.test(raw.id)) invalid(`${where}.id is invalid`);
  const title = text(raw.title, `${where}.title`, { min: 1, max: 160 });
  const creator = text(raw.creator, `${where}.creator`, { min: 1, max: 100 });
  if (typeof raw.tier !== "string" || !TIERS.has(raw.tier)) invalid(`${where}.tier is invalid`);
  if (raw.photos !== undefined && !Array.isArray(raw.photos)) invalid(`${where}.photos must be an array`);

  const photos = (raw.photos ?? []).map((photo, photoIndex) =>
    normalizePhoto(photo, photoIndex, `${where}.photos[${photoIndex}]`, mediaNames),
  );
  const photoIds = new Set();
  for (const photo of photos) {
    if (photoIds.has(photo.id)) invalid(`${where} contains duplicate photo id '${photo.id}'`);
    photoIds.add(photo.id);
  }

  let character = "";
  if (raw.character !== undefined && raw.character !== null && raw.character !== "") {
    if (typeof raw.character !== "string") invalid(`${where}.character must be a string`);
    character = raw.character.trim();
    if (character.length > 120) invalid(`${where}.character must be 120 characters or fewer`);
  }

  const work = {
    id: raw.id,
    title,
    creator,
    ...(character ? { character } : {}),
    tier: raw.tier,
    description: raw.description === undefined || raw.description === null ? "" : text(raw.description, `${where}.description`, { max: 5000 }),
    tags: normalizeTags(raw.tags, `${where}.tags`),
    collectionSlug: null,
    views: optionalNumber(raw.views, `${where}.views`, { min: 0, max: 1_000_000_000, integer: true }) ?? 0,
    addedAt: optionalNumber(raw.addedAt, `${where}.addedAt`) ?? Date.now(),
    updatedAt: optionalNumber(raw.updatedAt, `${where}.updatedAt`) ?? optionalNumber(raw.addedAt, `${where}.addedAt`) ?? Date.now(),
    photos,
    coverPhotoId: null,
  };

  if (raw.collectionSlug !== undefined && raw.collectionSlug !== null && raw.collectionSlug !== "") {
    if (typeof raw.collectionSlug !== "string" || !SLUG_RE.test(raw.collectionSlug)) {
      invalid(`${where}.collectionSlug is invalid`);
    }
    work.collectionSlug = raw.collectionSlug;
  }
  if (raw.coverPhotoId !== undefined && raw.coverPhotoId !== null) {
    if (typeof raw.coverPhotoId !== "string" || !PHOTO_ID_RE.test(raw.coverPhotoId)) {
      invalid(`${where}.coverPhotoId is invalid`);
    }
    if (photoIds.has(raw.coverPhotoId)) work.coverPhotoId = raw.coverPhotoId;
  }
  return work;
}

function normalizeCollection(raw, index) {
  const where = `collections[${index}]`;
  if (!isPlainObject(raw)) invalid(`${where} must be an object`);
  if (typeof raw.slug !== "string" || !SLUG_RE.test(raw.slug)) invalid(`${where}.slug is invalid`);
  const title = text(raw.title, `${where}.title`, { min: 1, max: 160 });
  const creator = text(raw.creator, `${where}.creator`, { min: 1, max: 100 });
  if (raw.tiers !== undefined && raw.tiers !== null && !Array.isArray(raw.tiers)) {
    invalid(`${where}.tiers must be an array`);
  }
  const tiers = [];
  for (const tier of raw.tiers ?? []) {
    if (typeof tier !== "string" || !TIERS.has(tier)) invalid(`${where}.tiers contains an invalid tier`);
    if (!tiers.includes(tier)) tiers.push(tier);
  }
  let coverPhotoId = null;
  if (raw.coverPhotoId !== undefined && raw.coverPhotoId !== null) {
    if (typeof raw.coverPhotoId !== "string" || !PHOTO_ID_RE.test(raw.coverPhotoId)) {
      invalid(`${where}.coverPhotoId is invalid`);
    }
    coverPhotoId = raw.coverPhotoId;
  }
  return {
    slug: raw.slug,
    title,
    creator,
    tiers,
    description: raw.description === undefined || raw.description === null ? "" : text(raw.description, `${where}.description`, { max: 5000 }),
    tags: normalizeTags(raw.tags, `${where}.tags`),
    coverPhotoId,
    addedAt: optionalNumber(raw.addedAt, `${where}.addedAt`) ?? Date.now(),
    updatedAt: optionalNumber(raw.updatedAt, `${where}.updatedAt`) ?? optionalNumber(raw.addedAt, `${where}.addedAt`) ?? Date.now(),
  };
}

export function normalizeBackupCatalog(raw, mediaNames) {
  if (!isPlainObject(raw)) invalid("catalog.json must contain a JSON object");
  if (!Array.isArray(raw.works)) invalid("catalog.json must contain a works array");
  if (!Array.isArray(raw.collections)) invalid("catalog.json must contain a collections array");
  if (raw.works.length > 100000 || raw.collections.length > 100000) invalid("catalog.json contains too many entries");

  const works = raw.works.map((work, index) => normalizeWork(work, index, mediaNames));
  const workIds = new Set();
  for (const work of works) {
    if (workIds.has(work.id)) invalid(`catalog.json contains duplicate work id '${work.id}'`);
    workIds.add(work.id);
  }

  const collections = raw.collections.map((c, index) => normalizeCollection(c, index));
  const slugs = new Set();
  const knownSlugs = new Set();
  for (const collection of collections) {
    if (slugs.has(collection.slug)) invalid(`catalog.json contains duplicate collection slug '${collection.slug}'`);
    slugs.add(collection.slug);
    knownSlugs.add(collection.slug);
  }
  for (const work of works) {
    if (work.collectionSlug && !knownSlugs.has(work.collectionSlug)) work.collectionSlug = null;
  }

  return {
    version: 1,
    updatedAt:
      typeof raw.updatedAt === "number" && Number.isFinite(raw.updatedAt) ? raw.updatedAt : Date.now(),
    works,
    collections,
  };
}

function collectReferencedMedia(catalog) {
  const originals = new Set();
  const variants = new Set();
  let photos = 0;
  for (const work of catalog.works) {
    for (const photo of work.photos) {
      photos += 1;
      originals.add(photo.file);
      if (photo.variants) {
        for (const tier of VARIANT_TIERS) {
          const variant = photo.variants[tier];
          if (variant && typeof variant.file === "string") variants.add(variant.file);
        }
      }
    }
  }
  return { originals, variants, photos };
}

async function hasZipMagic(zipPath) {
  let handle;
  try {
    handle = await fs.open(zipPath, "r");
    const head = Buffer.alloc(4);
    const { bytesRead } = await handle.read(head, 0, 4, 0);
    if (bytesRead < 4) return false;
    return (
      (head[0] === 0x50 && head[1] === 0x4b && head[2] === 0x03 && head[3] === 0x04) ||
      (head[0] === 0x50 && head[1] === 0x4b && head[2] === 0x05 && head[3] === 0x06) ||
      (head[0] === 0x50 && head[1] === 0x4b && head[2] === 0x07 && head[3] === 0x08)
    );
  } catch {
    return false;
  } finally {
    if (handle) await handle.close().catch(() => undefined);
  }
}

/*
 * Validate a downloaded backup ZIP and extract the files referenced by the
 * catalog into `stagingDir` (`stagingDir/catalog.json` + `stagingDir/media/*`).
 *
 * Returns summary counts before any live storage swap.
 */
export async function stageBackupArchive({ zipPath, stagingDir }) {
  if (!(await hasZipMagic(zipPath))) invalid("Backup must be a valid ZIP archive");

  let zip;
  try {
    zip = new AdmZip(zipPath);
  } catch {
    invalid("Backup must be a valid ZIP archive");
  }

  let entries;
  try {
    entries = zip.getEntries();
  } catch {
    invalid("Backup archive is corrupt or unreadable");
  }
  if (!Array.isArray(entries)) invalid("Backup archive is corrupt or unreadable");
  if (entries.length === 0) invalid("Backup archive is empty");
  if (entries.length > MAX_ENTRIES) invalid(`Backup archive contains too many entries (max ${MAX_ENTRIES})`);

  const mediaEntries = new Map();
  let catalogEntry = null;
  let declaredUncompressed = 0;

  for (const entry of entries) {
    const name = entry.entryName;
    if (typeof name !== "string" || name.length === 0) invalid("Backup archive contains an invalid entry name");
    if (
      name.includes("\\") ||
      name.includes("\u0000") ||
      name.startsWith("/") ||
      name.split("/").includes("..")
    ) {
      invalid(`Backup archive contains an unsafe entry path: ${name}`);
    }
    if (entry.isDirectory) {
      if (name === "media/" || name === "media") continue;
      invalid(`Backup archive contains an unexpected directory: ${name}`);
    }

    if (name === "catalog.json") {
      if (catalogEntry) invalid("Backup archive contains duplicate catalog.json entries");
      catalogEntry = entry;
    } else if (name.startsWith("media/")) {
      const base = name.slice("media/".length);
      if (!base || base.includes("/") || !isMediaFilename(base)) {
        invalid(`Backup archive contains an unexpected entry: ${name}`);
      }
      if (mediaEntries.has(base)) invalid(`Backup archive contains duplicate media entry: ${name}`);
      mediaEntries.set(base, entry);
    } else {
      invalid(`Backup archive contains an unexpected entry: ${name}`);
    }

    const size = Number(entry.header && entry.header.size);
    if (!Number.isFinite(size) || size < 0) invalid("Backup archive contains an entry with an invalid size");
    declaredUncompressed += size;
    if (declaredUncompressed > MAX_UNCOMPRESSED_BYTES) {
      throw new BackupError(413, "backup_too_large", "Backup archive expands beyond the 1 GB restore limit");
    }
  }

  if (!catalogEntry) invalid("Backup archive is missing catalog.json");
  const catalogDeclaredSize = Number(catalogEntry.header && catalogEntry.header.size);
  if (Number.isFinite(catalogDeclaredSize) && catalogDeclaredSize > MAX_CATALOG_BYTES) {
    invalid("Backup catalog.json is too large");
  }

  let catalogBuffer;
  try {
    catalogBuffer = catalogEntry.getData();
  } catch {
    invalid("Backup catalog.json is corrupt");
  }
  if (!catalogBuffer || catalogBuffer.length === 0) invalid("Backup catalog.json is empty");
  if (catalogBuffer.length > MAX_CATALOG_BYTES) invalid("Backup catalog.json is too large");

  let rawCatalog;
  try {
    rawCatalog = JSON.parse(catalogBuffer.toString("utf8").replace(/^\uFEFF/, ""));
  } catch {
    invalid("Backup catalog.json is not valid JSON");
  }

  const catalog = normalizeBackupCatalog(rawCatalog, new Set(mediaEntries.keys()));
  const referenced = collectReferencedMedia(catalog);

  const stagingMedia = path.join(stagingDir, "media");
  await fs.mkdir(stagingMedia, { recursive: true });
  await fs.writeFile(path.join(stagingDir, "catalog.json"), `${JSON.stringify(catalog, null, 2)}\n`, "utf8");

  let extractedBytes = 0;
  for (const name of referenced.originals) {
    const entry = mediaEntries.get(name);
    if (!entry) invalid(`Backup is missing media file '${name}' referenced by catalog.json`);
    let data;
    try {
      data = entry.getData();
    } catch {
      invalid(`Backup archive entry media/${name} is corrupt`);
    }
    if (!data || data.length === 0) invalid(`Backup archive entry media/${name} is empty`);
    extractedBytes += data.length;
    if (extractedBytes > MAX_UNCOMPRESSED_BYTES) {
      throw new BackupError(413, "backup_too_large", "Backup archive expands beyond the 1 GB restore limit");
    }
    const target = path.join(stagingMedia, name);
    if (path.dirname(target) !== path.resolve(stagingMedia)) invalid("Unsafe media path");
    await fs.writeFile(target, data, { flag: "wx" });
  }

  let variantFiles = 0;
  for (const name of referenced.variants) {
    if (!isVariantMediaFilename(name)) invalid(`Backup contains an invalid variant filename '${name}'`);
    const entry = mediaEntries.get(name);
    if (!entry) continue;
    let data;
    try {
      data = entry.getData();
    } catch {
      invalid(`Backup archive entry media/${name} is corrupt`);
    }
    if (!data || data.length === 0) invalid(`Backup archive entry media/${name} is empty`);
    extractedBytes += data.length;
    if (extractedBytes > MAX_UNCOMPRESSED_BYTES) {
      throw new BackupError(413, "backup_too_large", "Backup archive expands beyond the 1 GB restore limit");
    }
    const target = path.join(stagingMedia, name);
    if (path.dirname(target) !== path.resolve(stagingMedia)) invalid("Unsafe media path");
    await fs.writeFile(target, data, { flag: "wx" });
    variantFiles += 1;
  }

  return {
    catalog,
    counts: {
      works: catalog.works.length,
      collections: catalog.collections.length,
      photos: referenced.photos,
      media: referenced.originals.size,
      variants: variantFiles,
    },
  };
}

/*
 * Backup ZIP builder shared by GET /api/backup (streamed to the client) and
 * the scheduled snapshot writer (written to a file). The ZIP layout is
 * exactly what stageBackupArchive() accepts: catalog.json + media/<originals
 * and recorded variants>. Only files referenced by the catalog are included,
 * so the backups directory can never be picked up recursively.
 *
 * Returns { files, filename, timestamp }; `files` maps entry name -> absolute
 * path. Media names are re-validated and missing files are skipped with a
 * warning instead of failing the whole backup.
 */
export async function collectBackupFiles({ state, storage, onWarn }) {
  const warn = typeof onWarn === "function" ? onWarn : () => undefined;
  const files = new Map();
  const remoteInventory = typeof storage.listMedia === "function" ? await storage.listMedia().catch(() => null) : null;
  for (const work of (state && state.works) || []) {
    for (const photo of work.photos || []) {
      if (!photo) continue;
      const names = [photo.file];
      if (photo.variants && typeof photo.variants === "object") {
        for (const tier of VARIANT_TIERS) {
          const variant = photo.variants[tier];
          if (variant && typeof variant.file === "string") names.push(variant.file);
        }
      }
      for (const name of names) {
        if (!name || files.has(name)) continue;
        if (remoteInventory) {
          if (!isMediaFilename(name)) {
            warn(`backup skipping invalid media name '${name}'`);
            continue;
          }
          const object = remoteInventory.get(name);
          if (object) files.set(name, { remote: true, size: object.size, etag: object.etag });
          else warn(`backup skipping missing media '${name}'`);
          continue;
        }
        const resolved = storage.resolveMedia(name);
        if (!resolved) {
          warn(`backup skipping invalid media name '${name}'`);
          continue;
        }
        try {
          const stat = await fs.stat(resolved);
          if (stat.isFile()) files.set(name, resolved);
          else warn(`backup skipping non-file media '${name}'`);
        } catch {
          warn(`backup skipping missing media '${name}'`);
        }
      }
    }
  }
  const timestamp = backupTimestamp(new Date());
  return { state, files, filename: `coswaifus-backup-${timestamp}.zip`, timestamp };
}

export function backupTimestamp(date = new Date()) {
  return date.toISOString().replace(/[-:]/g, "").replace(/\.\d{3}Z$/, "Z");
}

function appendAndWait(archive, source, data) {
  return new Promise((resolve, reject) => {
    let settled = false;
    const cleanup = () => {
      archive.removeListener("entry", onEntry);
      archive.removeListener("error", onError);
    };
    const onEntry = (entry) => {
      if (!entry || entry.name !== data.name) return;
      cleanup();
      settled = true;
      resolve();
    };
    const onError = (err) => {
      if (settled) return;
      cleanup();
      settled = true;
      reject(err);
    };
    archive.on("entry", onEntry);
    archive.on("error", onError);
    archive.append(source, data);
  });
}

/*
 * Append catalog.json + every collected media file to a ZipArchive stream.
 * Local files are streamed from disk; object-store entries are fetched one at
 * a time through `storage.readMedia` so memory stays bounded.
 */
export async function appendBackupEntries(archive, { state, files, storage }) {
  archive.append(`${JSON.stringify(state, null, 2)}\n`, { name: "catalog.json" });
  for (const [name, source] of files) {
    if (typeof source === "string") {
      archive.file(source, { name: `media/${name}` });
      continue;
    }
    if (source && source.remote) {
      const buffer = storage ? await storage.readMedia(name) : null;
      if (!buffer) continue;
      await appendAndWait(archive, buffer, { name: `media/${name}` });
    }
  }
}

/*
 * Write a backup ZIP to `outPath` atomically: stream into a sibling temp file,
 * verify it landed, then rename into place. The archive is built from the
 * in-memory catalog state and the files it references; on any failure the
 * temp file is removed and nothing is left behind.
 */
export async function writeBackupArchive({ outPath, state, files, tmpPath, storage }) {
  const dir = path.dirname(outPath);
  const tmp = tmpPath || path.join(dir, `.${path.basename(outPath)}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`);
  await fs.mkdir(dir, { recursive: true });
  try {
    await new Promise((resolve, reject) => {
      let settled = false;
      const finish = (err) => {
        if (settled) return;
        settled = true;
        if (err) reject(err);
        else resolve();
      };
      let output;
      try {
        output = createWriteStream(tmp, { flags: "wx" });
      } catch (err) {
        finish(err);
        return;
      }
      output.on("error", finish);
      output.on("close", () => finish());
      const archive = new ZipArchive({ zlib: { level: 6 } });
      archive.on("warning", (err) => {
        if (err && err.code === "ENOENT") return;
        finish(err);
      });
      archive.on("error", finish);
      archive.pipe(output);
      appendBackupEntries(archive, { state, files, storage })
        .then(() => archive.finalize())
        .catch(finish);
    });
    const stat = await fs.stat(tmp);
    if (!stat.isFile() || stat.size === 0) throw new Error("Backup archive is empty");
    await fs.rename(tmp, outPath);
    return { bytes: stat.size };
  } catch (err) {
    await fs.unlink(tmp).catch(() => undefined);
    throw err;
  }
}

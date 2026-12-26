/*
 * Umbra Archive backend.
 *
 * One Express process serves:
 *   - /api/*    JSON API (multipart uploads on POST /api/works/:id/photos)
 *   - /media/*  uploaded images from UMBRA_STORAGE_DIR/media
 *   - /*        built SPA from dist/ (production), with history fallback
 *
 * Env:
 *   PORT                 listen port (default 5173)
 *   UMBRA_STORAGE_DIR    catalog + media directory (default ./storage)
 *   UMBRA_ADMIN_TOKEN    optional bearer token guarding POST/PATCH/DELETE
 *   UMBRA_MAX_FILE_MB    per-file upload limit (default 25)
 *   UMBRA_DIST_DIR       built SPA directory (default ./dist)
 */
import express from "express";
import multer from "multer";
import path from "node:path";
import { promises as fs } from "node:fs";
import { randomBytes, createHash, timingSafeEqual } from "node:crypto";
import { createStorage, sniffImage } from "./storage.mjs";

const ROOT = process.cwd();
const PORT = Number(process.env.PORT || 5173);
const STORAGE_DIR = path.resolve(ROOT, process.env.UMBRA_STORAGE_DIR || "storage");
const DIST_DIR = path.resolve(ROOT, process.env.UMBRA_DIST_DIR || "dist");
const ADMIN_TOKEN = (process.env.UMBRA_ADMIN_TOKEN || "").trim();
const parsedMaxFileMb = Number(process.env.UMBRA_MAX_FILE_MB ?? 25);
const MAX_FILE_MB = Number.isFinite(parsedMaxFileMb) && parsedMaxFileMb > 0 ? parsedMaxFileMb : 25;
const MAX_FILE_BYTES = MAX_FILE_MB * 1024 * 1024;
const MAX_FILES_PER_UPLOAD = 40;
const TIERS = ["innocent", "lewd", "sinful"];
const SLUG_RE = /^[a-z0-9][a-z0-9-]{0,79}$/;
const ID_RE = /^[a-z0-9][a-z0-9-]{0,99}$/;
const PHOTO_ID_RE = /^[a-z0-9][a-z0-9-]{0,79}$/;
const EXT_MIME = { jpg: "image/jpeg", jpeg: "image/jpeg", png: "image/png", webp: "image/webp", gif: "image/gif", avif: "image/avif" };

const storage = createStorage(STORAGE_DIR);
await storage.init();
await storage.load();

/* ------------------------------------------------------------------ */
/* Errors + helpers                                                   */
/* ------------------------------------------------------------------ */

class ApiError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

const ah = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

function slugify(text, fallback) {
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

function parseTags(value) {
  if (value === undefined) return undefined;
  if (value === null) return [];
  if (!Array.isArray(value)) throw new ApiError(400, "invalid_tags", "tags must be an array of strings");
  if (value.length > 40) throw new ApiError(400, "invalid_tags", "tags accepts at most 40 entries");
  const out = [];
  for (const raw of value) {
    if (typeof raw !== "string") throw new ApiError(400, "invalid_tags", "tags must be an array of strings");
    const tag = raw.trim().replace(/^#+/, "").toLowerCase();
    if (!tag) continue;
    if (tag.length > 40) throw new ApiError(400, "invalid_tags", "each tag must be 40 characters or fewer");
    if (!out.includes(tag)) out.push(tag);
  }
  return out;
}

function reqString(value, field, { min = 1, max = 200 } = {}) {
  if (typeof value !== "string") throw new ApiError(400, "invalid_field", `${field} is required and must be a string`);
  const trimmed = value.trim();
  if (trimmed.length < min || trimmed.length > max) {
    throw new ApiError(400, "invalid_field", `${field} must be ${min}-${max} characters`);
  }
  return trimmed;
}

function optDescription(value) {
  if (value === undefined) return undefined;
  if (value === null) return "";
  if (typeof value !== "string") throw new ApiError(400, "invalid_field", "description must be a string");
  if (value.length > 5000) throw new ApiError(400, "invalid_field", "description must be 5000 characters or fewer");
  return value;
}

function reqTier(value) {
  if (typeof value !== "string" || !TIERS.includes(value)) {
    throw new ApiError(400, "invalid_field", `tier must be one of: ${TIERS.join(", ")}`);
  }
  return value;
}

function optTiers(value) {
  if (value === undefined) return undefined;
  if (!Array.isArray(value)) throw new ApiError(400, "invalid_field", "tiers must be an array");
  const out = [];
  for (const t of value) {
    if (!TIERS.includes(t)) throw new ApiError(400, "invalid_field", `tiers entries must be one of: ${TIERS.join(", ")}`);
    if (!out.includes(t)) out.push(t);
  }
  return out;
}

function optViews(value) {
  if (value === undefined) return undefined;
  if (typeof value !== "number" || !Number.isInteger(value) || value < 0 || value > 1_000_000_000) {
    throw new ApiError(400, "invalid_field", "views must be a non-negative integer");
  }
  return value;
}

function optId(value, field) {
  if (value === undefined) return undefined;
  if (value === null || value === "") return null;
  if (typeof value !== "string" || !PHOTO_ID_RE.test(value)) {
    throw new ApiError(400, "invalid_field", `${field} must be a valid id or null`);
  }
  return value;
}

function assertCollectionExists(draft, slug) {
  if (slug === null || slug === undefined) return;
  if (!draft.collections.some((c) => c.slug === slug)) {
    throw new ApiError(400, "unknown_collection", `collection '${slug}' does not exist`);
  }
}

function safeOriginalName(name) {
  if (typeof name !== "string") return undefined;
  const base = name.split(/[\\/]/).pop() || "";
  // eslint-disable-next-line no-control-regex
  const cleaned = base.replace(/[\u0000-\u001f\u007f]/g, "").trim().slice(0, 120);
  return cleaned || undefined;
}

/* ------------------------------------------------------------------ */
/* Public projections + derived catalog                               */
/* ------------------------------------------------------------------ */

function sortedPhotos(work) {
  return [...(work.photos || [])].sort((a, b) => a.order - b.order);
}

function publicWork(work) {
  const photos = sortedPhotos(work);
  const coverPhoto = photos.find((p) => p.id === work.coverPhotoId);
  const out = {
    id: work.id,
    title: work.title,
    creator: work.creator,
    tier: work.tier,
    description: work.description ?? "",
    tags: Array.isArray(work.tags) ? work.tags : [],
    collectionSlug: work.collectionSlug ?? null,
    views: work.views ?? 0,
    addedAt: work.addedAt,
    updatedAt: work.updatedAt ?? work.addedAt,
    photos: photos.map((p) => ({
      id: p.id,
      file: p.file,
      ...(p.originalName ? { originalName: p.originalName } : {}),
      ...(p.width ? { width: p.width } : {}),
      ...(p.height ? { height: p.height } : {}),
      addedAt: p.addedAt,
      order: p.order,
      url: `/media/${p.file}`,
    })),
    coverPhotoId: work.coverPhotoId ?? null,
  };
  if (coverPhoto) out.cover = `/media/${coverPhoto.file}`;
  return out;
}

function publicCollection(c, works) {
  const members = works.filter((w) => w.collectionSlug === c.slug);
  return {
    slug: c.slug,
    title: c.title,
    creator: c.creator,
    tiers: Array.isArray(c.tiers) ? c.tiers : [],
    description: c.description ?? "",
    tags: Array.isArray(c.tags) ? c.tags : [],
    coverPhotoId: c.coverPhotoId ?? null,
    works: members.length,
    views: members.reduce((sum, w) => sum + (w.views || 0), 0),
    addedAt: c.addedAt,
    updatedAt: c.updatedAt ?? c.addedAt,
  };
}

function deriveCatalog(state) {
  const works = state.works.map(publicWork);
  const collections = state.collections.map((c) => publicCollection(c, works));

  const trending = [...works].sort((a, b) => b.views - a.views || b.addedAt - a.addedAt).slice(0, 10);
  const recentlyUpdated = [...works]
    .sort((a, b) => (b.updatedAt || b.addedAt) - (a.updatedAt || a.addedAt))
    .slice(0, 12);

  const creatorMap = new Map();
  for (const w of works) {
    const key = w.creator.toLowerCase();
    const existing = creatorMap.get(key) || {
      slug: slugify(w.creator, "creator"),
      name: w.creator,
      works: 0,
      views: 0,
    };
    existing.works += 1;
    existing.views += w.views || 0;
    creatorMap.set(key, existing);
  }
  const creators = [...creatorMap.values()].sort((a, b) => b.works - a.works || a.name.localeCompare(b.name));

  const tagCounts = new Map();
  for (const w of works) for (const tag of w.tags) tagCounts.set(tag, (tagCounts.get(tag) || 0) + 1);
  for (const c of collections) for (const tag of c.tags) tagCounts.set(tag, (tagCounts.get(tag) || 0) + 1);
  const popularTags = [...tagCounts.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, 20)
    .map(([tag]) => tag);

  return { works, collections, creators, trending, recentlyUpdated, popularTags };
}

/* ------------------------------------------------------------------ */
/* Auth                                                               */
/* ------------------------------------------------------------------ */

function tokenMatches(candidate) {
  // Hash both sides so timingSafeEqual always compares equal-length buffers
  // and the comparison does not leak the configured token's length.
  const a = createHash("sha256").update(String(candidate)).digest();
  const b = createHash("sha256").update(ADMIN_TOKEN).digest();
  return timingSafeEqual(a, b);
}

function requireAdmin(req, _res, next) {
  if (!ADMIN_TOKEN) return next();
  const header = req.get("authorization") || "";
  const bearer = header.toLowerCase().startsWith("bearer ") ? header.slice(7).trim() : "";
  const supplied = bearer || (req.get("x-admin-token") || "").trim();
  if (!supplied || !tokenMatches(supplied)) {
    return next(new ApiError(401, "unauthorized", "Admin token required"));
  }
  return next();
}

/* ------------------------------------------------------------------ */
/* Upload handling                                                    */
/* ------------------------------------------------------------------ */

const upload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: MAX_FILE_BYTES,
    files: MAX_FILES_PER_UPLOAD,
    fields: 20,
    fieldSize: 64 * 1024,
    parts: MAX_FILES_PER_UPLOAD + 24,
  },
  fileFilter(_req, file, cb) {
    const mime = String(file.mimetype || "").toLowerCase().trim();
    const generic = mime === "" || mime === "application/octet-stream";
    if (mime === "image/svg+xml" || (!generic && mime !== "image/jpg" && !Object.values(EXT_MIME).includes(mime))) {
      return cb(new ApiError(415, "unsupported_media_type", "Only jpg, png, webp, gif and avif images are allowed"));
    }
    return cb(null, true);
  },
});

function validateUploadedFiles(files) {
  if (!files || files.length === 0) {
    throw new ApiError(400, "no_files", "Attach at least one image in the multipart field 'photos'");
  }
  return files.map((file) => {
    const info = sniffImage(file.buffer);
    if (!info) {
      throw new ApiError(400, "invalid_image", `File '${file.originalname || "upload"}' is not a valid jpg, png, webp, gif or avif image`);
    }
    const declared = String(file.mimetype || "").toLowerCase();
    const normalizedDeclared = declared === "image/jpg" ? "image/jpeg" : declared;
    if (normalizedDeclared && normalizedDeclared !== "application/octet-stream" && normalizedDeclared !== info.mime) {
      throw new ApiError(400, "invalid_image", `File '${file.originalname || "upload"}' content does not match its declared type`);
    }
    return { file, info };
  });
}

/* ------------------------------------------------------------------ */
/* App                                                                */
/* ------------------------------------------------------------------ */

const app = express();
app.disable("x-powered-by");
app.use((_req, res, next) => {
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
  next();
});

const api = express.Router();
api.use(express.json({ limit: "1mb", strict: true }));
api.use((_req, res, next) => {
  res.setHeader("Cache-Control", "no-store");
  next();
});

api.get("/health", (_req, res) => {
  res.json({ ok: true });
});

api.get(
  "/catalog",
  ah(async (_req, res) => {
    res.json(deriveCatalog(await storage.getState()));
  }),
);

/* ---------------------------- works ------------------------------- */

api.get(
  "/works",
  ah(async (_req, res) => {
    const state = await storage.getState();
    res.json(state.works.map(publicWork));
  }),
);

api.get(
  "/works/:id",
  ah(async (req, res) => {
    const state = await storage.getState();
    const work = state.works.find((w) => w.id === req.params.id);
    if (!work) throw new ApiError(404, "work_not_found", "Work not found");
    res.json(publicWork(work));
  }),
);

api.post(
  "/works",
  requireAdmin,
  ah(async (req, res) => {
    const body = req.body ?? {};
    if (typeof body !== "object" || Array.isArray(body)) throw new ApiError(400, "invalid_body", "JSON object body required");

    const title = reqString(body.title, "title", { min: 1, max: 160 });
    const creator = reqString(body.creator, "creator", { min: 1, max: 100 });
    const tier = reqTier(body.tier);
    const description = optDescription(body.description) ?? "";
    const tags = parseTags(body.tags) ?? [];
    const views = optViews(body.views) ?? 0;

    let collectionSlug = null;
    if (body.collectionSlug !== undefined && body.collectionSlug !== null && body.collectionSlug !== "") {
      if (typeof body.collectionSlug !== "string" || !SLUG_RE.test(body.collectionSlug)) {
        throw new ApiError(400, "invalid_field", "collectionSlug must be a valid collection slug or null");
      }
      collectionSlug = body.collectionSlug;
    }
    if (body.coverPhotoId !== undefined && body.coverPhotoId !== null) {
      throw new ApiError(400, "unknown_photo", "coverPhotoId cannot reference a photo before upload");
    }

    const work = await storage.mutate((draft) => {
      assertCollectionExists(draft, collectionSlug);
      let id;
      do {
        id = `${slugify(title, "work")}-${randomBytes(3).toString("hex")}`;
      } while (draft.works.some((w) => w.id === id));
      const now = Date.now();
      const created = {
        id,
        title,
        creator,
        tier,
        description,
        tags,
        collectionSlug,
        views,
        addedAt: now,
        updatedAt: now,
        photos: [],
        coverPhotoId: null,
      };
      draft.works.push(created);
      return created;
    });

    res.status(201).json(publicWork(work));
  }),
);

api.patch(
  "/works/:id",
  requireAdmin,
  ah(async (req, res) => {
    const body = req.body ?? {};
    if (typeof body !== "object" || Array.isArray(body)) throw new ApiError(400, "invalid_body", "JSON object body required");

    const patch = {};
    if (body.title !== undefined) patch.title = reqString(body.title, "title", { min: 1, max: 160 });
    if (body.creator !== undefined) patch.creator = reqString(body.creator, "creator", { min: 1, max: 100 });
    if (body.tier !== undefined) patch.tier = reqTier(body.tier);
    if (body.description !== undefined) patch.description = optDescription(body.description);
    if (body.tags !== undefined) patch.tags = parseTags(body.tags);
    if (body.views !== undefined) patch.views = optViews(body.views);
    if (body.collectionSlug !== undefined) {
      if (body.collectionSlug === null || body.collectionSlug === "") patch.collectionSlug = null;
      else if (typeof body.collectionSlug === "string" && SLUG_RE.test(body.collectionSlug)) patch.collectionSlug = body.collectionSlug;
      else throw new ApiError(400, "invalid_field", "collectionSlug must be a valid collection slug or null");
    }
    if (body.coverPhotoId !== undefined) patch.coverPhotoId = optId(body.coverPhotoId, "coverPhotoId");

    const work = await storage.mutate((draft) => {
      const target = draft.works.find((w) => w.id === req.params.id);
      if (!target) throw new ApiError(404, "work_not_found", "Work not found");
      if (patch.collectionSlug !== undefined) assertCollectionExists(draft, patch.collectionSlug);
      if (patch.coverPhotoId !== undefined && patch.coverPhotoId !== null) {
        if (!(target.photos || []).some((p) => p.id === patch.coverPhotoId)) {
          throw new ApiError(400, "unknown_photo", "coverPhotoId does not belong to this work");
        }
      }
      Object.assign(target, patch);
      target.updatedAt = Date.now();
      return target;
    });

    res.json(publicWork(work));
  }),
);

api.delete(
  "/works/:id",
  requireAdmin,
  ah(async (req, res) => {
    const removed = await storage.mutate((draft) => {
      const index = draft.works.findIndex((w) => w.id === req.params.id);
      if (index === -1) throw new ApiError(404, "work_not_found", "Work not found");
      const [work] = draft.works.splice(index, 1);
      return work;
    });
    for (const photo of removed.photos || []) {
      await storage.deleteMedia(photo.file).catch(() => undefined);
    }
    res.json({ ok: true, id: removed.id });
  }),
);

/* ---------------------------- photos ------------------------------ */

api.post(
  "/works/:id/photos",
  requireAdmin,
  upload.array("photos", MAX_FILES_PER_UPLOAD),
  ah(async (req, res) => {
    const validated = validateUploadedFiles(req.files);
    // Fail fast if the work does not exist before writing any files.
    const current = await storage.getState();
    if (!current.works.some((w) => w.id === req.params.id)) {
      throw new ApiError(404, "work_not_found", "Work not found");
    }

    const written = [];
    try {
      const updated = await storage.mutate(async (draft) => {
        const target = draft.works.find((w) => w.id === req.params.id);
        if (!target) throw new ApiError(404, "work_not_found", "Work not found");
        target.photos = Array.isArray(target.photos) ? target.photos : [];
        let nextOrder = target.photos.reduce((max, p) => Math.max(max, p.order ?? -1), -1) + 1;
        for (const { file, info } of validated) {
          const saved = await storage.saveMedia(file.buffer, info);
          written.push(saved.file);
          const originalName = safeOriginalName(file.originalname);
          const photo = {
            id: randomBytes(8).toString("hex"),
            file: saved.file,
            ...(originalName ? { originalName } : {}),
            ...(saved.width ? { width: saved.width } : {}),
            ...(saved.height ? { height: saved.height } : {}),
            addedAt: Date.now(),
            order: nextOrder,
          };
          nextOrder += 1;
          target.photos.push(photo);
          if (!target.coverPhotoId) target.coverPhotoId = photo.id;
        }
        target.updatedAt = Date.now();
        return target;
      });
      res.status(201).json(publicWork(updated));
    } catch (err) {
      await Promise.all(written.map((file) => storage.deleteMedia(file).catch(() => undefined)));
      throw err;
    }
  }),
);

api.delete(
  "/works/:id/photos/:photoId",
  requireAdmin,
  ah(async (req, res) => {
    const removed = await storage.mutate((draft) => {
      const target = draft.works.find((w) => w.id === req.params.id);
      if (!target) throw new ApiError(404, "work_not_found", "Work not found");
      const photos = Array.isArray(target.photos) ? target.photos : [];
      const index = photos.findIndex((p) => p.id === req.params.photoId);
      if (index === -1) throw new ApiError(404, "photo_not_found", "Photo not found");
      const [photo] = photos.splice(index, 1);
      photos.sort((a, b) => a.order - b.order).forEach((p, i) => {
        p.order = i;
      });
      target.photos = photos;
      if (target.coverPhotoId === photo.id) {
        target.coverPhotoId = photos.length > 0 ? photos[0].id : null;
      }
      target.updatedAt = Date.now();
      return { photo, work: target };
    });
    await storage.deleteMedia(removed.photo.file).catch(() => undefined);
    res.json(publicWork(removed.work));
  }),
);

api.patch(
  "/works/:id/photos/order",
  requireAdmin,
  ah(async (req, res) => {
    const body = req.body ?? {};
    const photoIds = body.photoIds;
    if (!Array.isArray(photoIds) || photoIds.some((id) => typeof id !== "string")) {
      throw new ApiError(400, "invalid_field", "photoIds must be an array of photo ids");
    }
    if (new Set(photoIds).size !== photoIds.length) {
      throw new ApiError(400, "invalid_field", "photoIds must not contain duplicates");
    }

    const updated = await storage.mutate((draft) => {
      const target = draft.works.find((w) => w.id === req.params.id);
      if (!target) throw new ApiError(404, "work_not_found", "Work not found");
      const photos = Array.isArray(target.photos) ? target.photos : [];
      const existingIds = photos.map((p) => p.id);
      if (photoIds.length !== existingIds.length || photoIds.some((id) => !existingIds.includes(id))) {
        throw new ApiError(400, "invalid_photo_order", "photoIds must list every photo of this work exactly once");
      }
      photoIds.forEach((id, order) => {
        const photo = photos.find((p) => p.id === id);
        if (photo) photo.order = order;
      });
      target.updatedAt = Date.now();
      return target;
    });
    res.json(publicWork(updated));
  }),
);

/* -------------------------- collections --------------------------- */

api.get(
  "/collections",
  ah(async (_req, res) => {
    const state = await storage.getState();
    const works = state.works.map(publicWork);
    res.json(state.collections.map((c) => publicCollection(c, works)));
  }),
);

api.post(
  "/collections",
  requireAdmin,
  ah(async (req, res) => {
    const body = req.body ?? {};
    if (typeof body !== "object" || Array.isArray(body)) throw new ApiError(400, "invalid_body", "JSON object body required");
    const title = reqString(body.title, "title", { min: 1, max: 160 });
    const creator = reqString(body.creator, "creator", { min: 1, max: 100 });
    const tiers = optTiers(body.tiers) ?? [];
    const description = optDescription(body.description) ?? "";
    const tags = parseTags(body.tags) ?? [];
    let slug;
    if (body.slug !== undefined && body.slug !== null && body.slug !== "") {
      if (typeof body.slug !== "string" || !SLUG_RE.test(body.slug)) {
        throw new ApiError(400, "invalid_field", "slug must be lowercase letters, digits and dashes");
      }
      slug = body.slug;
    } else {
      slug = slugify(title, "collection");
    }
    const coverPhotoId = optId(body.coverPhotoId, "coverPhotoId") ?? null;

    const created = await storage.mutate((draft) => {
      if (draft.collections.some((c) => c.slug === slug)) {
        throw new ApiError(409, "slug_taken", `collection '${slug}' already exists`);
      }
      const now = Date.now();
      const collection = { slug, title, creator, tiers, description, tags, coverPhotoId, addedAt: now, updatedAt: now };
      draft.collections.push(collection);
      return collection;
    });

    const state = await storage.getState();
    res.status(201).json(publicCollection(created, state.works.map(publicWork)));
  }),
);

api.patch(
  "/collections/:slug",
  requireAdmin,
  ah(async (req, res) => {
    const body = req.body ?? {};
    if (typeof body !== "object" || Array.isArray(body)) throw new ApiError(400, "invalid_body", "JSON object body required");
    const patch = {};
    if (body.title !== undefined) patch.title = reqString(body.title, "title", { min: 1, max: 160 });
    if (body.creator !== undefined) patch.creator = reqString(body.creator, "creator", { min: 1, max: 100 });
    if (body.tiers !== undefined) patch.tiers = optTiers(body.tiers) ?? [];
    if (body.description !== undefined) patch.description = optDescription(body.description);
    if (body.tags !== undefined) patch.tags = parseTags(body.tags);
    if (body.coverPhotoId !== undefined) patch.coverPhotoId = optId(body.coverPhotoId, "coverPhotoId");

    const updated = await storage.mutate((draft) => {
      const target = draft.collections.find((c) => c.slug === req.params.slug);
      if (!target) throw new ApiError(404, "collection_not_found", "Collection not found");
      Object.assign(target, patch);
      target.updatedAt = Date.now();
      return target;
    });
    const state = await storage.getState();
    res.json(publicCollection(updated, state.works.map(publicWork)));
  }),
);

api.delete(
  "/collections/:slug",
  requireAdmin,
  ah(async (req, res) => {
    await storage.mutate((draft) => {
      const index = draft.collections.findIndex((c) => c.slug === req.params.slug);
      if (index === -1) throw new ApiError(404, "collection_not_found", "Collection not found");
      draft.collections.splice(index, 1);
      for (const work of draft.works) {
        if (work.collectionSlug === req.params.slug) {
          work.collectionSlug = null;
          work.updatedAt = Date.now();
        }
      }
    });
    res.json({ ok: true, slug: req.params.slug });
  }),
);

api.use((_req, res) => {
  res.status(404).json({ error: { code: "not_found", message: "API route not found" } });
});

app.use("/api", api);

/* ------------------------------ media ----------------------------- */

function mediaFileHandler(req, res, next) {
  const file = req.params.file;
  const resolved = storage.resolveMedia(file);
  if (!resolved) return next(new ApiError(404, "media_not_found", "Media not found"));
  const ext = file.split(".").pop().toLowerCase();
  res.setHeader("Content-Type", EXT_MIME[ext] || "application/octet-stream");
  res.setHeader("Cache-Control", "public, max-age=31536000, immutable");
  res.setHeader("Content-Disposition", "inline");
  return res.sendFile(resolved, { dotfiles: "deny" }, (err) => {
    if (!err) return;
    if (res.headersSent) return;
    if (err.code === "ENOENT" || err.status === 404) {
      next(new ApiError(404, "media_not_found", "Media not found"));
    } else {
      next(err);
    }
  });
}

app.get("/media/:file", mediaFileHandler);
app.head("/media/:file", mediaFileHandler);
app.use("/media", (_req, _res, next) => next(new ApiError(404, "media_not_found", "Media not found")));

/* ------------------------- static SPA (prod) ---------------------- */

let hasDist = false;
try {
  const stat = await fs.stat(path.join(DIST_DIR, "index.html"));
  hasDist = stat.isFile();
} catch {
  hasDist = false;
}

if (hasDist) {
  app.use(
    express.static(DIST_DIR, {
      index: false,
      setHeaders(res, filePath) {
        if (/[-.][A-Za-z0-9_-]{8,}\.[a-z0-9]+$/i.test(path.basename(filePath))) {
          res.setHeader("Cache-Control", "public, max-age=31536000, immutable");
        }
      },
    }),
  );
}

app.use((req, res, next) => {
  if (req.method !== "GET" && req.method !== "HEAD") return next();
  if (req.path === "/api" || req.path.startsWith("/api/")) return next();
  if (req.path === "/media" || req.path.startsWith("/media/")) return next();
  const lastSegment = req.path.split("/").pop() || "";
  if (lastSegment.includes(".")) return next();
  if (!hasDist) {
    return res
      .status(503)
      .type("text/plain")
      .send("Umbra Archive frontend is not built. Run `npm run build`, then start the server again.\n");
  }
  res.setHeader("Cache-Control", "no-cache");
  return res.sendFile(path.join(DIST_DIR, "index.html"));
});

app.use((req, _res, next) => next(new ApiError(404, "not_found", `No route for ${req.method} ${req.path}`)));

/* -------------------------- error handler ------------------------- */

// eslint-disable-next-line no-unused-vars
app.use((err, req, res, next) => {
  if (res.headersSent) return next(err);

  let status = 500;
  let code = "internal_error";
  let message = "Internal server error";

  if (err instanceof ApiError) {
    status = err.status;
    code = err.code;
    message = err.message;
  } else if (err instanceof multer.MulterError) {
    status = err.code === "LIMIT_FILE_SIZE" ? 413 : 400;
    code = err.code === "LIMIT_FILE_SIZE" ? "file_too_large" : "invalid_multipart";
    message =
      err.code === "LIMIT_FILE_SIZE"
        ? `Each file must be ${MAX_FILE_MB} MB or smaller`
        : err.code === "LIMIT_FILE_COUNT" || err.code === "LIMIT_PART_COUNT"
          ? `At most ${MAX_FILES_PER_UPLOAD} files per upload`
          : `Malformed multipart upload: ${err.message}`;
  } else if (
    err &&
    !err.status &&
    typeof err.message === "string" &&
    /multipart|boundary|unexpected end of form/i.test(err.message)
  ) {
    // Busboy surfaces malformed multipart bodies as plain Errors.
    status = 400;
    code = "invalid_multipart";
    message = "Malformed multipart upload";
  } else if (err && err.type === "entity.parse.failed") {
    status = 400;
    code = "malformed_json";
    message = "Request body is not valid JSON";
  } else if (err && err.type === "entity.too.large") {
    status = 413;
    code = "payload_too_large";
    message = "JSON request body must be 1 MB or smaller";
  } else if (err && err.status && err.status >= 400 && err.status < 500) {
    status = err.status;
    code = err.code && typeof err.code === "string" ? err.code.toLowerCase() : "bad_request";
    message = err.expose ? err.message : "Bad request";
  } else {
    console.error("[umbra] unhandled error:", err);
  }

  res.status(status).json({ error: { code, message } });
});

const server = app.listen(PORT, "0.0.0.0", () => {
  const mode = hasDist ? "API + SPA" : "API only (dist/ not built)";
  console.log(`[umbra] ${mode} listening on http://0.0.0.0:${PORT}`);
  console.log(`[umbra] storage: ${STORAGE_DIR}`);
  console.log(`[umbra] admin token: ${ADMIN_TOKEN ? "required for writes" : "not set (local-first writes open)"}`);
});

for (const signal of ["SIGINT", "SIGTERM"]) {
  process.on(signal, () => {
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 3000).unref();
  });
}

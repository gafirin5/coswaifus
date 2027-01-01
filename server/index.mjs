/*
 * Coswaifus Archive backend.
 *
 * One Express process serves:
 *   - /api/*    JSON API (multipart uploads on POST /api/works/:id/photos)
 *   - /media/*  uploaded images from COSWAIFUS_STORAGE_DIR/media (legacy UMBRA_STORAGE_DIR)
 *   - /*        built SPA from dist/ (production), with history fallback
 *
 * Env (canonical COSWAIFUS_* names; legacy UMBRA_* names keep working):
 *   PORT                    listen port (default 5173)
 *   COSWAIFUS_STORAGE_DIR   catalog + media directory (default ./storage)
 *   COSWAIFUS_ADMIN_PASSWORD admin password (recommended; min length not enforced)
 *   COSWAIFUS_ADMIN_TOKEN   legacy fallback for COSWAIFUS_ADMIN_PASSWORD (bearer/API use)
 *   COSWAIFUS_*             generate storage/admin-password.txt when neither is set
 *   COSWAIFUS_MAX_FILE_MB   per-file upload limit (default 25)
 *   COSWAIFUS_DIST_DIR      built SPA directory (default ./dist)
 *   COSWAIFUS_DATA_DRIVER   local (default) | supabase; supabase talks to a PostgREST endpoint via
 *                           COSWAIFUS_SUPABASE_URL and COSWAIFUS_SUPABASE_SERVICE_ROLE_KEY
 *                           (or <COSWAIFUS_STORAGE_DIR>/supabase.json)
 *   COSWAIFUS_BACKUP_*      automatic snapshot scheduler (see server/backup-scheduler.mjs)
 *   COSWAIFUS_STORAGE_DRIVER local (default) | r2 | s3; r2/s3 (or R2 or S3 creds,
 *                           or <storage>/r2.json) keeps originals + variants in an
 *                           object bucket and serves them from COSWAIFUS_R2_PUBLIC_URL / R2_PUBLIC_URL
 */
import express from "express";
import multer from "multer";
import path from "node:path";
import { promises as fs } from "node:fs";
import { randomBytes, randomUUID, createHash } from "node:crypto";
import { ZipArchive } from "archiver";
import { createStorage, isMediaFilename, sniffImage } from "./storage.mjs";
import { createObjectStore, loadObjectStoreConfig, loadOffsiteObjectStoreConfig, normalizePrefix } from "./object-store.mjs";
import { VARIANT_TIERS } from "./images.mjs";
import {
  BackupError,
  appendBackupEntries,
  collectBackupFiles,
  stageBackupArchive,
} from "./backup.mjs";
import { loadDataDriver, loadSupabaseConfig, createSupabaseStore, SupabaseConfigError } from "./supabase-store.mjs";
import { createSeoRouter } from "./seo.mjs";
import {
  GatewayError,
  createGatewayService,
  gatewayCsp,
  renderGatewayPage,
  renderInactivePage,
} from "./gateway.mjs";
import { GATEWAY_COUNTDOWN_SECONDS, isReservedGatewaySlug } from "../shared/gateway.mjs";
import { AUTO_BACKUP_FILE_RE, createBackupScheduler, OFFSITE_PREFIX_DEFAULT } from "./backup-scheduler.mjs";
import { LEGACY_SESSION_COOKIE, SESSION_COOKIE, createAdminAuth } from "./auth.mjs";
import { readEnv } from "./env.mjs";
import {
  createMediaSecurityHeaders,
  createSecurityHeaders,
  resolveMediaOrigins,
  resolvePublicUrl,
  securityConfig,
} from "./security.mjs";

const ROOT = process.cwd();
const PORT = Number(process.env.PORT || 5173);
const STORAGE_DIR = path.resolve(ROOT, readEnv(process.env, "STORAGE_DIR") || "storage");
const DIST_DIR = path.resolve(ROOT, readEnv(process.env, "DIST_DIR") || "dist");
const parsedMaxFileMb = Number(readEnv(process.env, "MAX_FILE_MB") ?? 25);
const MAX_FILE_MB = Number.isFinite(parsedMaxFileMb) && parsedMaxFileMb > 0 ? parsedMaxFileMb : 25;
const MAX_FILE_BYTES = MAX_FILE_MB * 1024 * 1024;
const parsedMaxBackupMb = Number(readEnv(process.env, "MAX_BACKUP_MB") ?? 500);
const MAX_BACKUP_MB = Number.isFinite(parsedMaxBackupMb) && parsedMaxBackupMb > 0 ? parsedMaxBackupMb : 500;
const MAX_BACKUP_BYTES = Math.max(1, Math.floor(MAX_BACKUP_MB * 1024 * 1024));
const MAX_FILES_PER_UPLOAD = 40;
const TIERS = ["innocent", "lewd", "sinful"];
const SLUG_RE = /^[a-z0-9][a-z0-9-]{0,79}$/;
const ID_RE = /^[a-z0-9][a-z0-9-]{0,99}$/;
const PHOTO_ID_RE = /^[a-z0-9][a-z0-9-]{0,79}$/;
const EXT_MIME = { jpg: "image/jpeg", jpeg: "image/jpeg", png: "image/png", webp: "image/webp", gif: "image/gif", avif: "image/avif" };
let DATA_DRIVER = "local";
let DATA_DRIVER_STORE = null;
let diskStorage = null;
let objectStore = null;

try {
  DATA_DRIVER = loadDataDriver(process.env);
  if (DATA_DRIVER === "supabase") {
    const supabaseConfig = loadSupabaseConfig(process.env);
    diskStorage = createStorage(STORAGE_DIR);
    DATA_DRIVER_STORE = createSupabaseStore(supabaseConfig, diskStorage, DATA_DRIVER);
  } else {
    const objectStoreConfig = loadObjectStoreConfig(process.env);
    if (objectStoreConfig) objectStore = createObjectStore(objectStoreConfig);
  }
} catch (err) {
  console.error(`[coswaifus] data driver configuration error: ${err && err.message ? err.message : err}`);
  process.exit(1);
}

let offsiteConfigForScheduler = null;
let offsiteStore = null;

try {
  offsiteConfigForScheduler = loadOffsiteObjectStoreConfig(process.env);
  if (offsiteConfigForScheduler) {
    offsiteStore = createObjectStore(offsiteConfigForScheduler);
  }
} catch (err) {
  console.error(`[coswaifus] offsite backup storage disabled: ${err && err.message ? err.message : err}`);
}

const storage = DATA_DRIVER_STORE ?? createStorage(STORAGE_DIR, { objectStore });
await storage.init();
await storage.load();
const gateway = createGatewayService({ storage });
console.log(`[coswaifus] gateway: captcha ${gateway.config.captchaRequired ? "required" : "dev mode"} site=${gateway.config.siteKey || "(none)"}`);

const adminAuth = await createAdminAuth({ storageDir: STORAGE_DIR, env: process.env });

/*
 * Automatic snapshots share this queue with uploads, deletes and restores so
 * a backup never reads half-written media or a catalog mid-swap.
 */
const backupScheduler = createBackupScheduler({
  storage,
  storageDir: STORAGE_DIR,
  root: ROOT,
  offsiteConfig: offsiteConfigForScheduler,
  offsiteStore,
});
const runSerialized = backupScheduler.serialize;

/* Surface a restore that was interrupted mid-swap on the previous boot. */
{
  const recovery = storage.lastRecovery ? storage.lastRecovery() : { interrupted: false };
  if (recovery && recovery.interrupted) {
    console.warn(
      `[coswaifus] restore was interrupted on a previous run (started ${recovery.startedAt || "unknown"}); ${
        recovery.rolledBack ? "previous storage rolled back" : "no rollback needed"
      }`,
    );
  }
}

/* Backfill variants for existing photos (non-blocking, never fatal). */
void storage
  .ensureVariants()
  .then((summary) => {
    if (summary.processed > 0 || summary.failed > 0) {
      console.log(
        `[coswaifus] variant backfill: processed=${summary.processed} variants=${summary.variants} failed=${summary.failed}`,
      );
    }
  })
  .catch((err) => console.warn(`[coswaifus] variant backfill failed: ${err && err.message ? err.message : err}`));

/* ------------------------------------------------------------------ */
/* Errors + helpers                                                   */
/* ------------------------------------------------------------------ */

class ApiError extends Error {
  constructor(status, code, message, extra = null) {
    super(message);
    this.status = status;
    this.code = code;
    this.extra = extra;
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

function optCharacter(value) {
  if (value === undefined) return undefined;
  if (value === null) return null;
  if (typeof value !== "string") throw new ApiError(400, "invalid_field", "character must be a string");
  const trimmed = value.trim();
  if (trimmed.length > 120) throw new ApiError(400, "invalid_field", "character must be 120 characters or fewer");
  return trimmed;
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

function mediaPublicUrl(file) {
  if (objectStore) {
    try {
      return objectStore.publicUrl(`media/${file}`);
    } catch {
      return `/media/${file}`;
    }
  }
  return `/media/${file}`;
}

function publicVariants(variants) {
  const out = {};
  if (!variants || typeof variants !== "object") return out;
  for (const tier of VARIANT_TIERS) {
    const variant = variants[tier];
    if (!variant || typeof variant.file !== "string") continue;
    out[tier] = {
      file: variant.file,
      ...(variant.width ? { width: variant.width } : {}),
      ...(variant.height ? { height: variant.height } : {}),
      ...(variant.bytes !== undefined ? { bytes: variant.bytes } : {}),
      url: mediaPublicUrl(variant.file),
    };
  }
  return out;
}

function publicWork(work) {
  const photos = sortedPhotos(work);
  const coverPhoto = photos.find((p) => p.id === work.coverPhotoId);
  const out = {
    id: work.id,
    title: work.title,
    creator: work.creator,
    ...(typeof work.character === "string" && work.character.trim() ? { character: work.character.trim() } : {}),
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
      ...(p.bytes !== undefined ? { bytes: p.bytes } : {}),
      ...(p.dominantColor ? { dominantColor: p.dominantColor } : {}),
      variants: publicVariants(p.variants),
      addedAt: p.addedAt,
      order: p.order,
      url: mediaPublicUrl(p.file),
    })),
    coverPhotoId: work.coverPhotoId ?? null,
  };
  if (coverPhoto) out.cover = mediaPublicUrl(coverPhoto.file);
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

const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

function clientIp(req) {
  return req.ip || (req.socket && req.socket.remoteAddress) || "unknown";
}

function authenticateAdmin(req) {
  const cookieSession = adminAuth.getCookieSession(req);
  if (cookieSession) return { method: "cookie", payload: cookieSession };

  const header = req.get("authorization") || "";
  const bearer = header.toLowerCase().startsWith("bearer ") ? header.slice(7).trim() : "";
  const supplied = bearer || (req.get("x-admin-token") || "").trim();
  if (supplied && adminAuth.verifyPassword(supplied)) return { method: "token", payload: null };
  return null;
}

function requireAdmin(req, _res, next) {
  const auth = authenticateAdmin(req);
  if (!auth) return next(new ApiError(401, "unauthorized", "Admin authentication required"));
  if (auth.method === "cookie" && !SAFE_METHODS.has(req.method)) {
    const supplied = adminAuth.getProvidedCsrfToken(req);
    if (!adminAuth.verifyCsrf(auth.payload, supplied)) {
      return next(new ApiError(403, "csrf_required", "Missing or invalid CSRF token"));
    }
  }
  req.admin = auth;
  return next();
}

function sessionResponse(req, auth) {
  if (auth.method === "cookie") {
    const payload = auth.payload;
    return {
      authenticated: true,
      csrfToken: adminAuth.csrfTokenFor(payload),
      expiresAt: new Date(payload.exp).toISOString(),
      remember: Boolean(payload.remember),
      method: "cookie",
    };
  }
  return {
    authenticated: true,
    csrfToken: null,
    expiresAt: null,
    remember: false,
    method: "token",
  };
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

const SECURITY = securityConfig();
const PUBLIC_URL = resolvePublicUrl(process.env);

const app = express();
app.disable("x-powered-by");
/*
 * Trust exactly one proxy hop by default so req.ip / req.secure come from the
 * platform proxy, not from client-supplied X-Forwarded-* headers. Override with
 * COSWAIFUS_TRUST_PROXY (legacy UMBRA_TRUST_PROXY; a hop count, "loopback"/"uniquelocal"/subnet list, or
 * "false" to disable).
 */
app.set("trust proxy", SECURITY.trustProxy);
app.use(
  createSecurityHeaders({
    publicUrl: PUBLIC_URL,
    mediaOrigins: resolveMediaOrigins(process.env),
    objectStore: objectStore ? objectStore.config : null,
    hsts: SECURITY.hsts,
  }),
);

const api = express.Router();
api.use(express.json({ limit: "1mb", strict: true }));
api.use((_req, res, next) => {
  res.setHeader("Cache-Control", "no-store");
  next();
});
api.use((req, res, next) => {
  const detail = adminAuth.getCookieSessionDetail(req);
  if (detail && detail.legacy) {
    const options = adminAuth.cookieOptions({
      secure: adminAuth.isSecureRequest(req),
      remember: Boolean(detail.payload.remember),
    });
    res.cookie(SESSION_COOKIE, detail.token, options);
    res.clearCookie(
      LEGACY_SESSION_COOKIE,
      adminAuth.clearCookieOptions({ secure: adminAuth.isSecureRequest(req) }),
    );
  }
  next();
});

api.get("/settings", ah(async (_req, res) => {
  res.json(await gateway.getPublicSettings());
}));

api.post(
  "/verify-captcha",
  ah(async (req, res) => {
    const body = req.body;
    const result = await gateway.verifyCaptcha({
      slug: typeof body?.slug === "string" ? body.slug : "",
      token: typeof body?.token === "string" ? body.token : "",
      remoteip: clientIp(req),
      isVip: await resolveGatewayVip(req),
    });
    res.cookie(
      gateway.verifiedCookieName(result.slug),
      result.verify_token,
      gateway.verificationCookieOptions({ secure: adminAuth.isSecureRequest(req) }),
    );
    res.json(result);
  }),
);

/* -------------------------- gateway admin -------------------------- */
api.get("/gateway/links", requireAdmin, ah(async (_req, res) => {
  res.json(await gateway.listLinks());
}));

api.post(
  "/gateway/links",
  requireAdmin,
  ah(async (req, res) => {
    const link = await gateway.createLink(req.body ?? {});
    res.status(201).json(link);
  }),
);

api.patch(
  "/gateway/links/:slug",
  requireAdmin,
  ah(async (req, res) => {
    res.json(await gateway.updateLink(req.params.slug, req.body ?? {}));
  }),
);

api.delete("/gateway/links/:slug", requireAdmin, ah(async (req, res) => {
  res.json(await gateway.deleteLink(req.params.slug));
}));

api.post("/gateway/links/:slug/reset-clicks", requireAdmin, ah(async (req, res) => {
  res.json(await gateway.resetClicks(req.params.slug));
}));

api.get("/gateway/settings", requireAdmin, ah(async (_req, res) => {
  res.json({
    settings: await gateway.getSettings(),
    captcha: {
      required: gateway.config.captchaRequired,
      siteKey: gateway.config.siteKey,
      devMode: !gateway.config.captchaRequired,
    },
    baseUrl: gateway.config.baseUrl || "",
  });
}));

api.patch("/gateway/settings", requireAdmin, ah(async (req, res) => {
  res.json(await gateway.updateSettings(req.body ?? {}));
}));

api.get("/health", (_req, res) => {
  res.json({ ok: true });
});

api.get("/config", (_req, res) => {
  const driver = DATA_DRIVER_STORE ? "supabase" : objectStore ? "object" : DATA_DRIVER;
  const prefix = objectStore && objectStore.config.prefix ? `${objectStore.config.prefix}/` : "";
  let mediaBaseUrl = "/media";
  if (objectStore && objectStore.config.publicUrl) {
    mediaBaseUrl = `${objectStore.config.publicUrl}/${prefix}media`;
  }
  res.json({ storage: { driver, mediaBaseUrl } });
});

/* --------------------------- admin auth --------------------------- */

api.get("/admin/session", (req, res) => {
  const auth = authenticateAdmin(req);
  if (!auth) {
    res.json({ authenticated: false });
    return;
  }
  res.json(sessionResponse(req, auth));
});

api.post(
  "/admin/login",
  ah(async (req, res) => {
    const ip = clientIp(req);
    const limit = adminAuth.checkLoginRateLimit(ip);

    const body = req.body;
    if (!body || typeof body !== "object" || Array.isArray(body)) {
      throw new ApiError(400, "invalid_body", "JSON object body required");
    }
    const password = typeof body.password === "string" ? body.password : "";
    const remember = body.remember === true;

    /*
     * The per-IP limiter only blocks WRONG passwords from a noisy IP. A valid
     * password always succeeds (and clears that IP's counter), so one noisy
     * address can never lock the owner out, and other IPs are unaffected.
     * Verification always runs so the response timing does not reveal whether
     * the IP is currently limited.
     */
    const passwordOk = await adminAuth.verifyLoginPassword(password);
    if (!passwordOk) {
      if (limit.limited) {
        res.setHeader("Retry-After", String(limit.retryAfter));
        throw new ApiError(
          429,
          "rate_limited",
          `Too many failed login attempts. Try again in ${limit.retryAfter} seconds.`,
          { retryAfter: limit.retryAfter },
        );
      }
      adminAuth.recordFailedLogin(ip);
      throw new ApiError(401, "invalid_credentials", "Invalid password");
    }

    adminAuth.resetFailedLogins(ip);
    const session = adminAuth.createSession({ remember });
    res.cookie(
      SESSION_COOKIE,
      session.token,
      adminAuth.cookieOptions({ secure: adminAuth.isSecureRequest(req), remember }),
    );
    res.json({
      authenticated: true,
      csrfToken: session.csrfToken,
      expiresAt: new Date(session.payload.exp).toISOString(),
      remember,
      method: "cookie",
    });
  }),
);

api.post(
  "/admin/logout",
  ah(async (req, res) => {
    const payload = adminAuth.getCookieSession(req);
    if (payload) {
      const supplied = adminAuth.getProvidedCsrfToken(req);
      if (!adminAuth.verifyCsrf(payload, supplied)) {
        throw new ApiError(403, "csrf_required", "Missing or invalid CSRF token");
      }
      adminAuth.revokeSession(payload);
    }
    const clearOptions = adminAuth.clearCookieOptions({ secure: adminAuth.isSecureRequest(req) });
    res.clearCookie(SESSION_COOKIE, clearOptions);
    res.clearCookie(LEGACY_SESSION_COOKIE, clearOptions);
    res.json({ ok: true });
  }),
);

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
    const character = optCharacter(body.character) ?? "";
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
        ...(character ? { character } : {}),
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
    if (body.character !== undefined) patch.character = optCharacter(body.character);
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
      if (patch.character !== undefined) {
        if (patch.character === null || patch.character === "") delete target.character;
        else target.character = patch.character;
        delete patch.character;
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
  ah((req, res) =>
    runSerialized(async () => {
    const removed = await storage.mutate((draft) => {
      const index = draft.works.findIndex((w) => w.id === req.params.id);
      if (index === -1) throw new ApiError(404, "work_not_found", "Work not found");
      const [work] = draft.works.splice(index, 1);
      return work;
    });
    await Promise.all((removed.photos || []).map((photo) => storage.deletePhotoMedia(photo)));
    res.json({ ok: true, id: removed.id });
    }),
  ),
);

/* ---------------------------- photos ------------------------------ */

api.post(
  "/works/:id/photos",
  requireAdmin,
  upload.array("photos", MAX_FILES_PER_UPLOAD),
  ah((req, res) =>
    runSerialized(async () => {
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
          for (const tier of VARIANT_TIERS) {
            const variant = saved.variants?.[tier];
            if (variant && variant.file) written.push(variant.file);
          }
          const originalName = safeOriginalName(file.originalname);
          const photo = {
            id: randomBytes(8).toString("hex"),
            file: saved.file,
            ...(originalName ? { originalName } : {}),
            ...(saved.width ? { width: saved.width } : {}),
            ...(saved.height ? { height: saved.height } : {}),
            ...(saved.bytes !== undefined ? { bytes: saved.bytes } : {}),
            ...(saved.dominantColor ? { dominantColor: saved.dominantColor } : {}),
            variants: saved.variants || {},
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
  ),
);

api.delete(
  "/works/:id/photos/:photoId",
  requireAdmin,
  ah((req, res) =>
    runSerialized(async () => {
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
    await storage.deletePhotoMedia(removed.photo);
    res.json(publicWork(removed.work));
    }),
  ),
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

/* ---------------------- backup / restore -------------------------- */

const restoreUpload = multer({
  storage: multer.diskStorage({
    destination: (_req, _file, cb) => cb(null, storage.restoreUploadDir),
    filename: (_req, _file, cb) => cb(null, `upload-${randomUUID()}.zip`),
  }),
  limits: {
    fileSize: MAX_BACKUP_BYTES,
    files: 1,
    fields: 5,
    fieldSize: 64 * 1024,
    parts: 8,
  },
});

function restoreUploadSingle(req, res, next) {
  restoreUpload.single("backup")(req, res, (err) => {
    if (!err) return next();
    if (err instanceof multer.MulterError) {
      if (err.code === "LIMIT_FILE_SIZE") {
        return next(new ApiError(413, "backup_too_large", `Backup archive must be ${MAX_BACKUP_MB} MB or smaller`));
      }
      if (err.code === "LIMIT_FILE_COUNT" || err.code === "LIMIT_PART_COUNT" || err.code === "LIMIT_UNEXPECTED_FILE") {
        return next(new ApiError(400, "invalid_backup", "Attach one .zip archive in the multipart field 'backup'"));
      }
      return next(new ApiError(400, "invalid_multipart", `Malformed multipart upload: ${err.message}`));
    }
    return next(err);
  });
}

api.get(
  "/backup",
  requireAdmin,
  ah(async (_req, res) => {
    const snapshot = await runSerialized(async () => {
      // Best-effort: generate variants for older photos so backups include them.
      await storage.ensureVariants().catch(() => undefined);
      const state = await storage.getState();
      return collectBackupFiles({
        state,
        storage,
        onWarn: (message) => console.warn(`[coswaifus] ${message}`),
      });
    });
    const { files, filename } = snapshot;

    res.status(200);
    res.setHeader("Content-Type", "application/zip");
    res.setHeader("Content-Disposition", `attachment; filename="${filename}"`);
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("X-Content-Type-Options", "nosniff");

    await new Promise((resolve, reject) => {
      let settled = false;
      const finish = (err) => {
        if (settled) return;
        settled = true;
        if (err) {
          if (res.headersSent) {
            res.destroy();
            resolve();
          } else {
            res.removeHeader("Content-Disposition");
            res.removeHeader("Content-Type");
            reject(err);
          }
        } else {
          resolve();
        }
      };

      const archive = new ZipArchive({ zlib: { level: 6 } });
      archive.on("warning", (err) => {
        if (err && err.code === "ENOENT") {
          console.warn(`[coswaifus] backup warning: ${err.message}`);
        } else {
          finish(err);
        }
      });
      archive.on("error", finish);
      res.on("finish", () => finish());
      res.on("close", () => {
        if (!res.writableEnded) {
          if (typeof archive.abort === "function") archive.abort();
          finish(new Error("Client closed backup stream"));
        }
      });

      archive.pipe(res);
      appendBackupEntries(archive, { state: snapshot.state, files, storage })
        .then(() => archive.finalize())
        .catch(finish);
    });
  }),
);

api.get(
  "/backups",
  requireAdmin,
  ah(async (_req, res) => {
    const status = backupScheduler.status();
    const backups = await backupScheduler.listBackups();
    res.json({
      backups,
      intervalHours: status.intervalHours,
      keep: status.keep,
      enabled: status.enabled,
      offsite: backupScheduler.offsiteStatus(),
    });
  }),
);

api.get(
  "/backups/offsite/:file",
  requireAdmin,
  ah(async (req, res) => {
    const file = req.params.file;
    if (typeof file !== "string" || !AUTO_BACKUP_FILE_RE.test(file)) {
      throw new ApiError(404, "backup_not_found", "Backup not found");
    }
    if (!offsiteConfigForScheduler || !offsiteStore) {
      throw new ApiError(404, "backup_not_found", "Backup not found");
    }
    const fileKey = path.posix.join(
      normalizePrefix(offsiteConfigForScheduler.prefix || OFFSITE_PREFIX_DEFAULT, "offsite backup") || "backups",
      file,
    );
    const object = await offsiteStore.get(fileKey);
    if (!object || !object.body) {
      throw new ApiError(404, "backup_not_found", "Backup not found");
    }
    res.setHeader("Content-Type", "application/zip");
    res.setHeader("Content-Disposition", `attachment; filename="${file}"`);
    res.setHeader("Cache-Control", "no-store");
    res.end(object.body);
  }),
);

api.post(
  "/backups",
  requireAdmin,
  ah(async (_req, res) => {
    let result;
    try {
      result = await backupScheduler.createSnapshot({ reason: "manual", force: true });
    } catch (err) {
      const message = err && err.message ? err.message : "Could not create backup";
      console.error(`[coswaifus-backup] manual snapshot failed: ${message}`);
      throw new ApiError(500, "backup_failed", message);
    }
    res.status(201).json({ backup: result.backup, backups: result.backups });
  }),
);

api.get(
  "/backups/:file",
  requireAdmin,
  ah(async (req, res) => {
    const file = req.params.file;
    if (typeof file !== "string" || !AUTO_BACKUP_FILE_RE.test(file)) {
      throw new ApiError(404, "backup_not_found", "Backup not found");
    }
    const dir = path.resolve(backupScheduler.status().dir);
    const resolved = path.resolve(dir, file);
    if (path.dirname(resolved) !== dir) throw new ApiError(404, "backup_not_found", "Backup not found");
    let stat;
    try {
      stat = await fs.stat(resolved);
    } catch {
      throw new ApiError(404, "backup_not_found", "Backup not found");
    }
    if (!stat.isFile()) throw new ApiError(404, "backup_not_found", "Backup not found");
    res.setHeader("Content-Type", "application/zip");
    res.setHeader("Content-Disposition", `attachment; filename="${file}"`);
    res.setHeader("Content-Length", String(stat.size));
    res.setHeader("Cache-Control", "no-store");
    res.sendFile(resolved, { dotfiles: "deny" }, (err) => {
      if (!err || res.headersSent) return;
      if (err.code === "ENOENT" || err.status === 404) {
        return res.status(404).json({ error: { code: "backup_not_found", message: "Backup not found" } });
      }
      return res.status(500).json({ error: { code: "backup_failed", message: "Could not read backup" } });
    });
  }),
);

api.post(
  "/restore",
  requireAdmin,
  restoreUploadSingle,
  ah((req, res) =>
    runSerialized(async () => {
    const file = req.file;
    if (!file) {
      throw new ApiError(400, "no_backup", "Attach a .zip backup in the multipart field 'backup'");
    }
    const stagingDir = path.join(storage.root, `.restore-staging-${randomUUID()}`);
    let stagingCreated = false;
    try {
      await fs.mkdir(stagingDir, { recursive: true });
      stagingCreated = true;
      const { counts } = await stageBackupArchive({ zipPath: file.path, stagingDir });
      await storage.replaceWithStaging(stagingDir);
      const generated = await storage.ensureVariants().catch(() => ({ variants: 0 }));
      res.json({
        ok: true,
        works: counts.works,
        collections: counts.collections,
        photos: counts.photos,
        media: counts.media,
        variants: counts.variants,
        generatedVariants: generated.variants || 0,
        backupBytes: file.size,
        restoredAt: Date.now(),
      });
    } finally {
      if (stagingCreated) await fs.rm(stagingDir, { recursive: true, force: true }).catch(() => undefined);
      if (file.path) await fs.unlink(file.path).catch(() => undefined);
    }
    }),
  ),
);

api.use((_req, res) => {
  res.status(404).json({ error: { code: "not_found", message: "API route not found" } });
});

app.use("/api", api);

/* --------------------------- gateway pages --------------------------- */

/*
 * VIP bypass extension point: the archive has no VIP entitlement system yet.
 * Wire this hook to the real VIP check (cookie/account lookup) when one is
 * added; it returns whether the current visitor should get the direct
 * destination without the gateway countdown/captcha.
 */
async function resolveGatewayVip(req) {
  const header = req.get("x-coswaifus-vip");
  return header === "1" && adminAuth.verifyPassword(req.get("x-admin-token") || "");
}

function gatewayPageHandler(req, res, next) {
  const match = /^\/([a-z0-9]{6,8})$/.exec(req.path);
  if (!match) return next();
  const slug = match[1];
  if (isReservedGatewaySlug(slug)) return next();
  (async () => {
    const link = await gateway.getLink(slug);
    if (!link) {
      res
        .status(404)
        .set("Cache-Control", "no-store")
        .type("text/html; charset=utf-8")
        .send(renderInactivePage({ slug, notFound: true }));
      return;
    }
    if (!link.is_active) {
      res
        .status(410)
        .set("Cache-Control", "no-store")
        .type("text/html; charset=utf-8")
        .send(renderInactivePage({ slug }));
      return;
    }
    if (await resolveGatewayVip(req)) {
      const direct = await gateway.resolveDirectDestination(slug, { isVip: true });
      if (direct) {
        res.set("Cache-Control", "no-store");
        res.redirect(302, direct);
        return;
      }
    }
    const settings = await gateway.getSettings();
    res
      .status(200)
      .set("Content-Type", "text/html; charset=utf-8")
      .set("Cache-Control", "no-store")
      .set("Content-Security-Policy", gatewayCsp(settings))
      .send(
        renderGatewayPage({
          slug,
          settings,
          captcha: { required: gateway.config.captchaRequired, siteKey: gateway.config.siteKey },
          targetLabel: link.target_label || "",
          countdownSeconds: GATEWAY_COUNTDOWN_SECONDS,
        }),
      );
  })().catch(next);
}

function gatewayGoHandler(req, res, next) {
  const match = /^\/([a-z0-9]{6,8})\/go$/.exec(req.path);
  if (!match) return next();
  const slug = match[1];
  if (isReservedGatewaySlug(slug)) return next();
  (async () => {
    const isVip = await resolveGatewayVip(req);
    const tokenParam = typeof req.query?.token === "string" ? req.query.token : "";
    const result = await gateway.resolveGoRedirect({ slug, cookieHeader: req.headers.cookie, tokenParam, isVip });
    if (result.redirect && result.verified) {
      res.set("Cache-Control", "no-store");
      res.redirect(302, result.redirect);
      return;
    }
    res.redirect(302, `/${slug}`);
  })().catch(next);
}

/* Gateway static assets (CSS/JS) and the two public page handlers must run
 * before the SEO router and the SPA fallback so a 6-8 char code never lands
 * on the React app. */
app.use("/gateway-assets", express.static(path.join(ROOT, "public", "gateway-assets"), { fallthrough: true }));
app.use(gatewayPageHandler);
app.use(gatewayGoHandler);

/* ------------------------------ media ----------------------------- */

const mediaSecurityHeaders = createMediaSecurityHeaders();

function mediaFileHandler(req, res, next) {
  const file = req.params.file;
  if (objectStore) {
    if (!isMediaFilename(file)) return next(new ApiError(404, "media_not_found", "Media not found"));
    const ext = file.split(".").pop().toLowerCase();
    res.setHeader("Content-Type", EXT_MIME[ext] || "application/octet-stream");
    res.setHeader("Cache-Control", "public, max-age=31536000, immutable");
    res.setHeader("Content-Disposition", "inline");
    mediaSecurityHeaders(req, res, () => undefined);
    if (objectStore.config.publicUrl) {
      return res.redirect(302, objectStore.publicUrl(`media/${file}`));
    }
    return objectStore
      .get(`media/${file}`)
      .then((object) => {
        if (!object || !object.body) {
          return next(new ApiError(404, "media_not_found", "Media not found"));
        }
        res.setHeader("Content-Length", String(object.body.length));
        return res.end(req.method === "HEAD" ? undefined : object.body);
      })
      .catch((err) => next(err));
  }
  const resolved = storage.resolveMedia(file);
  if (!resolved) return next(new ApiError(404, "media_not_found", "Media not found"));
  const ext = file.split(".").pop().toLowerCase();
  res.setHeader("Content-Type", EXT_MIME[ext] || "application/octet-stream");
  res.setHeader("Cache-Control", "public, max-age=31536000, immutable");
  res.setHeader("Content-Disposition", "inline");
  mediaSecurityHeaders(req, res, () => undefined);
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

/* ------------------------- dynamic SEO ---------------------------- */

app.use(createSeoRouter({ storage, deriveCatalog }));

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
      .send("Coswaifus Archive frontend is not built. Run `npm run build`, then start the server again.\n");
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

  if (err instanceof ApiError || err instanceof BackupError || err instanceof GatewayError) {
    status = err.status;
    code = err.code;
    message = err.message;
  } else if (err && err.name === "ObjectStoreError") {
    status = 503;
    code = "storage_unavailable";
    message = "Media storage is temporarily unavailable";
    console.error(`[coswaifus] object storage error: ${err.message}`);
  } else if (err && typeof err.status === "number" && typeof err.code === "string" && err.status >= 400 && err.status < 600) {
    status = err.status;
    code = err.code;
    message = err.expose === false ? "Request failed" : err.message;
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
    console.error("[coswaifus] unhandled error:", err);
  }

  res.status(status).json({ error: { code, message, ...(err && err.extra ? err.extra : {}) } });
});

const server = app.listen(PORT, "0.0.0.0", () => {
  const mode = hasDist ? "API + SPA" : "API only (dist/ not built)";
  console.log(`[coswaifus] ${mode} listening on http://0.0.0.0:${PORT}`);
  console.log(`[coswaifus] storage: ${STORAGE_DIR}`);
  if (objectStore) {
    const { bucket, prefix, endpoint } = objectStore.config;
    console.log(
      `[coswaifus] media storage: r2 bucket=${bucket} prefix=${prefix || "(none)"} endpoint=${endpoint} publicUrl=${objectStore.config.publicUrl ? "configured" : "proxy /media"}`,
    );
  } else {
    console.log("[coswaifus] media storage: local (media/)");
  }
  console.log(`[coswaifus] admin auth: required (password source: ${adminAuth.passwordSource})`);
  backupScheduler.start();
});

let shuttingDown = false;
for (const signal of ["SIGINT", "SIGTERM"]) {
  process.on(signal, () => {
    if (shuttingDown) return;
    shuttingDown = true;
    // Let an in-flight snapshot finish before exiting; never hang on shutdown.
    const forceExit = setTimeout(() => process.exit(0), 8000);
    forceExit.unref();
    backupScheduler.stop().finally(() => {
      server.close(() => process.exit(0));
      setTimeout(() => process.exit(0), 3000).unref();
    });
  });
}

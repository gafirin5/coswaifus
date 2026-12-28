/*
 * Coswaifus Archive dynamic SEO endpoints.
 *
 * Mounted BEFORE the static/SPA handlers so the dynamic routes win over the
 * static fallbacks in `public/` (and `dist/`):
 *
 *   GET /sitemap.xml                      live catalog sitemap (XML)
 *   GET /robots.txt                       robots policy + absolute sitemap URL
 *   GET /og/collection/:slug.png          collection/work social card (PNG)
 *   GET /og/creator/:slug.png             cosplayer social card (PNG)
 *   GET /og/character/:slug.png           character social card (PNG)
 *   GET /og/tag/:slug.png                 tag social card (PNG)
 *
 * Taxonomy derivations mirror `src/archive/archiveTaxonomy.ts` exactly so the
 * URLs listed here match the slugs the SPA routes resolve.
 */
import express from "express";
import sharp from "sharp";
import { createHash } from "node:crypto";
import { promises as fs } from "node:fs";
import { createIpRateLimiter, resolvePublicUrl, securityConfig } from "./security.mjs";

/* ------------------------------------------------------------------ */
/* Slug + taxonomy derivation (mirrors archiveTaxonomy.ts)            */
/* ------------------------------------------------------------------ */

export function slugify(text, fallback) {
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

export function normalizeTag(raw) {
  return String(raw || "")
    .trim()
    .replace(/^#+/, "")
    .toLowerCase();
}

export function tagSlug(tag) {
  const normalized = normalizeTag(tag);
  if (!normalized) return "";
  return slugify(normalized, "") || encodeURIComponent(normalized);
}

export function decodeTaxonomySlug(raw) {
  if (!raw) return "";
  let value = String(raw);
  try {
    value = decodeURIComponent(value);
  } catch {
    /* keep the raw value when it is not valid percent-encoding */
  }
  return value.trim().toLowerCase().replace(/^#+/, "");
}

const CHARACTER_TAG = /^character\s*[:/]\s*(.+)$/i;

export function deriveCharacterName(work, collections) {
  const explicit = typeof work.character === "string" ? work.character.trim() : "";
  if (explicit) return explicit;
  if (work.collectionSlug) {
    const collection = collections.get(work.collectionSlug);
    const title = collection && collection.title ? collection.title.trim() : "";
    if (title) return title;
  }
  for (const raw of work.tags || []) {
    const match = CHARACTER_TAG.exec(String(raw).trim());
    const name = match && match[1] ? match[1].trim() : "";
    if (name) return name;
  }
  return null;
}

export function characterSlugFor(name) {
  return slugify(name, "character") || encodeURIComponent(String(name).toLowerCase());
}

/*
 * Build the derived cosplayer / character / tag records from a catalog in the
 * shape `deriveCatalog` returns (public works + collections + creators).
 */
export function buildTaxonomy(catalog) {
  const works = Array.isArray(catalog.works) ? catalog.works : [];
  const collections = new Map();
  for (const collection of catalog.collections || []) collections.set(collection.slug, collection);

  const slugHints = new Map();
  for (const creator of catalog.creators || []) slugHints.set(String(creator.name).toLowerCase(), creator.slug);

  const cosplayerMap = new Map();
  const ensureCosplayer = (name) => {
    const key = String(name).toLowerCase();
    let record = cosplayerMap.get(key);
    if (!record) {
      record = {
        key,
        slug: slugHints.get(key) || slugify(name, "creator"),
        name,
        works: [],
        collections: [],
      };
      cosplayerMap.set(key, record);
    }
    return record;
  };
  for (const creator of catalog.creators || []) ensureCosplayer(creator.name);
  for (const collection of catalog.collections || []) ensureCosplayer(collection.creator).collections.push(collection);
  for (const work of works) ensureCosplayer(work.creator).works.push(work);

  const characterMap = new Map();
  for (const work of works) {
    const name = deriveCharacterName(work, collections);
    if (!name) continue;
    const key = name.toLowerCase();
    let record = characterMap.get(key);
    if (!record) {
      record = {
        key,
        slug: characterSlugFor(name),
        name,
        works: [],
      };
      characterMap.set(key, record);
    }
    record.works.push(work);
  }

  const tagMap = new Map();
  const ensureTag = (raw) => {
    const tag = normalizeTag(raw);
    if (!tag) return null;
    let record = tagMap.get(tag);
    if (!record) {
      record = { key: tag, slug: tagSlug(tag), tag, works: [] };
      tagMap.set(tag, record);
    }
    return record;
  };
  for (const work of works) {
    for (const raw of work.tags || []) {
      const record = ensureTag(raw);
      if (record && !record.works.includes(work)) record.works.push(work);
    }
  }
  for (const collection of catalog.collections || []) {
    for (const raw of collection.tags || []) {
      const record = ensureTag(raw);
      if (!record) continue;
      for (const work of works) {
        if (work.collectionSlug === collection.slug && !record.works.includes(work)) record.works.push(work);
      }
    }
  }

  return {
    cosplayers: [...cosplayerMap.values()],
    characters: [...characterMap.values()],
    tags: [...tagMap.values()],
  };
}

/* ------------------------------------------------------------------ */
/* Base URL helpers                                                    */
/* ------------------------------------------------------------------ */

export function resolveBaseUrl(_req) {
  /*
   * The base URL for robots/sitemap/OG links is a deployment setting, never
   * derived from request headers: Host and X-Forwarded-Host are attacker
   * controlled and would let anyone poison crawler-facing absolute URLs.
   */
  return resolvePublicUrl(process.env);
}

function pathSegment(slug) {
  const value = String(slug);
  return /%[0-9A-Fa-f]{2}/.test(value) ? value : encodeURIComponent(value);
}

function escapeXml(value) {
  return String(value)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function latestStamp(catalog) {
  let latest = 0;
  for (const work of catalog.works || []) {
    for (const ts of [work.updatedAt, work.addedAt]) if (typeof ts === "number" && ts > latest) latest = ts;
  }
  for (const collection of catalog.collections || []) {
    for (const ts of [collection.updatedAt, collection.addedAt]) if (typeof ts === "number" && ts > latest) latest = ts;
  }
  return latest || 0;
}

function isoDate(ts) {
  if (typeof ts !== "number" || !Number.isFinite(ts) || ts <= 0) return "";
  try {
    return new Date(ts).toISOString().replace(/\.\d{3}Z$/, "Z");
  } catch {
    return "";
  }
}

/* ------------------------------------------------------------------ */
/* Sitemap                                                             */
/* ------------------------------------------------------------------ */

const STATIC_PUBLIC_ROUTES = [
  { path: "/", priority: "1.0", changefreq: "daily" },
  { path: "/cosplayers", priority: "0.8", changefreq: "daily" },
  { path: "/characters", priority: "0.8", changefreq: "daily" },
  { path: "/popular", priority: "0.7", changefreq: "daily" },
  { path: "/info", priority: "0.4", changefreq: "monthly" },
  { path: "/tos", priority: "0.3", changefreq: "yearly" },
  { path: "/contact", priority: "0.3", changefreq: "yearly" },
];

export function collectSitemapEntries(catalog, baseUrl) {
  const entries = [];
  const seen = new Set();
  const add = (path, lastmod, changefreq, priority) => {
    const loc = `${baseUrl}${path}`;
    if (seen.has(loc)) return;
    seen.add(loc);
    entries.push({ loc, lastmod: isoDate(lastmod), changefreq, priority });
  };

  const catalogStamp = latestStamp(catalog);
  for (const route of STATIC_PUBLIC_ROUTES) {
    add(route.path, catalogStamp, route.changefreq, route.priority);
  }
  for (const work of catalog.works || []) {
    if (!work || typeof work.id !== "string" || !work.id || work.id === "preview") continue;
    add(`/collection/${pathSegment(work.id)}`, work.updatedAt || work.addedAt, "weekly", "0.7");
  }
  for (const collection of catalog.collections || []) {
    if (!collection || typeof collection.slug !== "string" || !collection.slug || collection.slug === "preview") continue;
    add(`/collection/${pathSegment(collection.slug)}`, collection.updatedAt || collection.addedAt, "weekly", "0.7");
  }
  const taxonomy = buildTaxonomy(catalog);
  for (const record of taxonomy.cosplayers) {
    if (!record.slug) continue;
    const stamp = record.works.reduce((max, w) => Math.max(max, w.updatedAt || w.addedAt || 0), 0);
    add(`/cosplayers/${pathSegment(record.slug)}`, stamp, "weekly", "0.6");
  }
  for (const record of taxonomy.characters) {
    if (!record.slug) continue;
    const stamp = record.works.reduce((max, w) => Math.max(max, w.updatedAt || w.addedAt || 0), 0);
    add(`/characters/${pathSegment(record.slug)}`, stamp, "weekly", "0.6");
  }
  for (const record of taxonomy.tags) {
    if (!record.slug) continue;
    const stamp = record.works.reduce((max, w) => Math.max(max, w.updatedAt || w.addedAt || 0), 0);
    add(`/tags/${pathSegment(record.slug)}`, stamp, "weekly", "0.5");
  }
  return entries;
}

export function renderSitemapXml(catalog, baseUrl) {
  const entries = collectSitemapEntries(catalog, baseUrl);
  const lines = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">',
  ];
  for (const entry of entries) {
    lines.push("  <url>");
    lines.push(`    <loc>${escapeXml(entry.loc)}</loc>`);
    if (entry.lastmod) lines.push(`    <lastmod>${escapeXml(entry.lastmod)}</lastmod>`);
    if (entry.changefreq) lines.push(`    <changefreq>${entry.changefreq}</changefreq>`);
    if (entry.priority) lines.push(`    <priority>${entry.priority}</priority>`);
    lines.push("  </url>");
  }
  lines.push("</urlset>");
  return `${lines.join("\n")}\n`;
}

export function renderRobotsTxt(baseUrl) {
  return [
    "# Coswaifus Archive — robots policy",
    "User-agent: *",
    "Allow: /",
    "Disallow: /studio",
    "Disallow: /studio/",
    "Disallow: /favorites",
    "Disallow: /login",
    "Disallow: /api/",
    "Disallow: /media/",
    "",
    `Sitemap: ${baseUrl}/sitemap.xml`,
    "",
  ].join("\n");
}

/* ------------------------------------------------------------------ */
/* Open Graph cards                                                    */
/* ------------------------------------------------------------------ */

const WIDTH = 1200;
const HEIGHT = 630;
const TIER_LABEL = { innocent: "Innocent", lewd: "Lewd", sinful: "Sinful" };

function xmlText(value) {
  return String(value ?? "")
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function truncate(text, max) {
  const value = String(text || "").replace(/\s+/g, " ").trim();
  if (value.length <= max) return value;
  return `${value.slice(0, Math.max(0, max - 1)).trimEnd()}…`;
}

function wrapTitle(text, maxCharsPerLine, maxLines) {
  const words = String(text || "").replace(/\s+/g, " ").trim().split(" ").filter(Boolean);
  const lines = [];
  let current = "";
  for (const word of words) {
    const candidate = current ? `${current} ${word}` : word;
    if (candidate.length <= maxCharsPerLine || !current) {
      current = candidate.length <= maxCharsPerLine ? candidate : word.slice(0, maxCharsPerLine);
    } else {
      lines.push(current);
      current = word.length <= maxCharsPerLine ? word : word.slice(0, maxCharsPerLine);
      if (lines.length === maxLines - 1) break;
    }
  }
  if (current) lines.push(current);
  if (lines.length > maxLines) lines.length = maxLines;
  const consumed = lines.join(" ").length;
  const original = String(text || "").replace(/\s+/g, " ").trim();
  if (lines.length && consumed < original.length) {
    lines[lines.length - 1] = `${lines[lines.length - 1].slice(0, Math.max(1, maxCharsPerLine - 1)).trimEnd()}…`;
  }
  return lines;
}

function buildCardSvg({ eyebrow, title, metaLines, hasCover, fallbackNote }) {
  const titleSize = title.length <= 18 ? 76 : title.length <= 30 ? 64 : 54;
  const maxChars = titleSize >= 70 ? 24 : titleSize >= 60 ? 28 : 34;
  const lines = wrapTitle(title, maxChars, 3);
  const titleStartY = 268;
  const titleNodes = lines
    .map((line, index) => {
      const y = titleStartY + index * (titleSize + 8);
      return (
        `<text x="76" y="${y + 4}" font-family="DejaVu Sans, Liberation Sans, Arial, sans-serif" font-weight="800" font-size="${titleSize}" fill="#fe90e8" opacity="0.9">${xmlText(line)}</text>` +
        `<text x="72" y="${y}" font-family="DejaVu Sans, Liberation Sans, Arial, sans-serif" font-weight="800" font-size="${titleSize}" fill="#ffffff">${xmlText(line)}</text>`
      );
    })
    .join("");
  const metaStartY = titleStartY + Math.max(1, lines.length) * (titleSize + 8) + 18;
  const metaNodes = metaLines
    .slice(0, 2)
    .map(
      (line, index) =>
        `<text x="72" y="${metaStartY + index * 38}" font-family="DejaVu Sans, Liberation Sans, Arial, sans-serif" font-weight="600" font-size="26" fill="#d1d5db">${xmlText(truncate(line, 62))}</text>`,
    )
    .join("");

  const bg = hasCover ? "" : `<rect width="${WIDTH}" height="${HEIGHT}" fill="#1a1b1e"/>`;
  const coverVeil = hasCover
    ? `<defs>
    <linearGradient id="veil" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="#1a1b1e" stop-opacity="0.72"/>
      <stop offset="0.55" stop-color="#1a1b1e" stop-opacity="0.62"/>
      <stop offset="1" stop-color="#1a1b1e" stop-opacity="0.94"/>
    </linearGradient>
  </defs>
  <rect width="${WIDTH}" height="${HEIGHT}" fill="url(#veil)"/>`
    : "";

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${WIDTH}" height="${HEIGHT}" viewBox="0 0 ${WIDTH} ${HEIGHT}">
  ${bg}
  ${coverVeil}
  <rect x="34" y="34" width="${WIDTH - 48}" height="${HEIGHT - 48}" fill="none" stroke="#fe90e8" stroke-width="2" opacity="0.55"/>
  <rect x="24" y="24" width="${WIDTH - 48}" height="${HEIGHT - 48}" fill="none" stroke="#ffffff" stroke-width="2"/>
  <rect x="72" y="66" width="18" height="18" fill="#fe90e8"/>
  <text x="104" y="86" font-family="DejaVu Sans, Liberation Sans, Arial, sans-serif" font-weight="800" font-size="30" letter-spacing="4" fill="#ffffff">COSWAIFUS ARCHIVE</text>
  <rect x="1014" y="60" width="114" height="44" rx="4" fill="#1a1b1e" stroke="#ffffff" stroke-width="2"/>
  <rect x="1017" y="63" width="114" height="44" rx="4" fill="none" stroke="#0b0b0d" stroke-width="2" transform="translate(3 3)"/>
  <text x="1071" y="91" text-anchor="middle" font-family="DejaVu Sans, Liberation Sans, Arial, sans-serif" font-weight="800" font-size="24" fill="#ffffff">18+</text>
  <line x1="72" y1="126" x2="1128" y2="126" stroke="#ffffff" stroke-opacity="0.22" stroke-width="2"/>
  <rect x="72" y="166" width="14" height="14" fill="#fe90e8"/>
  <text x="100" y="181" font-family="DejaVu Sans, Liberation Sans, Arial, sans-serif" font-weight="800" font-size="23" letter-spacing="3.5" fill="#fe90e8">${xmlText(truncate(eyebrow, 46))}</text>
  ${titleNodes}
  ${metaNodes}
  <line x1="72" y1="522" x2="1128" y2="522" stroke="#ffffff" stroke-opacity="0.22" stroke-width="2"/>
  <text x="72" y="572" font-family="DejaVu Sans, Liberation Sans, Arial, sans-serif" font-weight="500" font-size="22" fill="#949dad">${xmlText(fallbackNote ? "Coswaifus Archive · character work index" : "A dark, editorial index of fictional character works.")}</text>
  <text x="1128" y="572" text-anchor="end" font-family="DejaVu Sans, Liberation Sans, Arial, sans-serif" font-weight="600" font-size="20" fill="#949dad">Adults only · 18+</text>
</svg>`;
}

function photoFile(photo) {
  if (!photo) return null;
  const variants = photo.variants || {};
  for (const tier of ["lg", "md", "sm"]) {
    const variant = variants[tier];
    if (variant && typeof variant.file === "string") return variant.file;
  }
  return typeof photo.file === "string" ? photo.file : null;
}

function workCoverFile(work) {
  const photos = [...(work.photos || [])].sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
  const cover = photos.find((p) => p.id === work.coverPhotoId) || photos[0];
  return photoFile(cover);
}

function collectionCoverFile(collection, members) {
  if (collection.coverPhotoId) {
    for (const work of members) {
      const photo = (work.photos || []).find((p) => p.id === collection.coverPhotoId);
      if (photo) return photoFile(photo);
    }
  }
  for (const work of members) {
    const file = workCoverFile(work);
    if (file) return file;
  }
  return null;
}

function firstCoverFile(works) {
  for (const work of works || []) {
    const file = workCoverFile(work);
    if (file) return file;
  }
  return null;
}

function creatorsLine(works) {
  return (works || [])
    .map((w) => w.creator)
    .filter((v, i, a) => a.indexOf(v) === i)
    .slice(0, 2)
    .join(" · ");
}

function resolveCollectionRecord(catalog, slug) {
  const works = catalog.works || [];
  const work = works.find((w) => w.id === slug);
  if (work) return { kind: "work", work };
  const collection = (catalog.collections || []).find((c) => c.slug === slug);
  if (collection) {
    const members = works.filter((w) => w.collectionSlug === collection.slug);
    return { kind: "collection", collection, members, memberCount: members.length || collection.works || 0 };
  }
  return null;
}

function resolveTaxonomyRecord(taxonomy, kind, slug) {
  const decoded = decodeTaxonomySlug(slug);
  const rawLower = String(slug || "").toLowerCase();
  const list = kind === "creator" ? taxonomy.cosplayers : kind === "character" ? taxonomy.characters : taxonomy.tags;
  return (
    list.find((r) => r.slug.toLowerCase() === decoded) ||
    list.find((r) => r.slug.toLowerCase() === rawLower) ||
    list.find((r) => r.key === decoded) ||
    null
  );
}

/* Small bounded LRU cache (key -> { buffer, etag }). */
const LRU_LIMIT = 64;
const cardCache = new Map();

function cacheGet(key) {
  if (!cardCache.has(key)) return null;
  const value = cardCache.get(key);
  cardCache.delete(key);
  cardCache.set(key, value);
  return value;
}

function cacheSet(key, value) {
  if (cardCache.has(key)) cardCache.delete(key);
  cardCache.set(key, value);
  while (cardCache.size > LRU_LIMIT) {
    const oldest = cardCache.keys().next().value;
    cardCache.delete(oldest);
  }
}

function sanitizeSlug(raw) {
  if (typeof raw !== "string") return null;
  const slug = raw.trim();
  if (!slug || slug.length > 200) return null;
  if (/[\/\\\u0000-\u001f\u007f]/.test(slug)) return null;
  if (slug.includes("..") || slug.includes(".")) return null;
  if (!/^[\p{L}\p{N}_%+\- ]+$/u.test(slug)) return null;
  return slug;
}

async function readCoverBuffer(storage, file) {
  if (!file) return null;
  try {
    if (typeof storage.readMedia === "function") {
      const buffer = await storage.readMedia(file);
      if (buffer && buffer.length > 0) return buffer;
    }
    const resolved = storage.resolveMedia(file);
    if (!resolved) return null;
    const buffer = await fs.readFile(resolved);
    return buffer && buffer.length > 0 ? buffer : null;
  } catch {
    return null;
  }
}

async function renderCardPng({ card, coverBuffer }) {
  const solid = await sharp({
    create: { width: WIDTH, height: HEIGHT, channels: 3, background: "#1a1b1e" },
  })
    .png()
    .toBuffer();

  if (coverBuffer) {
    try {
      const resized = await sharp(coverBuffer)
        .rotate()
        .resize(WIDTH, HEIGHT, { fit: "cover", position: "attention" })
        .png()
        .toBuffer();
      const overlaySvg = buildCardSvg({ ...card, hasCover: true });
      return await sharp(resized)
        .composite([{ input: Buffer.from(overlaySvg) }])
        .png()
        .toBuffer();
    } catch {
      /* fall through to the typographic card */
    }
  }
  const svg = buildCardSvg({ ...card, hasCover: false });
  try {
    return await sharp(solid)
      .composite([{ input: Buffer.from(svg) }])
      .png()
      .toBuffer();
  } catch {
    /* last resort: plain dark plate so the endpoint never crashes */
    return solid;
  }
}

function describeCard(kind, catalog, taxonomy, slug) {
  const works = catalog.works || [];
  if (kind === "collection") {
    const record = resolveCollectionRecord(catalog, slug);
    if (!record) return null;
    if (record.kind === "work") {
      const work = record.work;
      const parts = [`By ${work.creator}`, `${TIER_LABEL[work.tier] || work.tier} tier`];
      const collection = work.collectionSlug
        ? (catalog.collections || []).find((c) => c.slug === work.collectionSlug)
        : null;
      return {
        eyebrow: collection ? `Collection · ${collection.title}` : "Collection work",
        title: work.title,
        metaLines: [parts.join(" · "), (work.tags || []).slice(0, 4).map((t) => `#${t}`).join(" ")],
        cover: workCoverFile(work),
      };
    }
    const collection = record.collection;
    const parts = [`By ${collection.creator}`];
    const tiers = (collection.tiers || []).map((t) => TIER_LABEL[t] || t).join(" / ");
    if (tiers) parts.push(`${tiers} tier${collection.tiers.length === 1 ? "" : "s"}`);
    if (record.memberCount > 0) parts.push(`${record.memberCount} work${record.memberCount === 1 ? "" : "s"}`);
    return {
      eyebrow: "Collection",
      title: collection.title,
      metaLines: [parts.join(" · "), (collection.tags || []).slice(0, 4).map((t) => `#${t}`).join(" ")],
      cover: collectionCoverFile(collection, record.members),
    };
  }
  const record = resolveTaxonomyRecord(taxonomy, kind, slug);
  if (!record) return null;
  const count = record.works.length;
  if (kind === "creator") {
    const extra = record.collections.length
      ? `${record.collections.length} collection${record.collections.length === 1 ? "" : "s"}`
      : "";
    return {
      eyebrow: "Cosplayer",
      title: record.name,
      metaLines: [`${count} work${count === 1 ? "" : "s"}`, extra],
      cover: firstCoverFile(record.works),
    };
  }
  if (kind === "character") {
    return {
      eyebrow: "Character",
      title: record.name,
      metaLines: [`${count} work${count === 1 ? "" : "s"}`, creatorsLine(record.works)],
      cover: firstCoverFile(record.works),
    };
  }
  return {
    eyebrow: "Tag",
    title: `#${record.tag}`,
    metaLines: [`${count} work${count === 1 ? "" : "s"}`, creatorsLine(record.works)],
    cover: firstCoverFile(record.works),
  };
}

export function createSeoRouter({ storage, deriveCatalog }) {
  const router = express.Router();

  const loadCatalog = async () => {
    const state = await storage.getState();
    return deriveCatalog(state);
  };

  router.get("/sitemap.xml", async (req, res) => {
    try {
      const catalog = await loadCatalog();
      const baseUrl = resolveBaseUrl(req);
      const xml = renderSitemapXml(catalog, baseUrl);
      res.setHeader("Content-Type", "application/xml; charset=utf-8");
      res.setHeader("Cache-Control", "no-store");
      res.send(xml);
    } catch {
      const baseUrl = resolveBaseUrl(req);
      res.setHeader("Content-Type", "application/xml; charset=utf-8");
      res.setHeader("Cache-Control", "no-store");
      res.send(renderSitemapXml({ works: [], collections: [], creators: [] }, baseUrl));
    }
  });

  router.get("/robots.txt", (req, res) => {
    const baseUrl = resolveBaseUrl(req);
    res.setHeader("Content-Type", "text/plain; charset=utf-8");
    res.setHeader("Cache-Control", "no-store");
    res.send(renderRobotsTxt(baseUrl));
  });

  const security = securityConfig();
  const ogLimiter = createIpRateLimiter({ max: security.ogRateMax, windowMs: security.ogRateWindowMs });

  router.get("/og/:kind/:slug.png", async (req, res) => {
    const kind = String(req.params.kind || "");
    if (!["collection", "creator", "character", "tag"].includes(kind)) {
      return res.status(404).json({ error: { code: "not_found", message: "OG card not found" } });
    }
    const slug = sanitizeSlug(req.params.slug);
    if (!slug) {
      return res.status(400).json({ error: { code: "invalid_slug", message: "Invalid OG card slug" } });
    }

    const ip = req.ip || (req.socket && req.socket.remoteAddress) || "unknown";
    const limited = ogLimiter(ip);
    if (limited.limited) {
      res.setHeader("Retry-After", String(limited.retryAfter));
      return res.status(429).type("text/plain").send("Too many OG card requests\n");
    }

    try {
      const catalog = await loadCatalog();
      const taxonomy = buildTaxonomy(catalog);
      const described = describeCard(kind, catalog, taxonomy, slug);
      /*
       * Unknown slugs share ONE cached fallback card. Rendering (and caching)
       * a distinct PNG per random slug would let anyone fill the LRU and burn
       * CPU by requesting arbitrary paths.
       */
      const card = described
        ? described
        : {
            eyebrow: kind === "collection" ? "Collection" : kind === "creator" ? "Cosplayer" : kind === "character" ? "Character" : "Tag",
            title: "Not in the archive yet",
            metaLines: ["Not indexed yet"],
            cover: null,
            fallbackNote: true,
          };
      const fingerprint = described
        ? JSON.stringify([kind, slug, card])
        : JSON.stringify([kind, "fallback", card]);
      const key = `card:${kind}:${described ? slug : "*"}:${createHash("sha1").update(fingerprint).digest("hex")}`;

      let cached = cacheGet(key);
      if (!cached) {
        const coverBuffer = await readCoverBuffer(storage, card.cover);
        const buffer = await renderCardPng({ card, coverBuffer });
        const etag = `"${createHash("sha1").update(buffer).digest("hex")}"`;
        cached = { buffer, etag };
        cacheSet(key, cached);
      }

      res.setHeader("Content-Type", "image/png");
      res.setHeader("Cache-Control", "public, max-age=3600");
      res.setHeader("ETag", cached.etag);
      if (req.headers["if-none-match"] && String(req.headers["if-none-match"]).split(",").some((v) => v.trim() === cached.etag)) {
        return res.status(304).end();
      }
      return res.send(cached.buffer);
    } catch (err) {
      console.warn(`[coswaifus] og card failed: ${err && err.message ? err.message : "unknown error"}`);
      return res.status(500).type("text/plain").send("OG image unavailable\n");
    }
  });

  return router;
}

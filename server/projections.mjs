/*
 * Shared catalog projections used by every data driver (local disk,
 * R2/S3 object store, Supabase/PostgREST).
 *
 * The projections produce exactly the same JSON shape that `server/storage.mjs`
 * produced in local mode, so the frontend (`src/archive/*`), Seo/OG cards and
 * taxonomy keep working unchanged regardless of the active data driver.
 */
import { VARIANT_TIERS } from "./images.mjs";

function sortedPhotos(work) {
  return [...(work.photos || [])].sort((a, b) => a.order - b.order);
}

export function mediaPublicUrl(file, objectStore) {
  if (objectStore) {
    try {
      return objectStore.publicUrl(`media/${file}`);
    } catch {
      return `/media/${file}`;
    }
  }
  return `/media/${file}`;
}

export function publicVariants(variants, objectStore) {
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
      url: mediaPublicUrl(variant.file, objectStore),
    };
  }
  return out;
}

export function publicWork(work, objectStore = null) {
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
      variants: publicVariants(p.variants, objectStore),
      addedAt: p.addedAt,
      order: p.order,
      url: mediaPublicUrl(p.file, objectStore),
    })),
    coverPhotoId: work.coverPhotoId ?? null,
  };
  if (coverPhoto) out.cover = mediaPublicUrl(coverPhoto.file, objectStore);
  return out;
}

export function publicCollection(c, works, objectStore = null) {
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

function tagCountsFromCatalog({ works, collections }) {
  const tagCounts = new Map();
  for (const w of works) for (const tag of w.tags) tagCounts.set(tag, (tagCounts.get(tag) || 0) + 1);
  for (const c of collections) for (const tag of c.tags) tagCounts.set(tag, (tagCounts.get(tag) || 0) + 1);
  return tagCounts;
}

export function deriveCatalog({ works = [], collections = [] }) {
  const catalogWorks = works.map((w) => publicWork(w));
  const catalogCollections = collections.map((c) => publicCollection(c, catalogWorks));

  const trending = [...catalogWorks].sort((a, b) => b.views - a.views || b.addedAt - a.addedAt).slice(0, 10);
  const recentlyUpdated = [...catalogWorks]
    .sort((a, b) => (b.updatedAt || b.addedAt) - (a.updatedAt || a.addedAt))
    .slice(0, 12);

  const creatorMap = new Map();
  for (const w of catalogWorks) {
    const key = w.creator.toLowerCase();
    const existing = creatorMap.get(key) || {
      slug: slugifyCreator(w.creator),
      name: w.creator,
      works: 0,
      views: 0,
    };
    existing.works += 1;
    existing.views += w.views || 0;
    creatorMap.set(key, existing);
  }
  const creators = [...creatorMap.values()].sort((a, b) => b.works - a.works || a.name.localeCompare(b.name));

  const popularTags = [...tagCountsFromCatalog({ works: catalogWorks, collections: catalogCollections }).entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, 20)
    .map(([tag]) => tag);

  return { works: catalogWorks, collections: catalogCollections, creators, trending, recentlyUpdated, popularTags };
}

function slugifyCreator(creator) {
  const base = String(creator || "")
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return base || "creator";
}

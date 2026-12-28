/*
 * Coswaifus Archive taxonomy derivations.
 *
 * The archive has no dedicated creator/character/tag records of its own, so the
 * three detail routes (`/cosplayers/:slug`, `/characters/:slug`, `/tags/:slug`)
 * derive their profiles from the catalog the rest of the app already reads:
 *
 *   - Cosplayer: `work.creator` (name, works, views), merged with the server's
 *     `catalog.creators` slugs and the creator's `catalog.collections`.
 *   - Character: `work.character` when present, otherwise the title of the
 *     work's collection (`work.collectionSlug` -> `catalog.collections`),
 *     otherwise a `character: <name>` tag. Works with none of these are not
 *     grouped under a character.
 *   - Tag: `work.tags` plus `collection.tags` (a collection tag pulls in the
 *     works that belong to that collection).
 *
 * Everything here is pure and side-effect free so the routes stay cheap to
 * re-derive whenever the catalog changes.
 */
import {
  type ArchiveCatalog,
  type ArchiveCollection,
  type ArchiveWork,
  type Tier,
} from "./archiveData";

export type TaxonomyKind = "cosplayer" | "character" | "tag";

export interface TaxonomyEntry {
  label: string;
  slug: string;
  count: number;
}

export interface TaxonomyProfile {
  kind: TaxonomyKind;
  slug: string;
  name: string;
  /* Only ever a real description from the catalog; never invented copy. */
  blurb: string;
  works: ArchiveWork[];
  views: number;
  tierCounts: Record<Tier, number>;
  tags: TaxonomyEntry[];
  cosplayers: TaxonomyEntry[];
  characters: TaxonomyEntry[];
  collections: ArchiveCollection[];
}

interface CosplayerRecord {
  key: string;
  slug: string;
  name: string;
  works: ArchiveWork[];
  collections: ArchiveCollection[];
}

interface CharacterRecord {
  key: string;
  slug: string;
  name: string;
  works: ArchiveWork[];
}

interface TagRecord {
  key: string;
  slug: string;
  tag: string;
  works: ArchiveWork[];
}

export interface TaxonomyIndex {
  works: ArchiveWork[];
  collections: Map<string, ArchiveCollection>;
  cosplayers: CosplayerRecord[];
  characters: CharacterRecord[];
  tags: TagRecord[];
}

/* Mirrors the server's slugify so derived slugs line up with API slugs. */
export function slugifyTaxonomy(text: string, fallback: string): string {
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

export function normalizeTag(raw: string): string {
  return String(raw || "")
    .trim()
    .replace(/^#+/, "")
    .toLowerCase();
}

/* Tags keep their text in the URL: slugified when ASCII, percent-encoded otherwise. */
export function tagSlug(tag: string): string {
  const normalized = normalizeTag(tag);
  if (!normalized) return "";
  return slugifyTaxonomy(normalized, "") || encodeURIComponent(normalized);
}

export function decodeTaxonomySlug(raw: string | undefined | null): string {
  if (!raw) return "";
  let value = raw;
  try {
    value = decodeURIComponent(raw);
  } catch {
    /* keep the raw value when it is not valid percent-encoding */
  }
  return value.trim().toLowerCase().replace(/^#+/, "");
}

const CHARACTER_TAG = /^character\s*[:/]\s*(.+)$/i;

/* Resolve the character a work belongs to, using catalog fields only. */
export function deriveCharacterName(
  work: ArchiveWork,
  collections: Map<string, ArchiveCollection>,
): string | null {
  const explicit = typeof work.character === "string" ? work.character.trim() : "";
  if (explicit) return explicit;

  if (work.collectionSlug) {
    const collection = collections.get(work.collectionSlug);
    const title = collection?.title?.trim();
    if (title) return title;
  }

  for (const raw of work.tags ?? []) {
    const match = CHARACTER_TAG.exec(String(raw).trim());
    const name = match?.[1]?.trim();
    if (name) return name;
  }

  return null;
}

function ensureCosplayer(
  map: Map<string, CosplayerRecord>,
  slugHints: Map<string, string>,
  name: string,
): CosplayerRecord {
  const key = name.toLowerCase();
  let record = map.get(key);
  if (!record) {
    record = {
      key,
      slug: slugHints.get(key) || slugifyTaxonomy(name, "creator"),
      name,
      works: [],
      collections: [],
    };
    map.set(key, record);
  }
  return record;
}

export function buildTaxonomyIndex(catalog: ArchiveCatalog): TaxonomyIndex {
  const collections = new Map<string, ArchiveCollection>();
  catalog.collections.forEach((collection) => collections.set(collection.slug, collection));

  const slugHints = new Map<string, string>();
  catalog.creators.forEach((creator) => slugHints.set(creator.name.toLowerCase(), creator.slug));

  const works = catalog.works;

  const cosplayerMap = new Map<string, CosplayerRecord>();
  catalog.creators.forEach((creator) => ensureCosplayer(cosplayerMap, slugHints, creator.name));
  catalog.collections.forEach((collection) => {
    ensureCosplayer(cosplayerMap, slugHints, collection.creator).collections.push(collection);
  });
  works.forEach((work) => {
    ensureCosplayer(cosplayerMap, slugHints, work.creator).works.push(work);
  });

  const characterMap = new Map<string, CharacterRecord>();
  works.forEach((work) => {
    const name = deriveCharacterName(work, collections);
    if (!name) return;
    const key = name.toLowerCase();
    let record = characterMap.get(key);
    if (!record) {
      record = {
        key,
        slug: slugifyTaxonomy(name, "character") || encodeURIComponent(key),
        name,
        works: [],
      };
      characterMap.set(key, record);
    }
    record.works.push(work);
  });

  const tagMap = new Map<string, TagRecord>();
  const ensureTag = (raw: string): TagRecord | null => {
    const tag = normalizeTag(raw);
    if (!tag) return null;
    let record = tagMap.get(tag);
    if (!record) {
      record = { key: tag, slug: tagSlug(tag), tag, works: [] };
      tagMap.set(tag, record);
    }
    return record;
  };
  works.forEach((work) => {
    (work.tags ?? []).forEach((raw) => {
      const record = ensureTag(raw);
      if (record && !record.works.includes(work)) record.works.push(work);
    });
  });
  catalog.collections.forEach((collection) => {
    (collection.tags ?? []).forEach((raw) => {
      const record = ensureTag(raw);
      if (!record) return;
      works
        .filter((work) => work.collectionSlug === collection.slug)
        .forEach((work) => {
          if (!record.works.includes(work)) record.works.push(work);
        });
    });
  });

  return {
    works,
    collections,
    cosplayers: [...cosplayerMap.values()].sort(
      (a, b) => b.works.length - a.works.length || a.name.localeCompare(b.name),
    ),
    characters: [...characterMap.values()].sort(
      (a, b) => b.works.length - a.works.length || a.name.localeCompare(b.name),
    ),
    tags: [...tagMap.values()].sort(
      (a, b) => b.works.length - a.works.length || a.tag.localeCompare(b.tag),
    ),
  };
}

export function cosplayerSlugFor(name: string, catalog: ArchiveCatalog): string {
  const key = name.toLowerCase();
  const known = catalog.creators.find((creator) => creator.name.toLowerCase() === key);
  return known?.slug || slugifyTaxonomy(name, "creator");
}

export function characterSlugFor(name: string): string {
  return slugifyTaxonomy(name, "character") || encodeURIComponent(name.toLowerCase());
}

export function tagPath(tag: string): string {
  return `/tags/${tagSlug(tag)}`;
}

export function cosplayerPath(name: string, catalog: ArchiveCatalog): string {
  return `/cosplayers/${cosplayerSlugFor(name, catalog)}`;
}

export function characterPath(name: string): string {
  return `/characters/${characterSlugFor(name)}`;
}

function countEntries(
  pairs: Iterable<[string, TaxonomyEntry]>,
  limit: number,
): TaxonomyEntry[] {
  return [...pairs]
    .map(([, entry]) => entry)
    .sort((a, b) => b.count - a.count || a.label.localeCompare(b.label))
    .slice(0, limit);
}

function bump(
  map: Map<string, TaxonomyEntry>,
  label: string,
  slug: string,
): void {
  const key = slug.toLowerCase();
  const existing = map.get(key);
  if (existing) existing.count += 1;
  else map.set(key, { label, slug, count: 1 });
}

function profileFromWorks(
  kind: TaxonomyKind,
  slug: string,
  name: string,
  blurb: string,
  works: ArchiveWork[],
  ownCollections: ArchiveCollection[],
  index: TaxonomyIndex,
): TaxonomyProfile {
  const tierCounts: Record<Tier, number> = { innocent: 0, lewd: 0, sinful: 0 };
  let views = 0;
  const tagEntries = new Map<string, TaxonomyEntry>();
  const cosplayerEntries = new Map<string, TaxonomyEntry>();
  const characterEntries = new Map<string, TaxonomyEntry>();

  works.forEach((work) => {
    tierCounts[work.tier] = (tierCounts[work.tier] ?? 0) + 1;
    views += Number.isFinite(work.views) ? work.views : 0;

    (work.tags ?? []).forEach((raw) => {
      const tag = normalizeTag(raw);
      if (tag) bump(tagEntries, tag, tagSlug(tag));
    });

    if (kind !== "cosplayer") {
      const cosplayer = index.cosplayers.find((entry) => entry.key === work.creator.toLowerCase());
      if (cosplayer) bump(cosplayerEntries, cosplayer.name, cosplayer.slug);
    }

    if (kind !== "character") {
      const character = deriveCharacterName(work, index.collections);
      if (character) bump(characterEntries, character, characterSlugFor(character));
    }
  });

  if (kind === "tag") {
    /* A tag page's tag cloud is about what else appears alongside it. */
    tagEntries.delete(slug.toLowerCase());
  }

  const profileSlug = slug.toLowerCase();
  cosplayerEntries.delete(profileSlug);
  characterEntries.delete(profileSlug);

  return {
    kind,
    slug,
    name,
    blurb,
    works,
    views,
    tierCounts,
    tags: countEntries(tagEntries, 16),
    cosplayers: countEntries(cosplayerEntries, 8),
    characters: countEntries(characterEntries, 8),
    collections: ownCollections,
  };
}

function findRecord<T extends { key: string; slug: string }>(
  records: T[],
  decoded: string,
): T | null {
  if (!decoded) return null;
  return (
    records.find((record) => record.slug.toLowerCase() === decoded) ||
    records.find((record) => record.key === decoded) ||
    null
  );
}

export function resolveTaxonomyProfile(
  index: TaxonomyIndex,
  kind: TaxonomyKind,
  rawSlug: string | undefined,
): TaxonomyProfile | null {
  const decoded = decodeTaxonomySlug(rawSlug);
  if (!decoded) return null;

  if (kind === "cosplayer") {
    const record = findRecord(index.cosplayers, decoded);
    if (!record) return null;
    const blurb =
      record.collections.find((collection) => collection.description?.trim())?.description?.trim() ??
      "";
    return profileFromWorks(
      kind,
      record.slug,
      record.name,
      blurb,
      record.works,
      record.collections,
      index,
    );
  }

  if (kind === "character") {
    const record = findRecord(index.characters, decoded);
    if (!record) return null;
    const collectionSlugs = new Set(
      record.works.map((work) => work.collectionSlug).filter((slug): slug is string => Boolean(slug)),
    );
    const ownCollections = [...collectionSlugs]
      .map((slug) => index.collections.get(slug))
      .filter((collection): collection is ArchiveCollection => Boolean(collection));
    const blurb =
      ownCollections.find((collection) => collection.description?.trim())?.description?.trim() ?? "";
    return profileFromWorks(
      kind,
      record.slug,
      record.name,
      blurb,
      record.works,
      ownCollections,
      index,
    );
  }

  const record = findRecord(index.tags, decoded);
  if (!record) return null;
  return profileFromWorks(kind, record.slug, `#${record.tag}`, "", record.works, [], index);
}

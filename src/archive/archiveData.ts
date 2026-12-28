export type Tier = "innocent" | "lewd" | "sinful";
export type TierFilter = "all" | Tier;

export type PhotoVariantTier = "sm" | "md" | "lg";

/* One generated responsive WebP variant (served from `/media/<file>`). */
export interface ArchivePhotoVariant {
  file: string;
  width: number;
  height: number;
  bytes?: number;
  /* Present on API responses; same as `/media/<file>`. */
  url?: string;
}

/* One uploaded image belonging to a work. `file` is a generated basename
 * served at `/media/<file>` (use `mediaUrl` from archiveApi.ts). */
export interface ArchivePhoto {
  id: string;
  file: string;
  originalName?: string;
  width?: number;
  height?: number;
  bytes?: number;
  /* Generated sm (~480w) / md (~960w) / lg (~1600w) WebP variants. */
  variants?: Partial<Record<PhotoVariantTier, ArchivePhotoVariant>>;
  dominantColor?: string;
  addedAt: number;
  order: number;
  /* Present on API responses; same as `/media/<file>`. */
  url?: string;
}

export interface ArchiveWork {
  id: string;
  title: string;
  creator: string;
  /* Optional character name. When absent, character profiles fall back to the
   * collection title or a `character: <name>` tag (see archiveTaxonomy.ts). */
  character?: string;
  tier: Tier;
  views: number;
  /* Optional synthetic ordering hint used by the "Newest" sort. No dates ship. */
  addedAt?: number;
  /* Locally-hosted cover path derived from coverPhotoId on API responses. Never a hotlink. */
  cover?: string;
  /* Uploaded photos, ordered by `order`. Always present on API/catalog data. */
  photos: ArchivePhoto[];
  coverPhotoId?: string | null;
  description?: string;
  tags?: string[];
  collectionSlug?: string | null;
  updatedAt?: number;
}

export interface ArchiveCollection {
  slug: string;
  title: string;
  creator: string;
  tiers: Tier[];
  works: number;
  views: number;
  description?: string;
  tags?: string[];
  coverPhotoId?: string | null;
  addedAt?: number;
  updatedAt?: number;
}

export interface ArchiveCreator {
  slug: string;
  name: string;
  works: number;
  views: number;
}

/*
 * The single shape every archive page reads. The live store (archiveStore.ts)
 * returns the seed below unless a test/fixture override is present under
 * CATALOG_STORAGE_KEY, so the UI can be exercised without shipping content.
 */
export interface ArchiveCatalog {
  works: ArchiveWork[];
  trending: ArchiveWork[];
  recentlyUpdated: ArchiveWork[];
  collections: ArchiveCollection[];
  creators: ArchiveCreator[];
  popularTags: string[];
}

export type SortKey = "newest" | "views" | "title";

export const SORT_OPTIONS: { id: SortKey; label: string }[] = [
  { id: "newest", label: "Newest" },
  { id: "views", label: "Most viewed" },
  { id: "title", label: "A–Z" },
];

export const SORT_IDS = SORT_OPTIONS.map((item) => item.id);

export const TIER_LABEL: Record<Tier, string> = {
  innocent: "Innocent",
  lewd: "Lewd",
  sinful: "Sinful",
};

export const TIER_FILTERS: { id: TierFilter; label: string }[] = [
  { id: "all", label: "All" },
  { id: "innocent", label: "Innocent" },
  { id: "lewd", label: "Lewd" },
  { id: "sinful", label: "Sinful" },
];

/* localStorage keys shared with the store and (temporary) verification fixtures. */
export {
  AGE_OK_STORAGE_KEY,
  CATALOG_REVISION_KEY,
  CATALOG_STORAGE_KEY,
  FAVORITES_STORAGE_KEY,
  LEGACY_AGE_OK_STORAGE_KEY,
  LEGACY_CATALOG_REVISION_KEY,
  LEGACY_CATALOG_STORAGE_KEY,
  LEGACY_FAVORITES_STORAGE_KEY,
  LEGACY_SESSION_STORAGE_KEY,
  SESSION_STORAGE_KEY,
} from "./archiveStorage";

/*
 * The archive is intentionally empty for now. These document lists are the
 * single source the pages read from, so filling them later is all it takes to
 * turn the placeholder UI into a real one.
 */
export const WORKS: ArchiveWork[] = [];
export const TRENDING: ArchiveWork[] = [];
export const RECENTLY_UPDATED: ArchiveWork[] = [];
export const COLLECTIONS: ArchiveCollection[] = [];
export const CREATORS: ArchiveCreator[] = [];
export const POPULAR_TAGS: string[] = [];

export const SEED_CATALOG: ArchiveCatalog = {
  works: WORKS,
  trending: TRENDING,
  recentlyUpdated: RECENTLY_UPDATED,
  collections: COLLECTIONS,
  creators: CREATORS,
  popularTags: POPULAR_TAGS,
};

/* Placeholder skeleton counts, not content. */
export const SKELETON_CARDS = 8;
export const TRENDING_ROWS = 10;
export const RECENT_CARDS = 5;
export const STRIP_THUMBS = 6;
export const RELATED_CARDS = 4;

/* Home grid page size; the pagination control reads this. */
export const PAGE_SIZE = 12;

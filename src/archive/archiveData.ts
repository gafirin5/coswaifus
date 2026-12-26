export type Tier = "innocent" | "lewd" | "sinful";
export type TierFilter = "all" | Tier;

export interface ArchiveWork {
  id: string;
  title: string;
  creator: string;
  tier: Tier;
  views: number;
  /* Optional synthetic ordering hint used by the "Newest" sort. No dates ship. */
  addedAt?: number;
  /* Reserved for a future locally-hosted cover. Never a hotlink. */
  cover?: string;
}

export interface ArchiveCollection {
  slug: string;
  title: string;
  creator: string;
  tiers: Tier[];
  works: number;
  views: number;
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
export const CATALOG_STORAGE_KEY = "umbra:archive:catalog";
export const FAVORITES_STORAGE_KEY = "umbra:archive:favorites";
export const SESSION_STORAGE_KEY = "umbra:archive:session";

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

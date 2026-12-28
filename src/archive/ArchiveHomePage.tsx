import { Link, useSearchParams } from "react-router-dom";
import {
  ArrowUpRightIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  CloseIcon,
  ImageIcon,
  SearchIcon,
  TagIcon,
} from "./ArchiveIcons";
import {
  CoverImage,
  RecentCardSkeleton,
  SkeletonLine,
  TrendingRowSkeleton,
  WorkCard,
  WorkCardSkeleton,
  formatCount,
  serial,
  workCoverPhoto,
  workCoverUrl,
} from "./ArchiveBits";
import {
  PAGE_SIZE,
  RECENT_CARDS,
  SKELETON_CARDS,
  SORT_IDS,
  SORT_OPTIONS,
  TIER_FILTERS,
  TIER_LABEL,
  TRENDING_ROWS,
  type ArchiveWork,
  type SortKey,
  type TierFilter,
} from "./archiveData";
import { useCatalog } from "./archiveStore";

const TIER_IDS = TIER_FILTERS.map((item) => item.id);

function compareWorks(a: ArchiveWork, b: ArchiveWork, sort: SortKey): number {
  if (sort === "views") return b.views - a.views;
  if (sort === "title") return a.title.localeCompare(b.title);
  /* newest: addedAt descending, stable by title otherwise */
  const da = a.addedAt ?? 0;
  const db = b.addedAt ?? 0;
  if (db !== da) return db - da;
  return a.title.localeCompare(b.title);
}

function matchesQuery(work: ArchiveWork, query: string): boolean {
  if (!query) return true;
  const q = query.toLowerCase();
  const tags = work.tags ?? [];
  return (
    work.title.toLowerCase().includes(q) ||
    work.creator.toLowerCase().includes(q) ||
    work.tier.toLowerCase().includes(q) ||
    tags.some((tag) => tag.toLowerCase().includes(q)) ||
    (work.description ?? "").toLowerCase().includes(q) ||
    (work.collectionSlug ?? "").toLowerCase().includes(q)
  );
}

export default function ArchiveHomePage() {
  const catalog = useCatalog();
  const works = catalog.works;

  const [params, setParams] = useSearchParams();
  const query = params.get("q")?.trim() ?? "";
  const tierParam = params.get("tier");
  const tier: TierFilter = TIER_IDS.includes(tierParam as TierFilter)
    ? (tierParam as TierFilter)
    : "all";
  const sortParam = params.get("sort");
  const sort: SortKey = SORT_IDS.includes(sortParam as SortKey)
    ? (sortParam as SortKey)
    : "newest";
  const rawPage = Number.parseInt(params.get("page") ?? "1", 10);
  const page = Number.isFinite(rawPage) && rawPage > 0 ? rawPage : 1;

  const filtered = works
    .filter((work) => (tier === "all" || work.tier === tier) && matchesQuery(work, query))
    .slice()
    .sort((a, b) => compareWorks(a, b, sort));

  const totalPages = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
  const safePage = Math.min(page, totalPages);
  const pageStart = (safePage - 1) * PAGE_SIZE;
  const pageWorks = filtered.slice(pageStart, pageStart + PAGE_SIZE);

  const tierCount = (id: TierFilter) =>
    works.filter((work) => (id === "all" || work.tier === id) && matchesQuery(work, query))
      .length;

  const creatorCount = new Set([
    ...works.map((work) => work.creator),
    ...catalog.collections.map((collection) => collection.creator),
  ]).size;

  function updateParams(mutate: (next: URLSearchParams) => void, resetPage = true) {
    const next = new URLSearchParams(params);
    mutate(next);
    if (resetPage) next.delete("page");
    setParams(next, { replace: true });
  }

  function setTier(nextTier: TierFilter) {
    updateParams((next) => {
      if (nextTier === "all") next.delete("tier");
      else next.set("tier", nextTier);
    });
  }

  function setSort(nextSort: SortKey) {
    updateParams((next) => {
      if (nextSort === "newest") next.delete("sort");
      else next.set("sort", nextSort);
    });
  }

  function goToPage(target: number) {
    const clamped = Math.min(Math.max(1, target), totalPages);
    updateParams((next) => {
      if (clamped <= 1) next.delete("page");
      else next.set("page", String(clamped));
    }, false);
  }

  function clearSearch() {
    updateParams((next) => next.delete("q"));
  }

  function clearAllFilters() {
    setParams(new URLSearchParams(), { replace: true });
  }

  const isFiltered = query !== "" || tier !== "all";
  const hasContent = works.length > 0;

  return (
    <>
      <section className="u-hero" aria-labelledby="u-hero-title">
        <div className="u-shell">
          <div className="u-hero-copy">
            <h1 id="u-hero-title" className="u-hero-title">
              A quiet index of <span className="u-hero-title-accent">character works</span>.
            </h1>
            <p className="u-hero-sub">
              {works.length > 0
                ? `A living index of ${works.length} character work${works.length === 1 ? "" : "s"} across ${catalog.collections.length} collection${catalog.collections.length === 1 ? "" : "s"}, arranged for slow browsing.`
                : "Coswaifus is a placeholder archive: collections, tiers and creator pages, arranged for slow browsing. Nothing has been published yet."}
            </p>
            <div className="u-hero-actions">
              <Link to="/collection/preview" className="u-btn u-btn-primary">
                Open the collection preview
                <ArrowUpRightIcon />
              </Link>
              <span className="u-hero-badge">
                <TagIcon />
                {works.length > 0 ? "Catalog synced live" : "Placeholder character index"}
              </span>
            </div>
            <dl className="u-hero-stats">
              <div>
                <dt>Works</dt>
                <dd>{serial(works.length)}</dd>
              </div>
              <div>
                <dt>Collections</dt>
                <dd>{serial(catalog.collections.length)}</dd>
              </div>
              <div>
                <dt>Creators</dt>
                <dd>{serial(creatorCount)}</dd>
              </div>
            </dl>
          </div>
        </div>
      </section>

      <section
        id="collections"
        className="u-section u-shell"
        aria-labelledby="u-collections-title"
      >
        <div className="u-section-head">
          <div className="u-section-title-group">
            <span className="u-section-bar" aria-hidden="true" />
            <h2 id="u-collections-title">The collections</h2>
            <span className="u-section-count" aria-hidden="true">
              {filtered.length}
            </span>
          </div>
          <span className="u-section-meta">
            {serial(works.length)} works · {serial(filtered.length)} shown
          </span>
        </div>

        <div className="u-filterbar">
          <div className="u-tabs" role="group" aria-label="Filter collections by tier">
            {TIER_FILTERS.map((item) => (
              <button
                key={item.id}
                type="button"
                className="u-tab"
                aria-label={`${item.label}: ${tierCount(item.id)} works`}
                aria-pressed={tier === item.id}
                onClick={() => setTier(item.id)}
              >
                {item.label}
                <span className="u-tab-count" aria-hidden="true">
                  {tierCount(item.id)}
                </span>
              </button>
            ))}
          </div>
          <div className="u-filter-right">
            {hasContent ? (
              <label className="u-sort">
                <span className="u-sort-label">Sort</span>
                <select
                  value={sort}
                  aria-label="Sort works"
                  onChange={(event) => setSort(event.target.value as SortKey)}
                >
                  {SORT_OPTIONS.map((option) => (
                    <option key={option.id} value={option.id}>
                      {option.label}
                    </option>
                  ))}
                </select>
              </label>
            ) : null}
            <span className="u-filter-note">
              {query
                ? `Search “${query}”`
                : tier !== "all"
                  ? `${TIER_LABEL[tier as Exclude<TierFilter, "all">]} tier`
                  : "Newest first"}
            </span>
          </div>
        </div>

        {!hasContent ? (
          <div className="u-grid">
            {Array.from({ length: SKELETON_CARDS }, (_, index) => (
              <WorkCardSkeleton key={index} index={index} />
            ))}
          </div>
        ) : filtered.length === 0 ? (
          <div className="u-noresults" role="status">
            <span className="u-noresults-icon" aria-hidden="true">
              <SearchIcon />
            </span>
            <h3 className="u-noresults-title">
              {query ? `Nothing matches “${query}”` : `No works in ${TIER_LABEL[tier as "innocent"]} yet`}
            </h3>
            <p className="u-noresults-text">
              {query
                ? "Try a different title, creator, or tier. Every published work is searchable by name."
                : "This tier has no published works. Switch back to All to see the full index."}
            </p>
            <div className="u-noresults-actions">
              {query ? (
                <button type="button" className="u-btn u-btn-ghost" onClick={clearSearch}>
                  <CloseIcon />
                  Clear search
                </button>
              ) : null}
              {tier !== "all" ? (
                <button type="button" className="u-btn u-btn-ghost" onClick={() => setTier("all")}>
                  Show all tiers
                </button>
              ) : null}
              {query && tier !== "all" ? (
                <button type="button" className="u-link u-link-button" onClick={clearAllFilters}>
                  Reset filters
                </button>
              ) : null}
            </div>
          </div>
        ) : (
          <div className="u-grid">
            {pageWorks.map((work, index) => (
              <WorkCard key={work.id} work={work} index={pageStart + index} />
            ))}
          </div>
        )}

        <p className="u-empty-note">
          {!hasContent
            ? "The archive is empty. Placeholder cards show how works will appear."
            : isFiltered
              ? `Showing ${filtered.length} of ${works.length} works.`
              : `${serial(works.length)} works in the index.`}
          {!hasContent ? (
            <Link to="/info" className="u-link u-link-button u-link-inline">
              About the archive
            </Link>
          ) : null}
        </p>

        <nav className="u-pagination" aria-label="Pagination">
          <span className="u-page-status" aria-live="polite">
            {filtered.length === 0
              ? "0 results"
              : `Showing ${pageStart + 1}–${pageStart + pageWorks.length} of ${filtered.length}`}
          </span>
          <div className="u-page-controls">
            <button
              type="button"
              className="u-page-btn"
              disabled={safePage <= 1}
              aria-label="Previous page"
              onClick={() => goToPage(safePage - 1)}
            >
              <ChevronLeftIcon />
            </button>
            <span className="u-page-current" aria-hidden="true">
              {safePage} / {totalPages}
            </span>
            <button
              type="button"
              className="u-page-btn"
              disabled={safePage >= totalPages}
              aria-label="Next page"
              onClick={() => goToPage(safePage + 1)}
            >
              <ChevronRightIcon />
            </button>
          </div>
        </nav>
      </section>

      <section className="u-section u-shell" aria-labelledby="u-trending-title">
        <div className="u-section-head">
          <div className="u-section-title-group">
            <span className="u-section-bar" aria-hidden="true" />
            <h2 id="u-trending-title">Weekly trending</h2>
            <span className="u-section-count" aria-hidden="true">
              {catalog.trending.length}
            </span>
          </div>
          <span className="u-section-meta">
            {catalog.trending.length > 0 ? "Top 10 · resets Monday" : "Empty chart"}
          </span>
        </div>

        <span className="u-visually-hidden">
          {catalog.trending.length === 0 ? "No trending works yet." : "Trending works this week."}
        </span>
        {catalog.trending.length === 0 ? (
          <ol className="u-trending">
            {Array.from({ length: TRENDING_ROWS }, (_, index) => (
              <TrendingRowSkeleton key={index} rank={index + 1} />
            ))}
          </ol>
        ) : (
          <ol className="u-trending">
            {catalog.trending.slice(0, 10).map((work, index) => (
              <li key={work.id} className="u-trend-row">
                <span className="u-trend-rank">{String(index + 1).padStart(2, "0")}</span>
                <span className="u-trend-thumb u-cover u-tint-2">
                  <CoverImage
                    src={workCoverUrl(work)}
                    photo={workCoverPhoto(work)}
                    alt={`${work.title} by ${work.creator}`}
                  />
                </span>
                <span className="u-trend-info">
                  <Link to={`/collection/${work.id}`} className="u-trend-title">
                    {work.title}
                  </Link>
                  <span className="u-trend-meta">{work.creator}</span>
                  <span className="u-trend-views">{formatCount(work.views)} views</span>
                </span>
              </li>
            ))}
          </ol>
        )}
        <p className="u-empty-note">
          {catalog.trending.length === 0
            ? "The chart stays empty until works are published."
            : "Ranked by views over the last seven days."}
        </p>
      </section>

      <section className="u-section u-shell" aria-labelledby="u-recent-title">
        <div className="u-section-head">
          <div className="u-section-title-group">
            <span className="u-section-bar" aria-hidden="true" />
            <h2 id="u-recent-title">Recently updated</h2>
            <span className="u-section-count" aria-hidden="true">
              {catalog.recentlyUpdated.length}
            </span>
          </div>
          <span className="u-section-meta">
            {serial(catalog.recentlyUpdated.length)} updated
          </span>
        </div>

        <span className="u-visually-hidden">
          {catalog.recentlyUpdated.length === 0
            ? "No recent updates yet."
            : "Recently updated works."}
        </span>
        {catalog.recentlyUpdated.length === 0 ? (
          <ul className="u-recent">
            {Array.from({ length: RECENT_CARDS }, (_, index) => (
              <RecentCardSkeleton key={index} index={index} />
            ))}
          </ul>
        ) : (
          <ul className="u-recent">
            {catalog.recentlyUpdated.map((work) => (
              <li key={work.id} className="u-recent-card">
                <Link
                  to={`/collection/${work.id}`}
                  className="u-cover u-tint-1"
                  aria-label={`Open ${work.title}`}
                >
                  <span className="u-cover-ring" aria-hidden="true" />
                  <CoverImage
                    src={workCoverUrl(work)}
                    photo={workCoverPhoto(work)}
                    alt={`${work.title} by ${work.creator}`}
                  />
                  {!workCoverUrl(work) ? (
                    <span className="u-cover-mark" aria-hidden="true">
                      <ImageIcon />
                    </span>
                  ) : null}
                </Link>
                <span className="u-recent-title">{work.title}</span>
                <span className="u-recent-meta">{work.creator}</span>
              </li>
            ))}
          </ul>
        )}
        <p className="u-empty-note">
          {catalog.recentlyUpdated.length === 0 ? "No updates yet." : "Latest first."}
        </p>
      </section>

      <section className="u-section u-shell" aria-labelledby="u-about-title">
        <div className="u-section-head">
          <div className="u-section-title-group">
            <span className="u-section-bar" aria-hidden="true" />
            <h2 id="u-about-title">About this index</h2>
          </div>
          <span className="u-section-meta">
            {works.length > 0 ? "Live catalog" : "Placeholder content"}
          </span>
        </div>
        <div className="u-about">
          {works.length > 0 ? (
            <p>
              Entries come from the archive catalog. Covers are uploaded originals served from
              this site, and directories, charts and search stay in sync with Studio.
            </p>
          ) : (
            <>
              <p>
                Every entry is intentionally blank. Covers are drawn with gradients, badges use
                neutral tier labels, and the counts read zero until a real catalog is connected.
              </p>
              <SkeletonLine width={92} />
              <SkeletonLine width={74} />
              <SkeletonLine width={83} />
            </>
          )}
        </div>
      </section>
    </>
  );
}

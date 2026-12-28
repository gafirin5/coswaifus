import { useMemo, useState } from "react";
import { Link } from "react-router-dom";
import {
  ArrowUpRightIcon,
  ChevronRightIcon,
  EyeIcon,
  FlameIcon,
  ImageIcon,
  SearchIcon,
  SparklesIcon,
  TagIcon,
  UserIcon,
  UsersIcon,
} from "./ArchiveIcons";
import {
  CoverImage,
  TierBadge,
  formatCount,
  workCoverPhoto,
  workCoverUrl,
} from "./ArchiveBits";
import {
  TIER_FILTERS,
  type ArchivePhoto,
  type ArchiveWork,
  type TierFilter,
} from "./archiveData";
import { useCatalog } from "./archiveStore";
import {
  characterPath,
  cosplayerPath,
  deriveCharacterName,
  slugifyTaxonomy,
  tagPath,
} from "./archiveTaxonomy";
import "../styles/archive.css";
import "../styles/archive-taxonomy.css";

/* ------------------------------------------------------------------ */
/* Shared page frame                                                  */
/* ------------------------------------------------------------------ */

function DirectoryShell({
  title,
  lede,
  breadcrumb,
  aside,
  children,
}: {
  title: string;
  lede: string;
  breadcrumb: string;
  aside: React.ReactNode;
  children: React.ReactNode;
}) {
  return (
    <div className="u-directory u-shell">
      <nav className="u-dcrumbs" aria-label="Breadcrumb">
        <Link to="/">Archive</Link>
        <ChevronRightIcon className="u-crumb-sep" />
        <span aria-current="page">{breadcrumb}</span>
      </nav>

      <header className="u-dir-hero">
        <div className="u-dir-hero-main">
          <h1 className="u-dir-title">{title}</h1>
          <p className="u-dir-lede">{lede}</p>
        </div>
        <div className="u-dir-hero-aside">{aside}</div>
      </header>

      {children}
    </div>
  );
}

function EmptyDirectory({
  icon,
  title,
  text,
  cta,
}: {
  icon: React.ReactNode;
  title: string;
  text: string;
  cta?: { to: string; label: string };
}) {
  return (
    <div className="u-dir-empty" role="status">
      <div className="u-dir-empty-head">
        <span className="u-dir-empty-icon" aria-hidden="true">
          {icon}
        </span>
        <h2 className="u-dir-empty-title">{title}</h2>
      </div>
      <p className="u-dir-empty-text">{text}</p>
      {cta ? (
        <Link to={cta.to} className="u-btn u-btn-ghost">
          {cta.label}
          <ArrowUpRightIcon />
        </Link>
      ) : null}
    </div>
  );
}

const TINT_CLASSES = ["u-tint-1", "u-tint-2", "u-tint-3", "u-tint-4"];

/* ------------------------------------------------------------------ */
/* Characters - a browsable list of fictional character entries       */
/* ------------------------------------------------------------------ */

export function ArchiveCharactersPage() {
  const catalog = useCatalog();
  const [filter, setFilter] = useState<TierFilter>("all");
  const [query, setQuery] = useState("");
  const [tagFilter, setTagFilter] = useState<string>("");

  const tags = useMemo(() => {
    const set = new Set<string>();
    catalog.popularTags.forEach((tag) => set.add(tag));
    catalog.works.forEach((work) => (work.tags ?? []).forEach((tag) => set.add(tag)));
    return [...set].slice(0, 14);
  }, [catalog.popularTags, catalog.works]);

  const activeTag = tagFilter && tags.includes(tagFilter) ? tagFilter : "";
  const rows = useMemoRows(catalog.works, filter, query, activeTag);
  const hasWorks = catalog.works.length > 0;
  const collectionMap = useMemo(
    () => new Map(catalog.collections.map((collection) => [collection.slug, collection])),
    [catalog.collections],
  );

  return (
    <DirectoryShell
      breadcrumb="Characters"
      title="Characters"
      lede={
        hasWorks
          ? "An alphabetical cast list of the fictional characters and works published in the archive. Search by title, creator or tag, or narrow the list by tier."
          : "An alphabetical cast list of the fictional characters that appear across the archive. Every profile is a placeholder until works are published."
      }
      aside={
        <dl className="u-dir-stats">
          <div>
            <dt>Characters</dt>
            <dd>{String(catalog.works.length).padStart(3, "0")}</dd>
          </div>
          <div>
            <dt>Tags</dt>
            <dd>{String(tags.length).padStart(2, "0")}</dd>
          </div>
        </dl>
      }
    >
      <div className="u-dir-toolbar">
        <div className="u-tabs" role="group" aria-label="Filter characters by tier">
          {TIER_FILTERS.map((item) => (
            <button
              key={item.id}
              type="button"
              className="u-tab"
              aria-pressed={filter === item.id}
              onClick={() => setFilter(item.id)}
            >
              {item.label}
            </button>
          ))}
        </div>
        <label className="u-dir-search">
          <SearchIcon className="u-search-icon" />
          <span className="u-visually-hidden">Search characters</span>
          <input
            type="search"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="Filter by name or tag"
          />
        </label>
      </div>

      {tags.length > 0 ? (
        <div className="u-dir-tagbar" role="group" aria-label="Filter characters by tag">
          <span className="u-dir-tagbar-label">
            <TagIcon aria-hidden="true" />
            Tags
          </span>
          <button
            type="button"
            className="u-tag-filter"
            aria-pressed={activeTag === ""}
            onClick={() => setTagFilter("")}
          >
            All
          </button>
          {tags.map((tag) => (
            <button
              key={tag}
              type="button"
              className="u-tag-filter"
              aria-pressed={activeTag === tag}
              onClick={() => setTagFilter(activeTag === tag ? "" : tag)}
            >
              #{tag}
            </button>
          ))}
          {activeTag ? (
            <Link to={tagPath(activeTag)} className="u-link u-link-button u-dir-taglink">
              Open #{activeTag} profile
              <ArrowUpRightIcon />
            </Link>
          ) : null}
        </div>
      ) : null}

      {rows.length === 0 ? (
        <EmptyDirectory
          icon={<UsersIcon />}
          title={hasWorks ? "No characters match" : "No characters yet"}
          text={
            hasWorks
              ? "Try a different name, clear the tag filter, or switch the tier filter back to All."
              : "Character profiles appear here once a collection is published. The layout is ready; the cast is intentionally empty."
          }
          cta={{ to: "/", label: "Back to the index" }}
        />
      ) : (
        <ul className="u-dir-list">
          {rows.map((work, index) => {
            const cover = workCoverUrl(work);
            const workTags = (work.tags ?? []).slice(0, 3);
            const character = deriveCharacterName(work, collectionMap);
            return (
              <li key={work.id} className="u-dir-row">
                <span className="u-dir-row-index">{String(index + 1).padStart(2, "0")}</span>
                <span
                  className={`u-dir-avatar ${TINT_CLASSES[index % 4]}${
                    cover ? " has-image" : ""
                  }`}
                >
                  {cover ? (
                    <CoverImage
                      src={cover}
                      photo={workCoverPhoto(work)}
                      alt={`${work.title} by ${work.creator}`}
                    />
                  ) : (
                    <UserIcon aria-hidden="true" />
                  )}
                </span>
                <span className="u-dir-row-main">
                  <Link to={`/collection/${work.id}`} className="u-dir-row-title">
                    {work.title}
                  </Link>
                  <span className="u-dir-row-meta">
                    {character ? (
                      <>
                        <Link to={characterPath(character)} className="u-link">
                          {character}
                        </Link>
                        {" · "}
                      </>
                    ) : null}
                    {work.creator}
                    {workTags.length > 0 ? ` · ${workTags.map((tag) => `#${tag}`).join(" ")}` : ""}
                  </span>
                </span>
                <TierBadge tier={work.tier} />
                <span className="u-dir-row-views">
                  <EyeIcon className="u-mini-icon" />
                  {formatCount(work.views)}
                </span>
              </li>
            );
          })}
        </ul>
      )}
    </DirectoryShell>
  );
}

/* ------------------------------------------------------------------ */
/* Cosplayers - creators behind the works                             */
/* ------------------------------------------------------------------ */

interface CreatorRow {
  slug: string;
  name: string;
  works: number;
  views: number;
  cover?: string;
  coverPhoto?: ArchivePhoto;
  coverTitle?: string;
}

function buildCreators(catalog: ReturnType<typeof useCatalog>): CreatorRow[] {
  const map = new Map<string, CreatorRow>();

  catalog.creators.forEach((creator) => {
    map.set(creator.name.toLowerCase(), {
      slug: creator.slug,
      name: creator.name,
      works: creator.works,
      views: creator.views,
    });
  });

  catalog.works.forEach((work) => {
    const key = work.creator.toLowerCase();
    let row = map.get(key);
    if (!row) {
      row = { slug: slugifyTaxonomy(work.creator, "creator"), name: work.creator, works: 0, views: 0 };
      map.set(key, row);
    }
    if (!row.cover) {
      const cover = workCoverUrl(work);
      if (cover) {
        row.cover = cover;
        row.coverPhoto = workCoverPhoto(work);
        row.coverTitle = work.title;
      }
    }
  });

  catalog.collections.forEach((collection) => {
    const key = collection.creator.toLowerCase();
    if (!map.has(key)) {
      map.set(key, {
        slug: slugifyTaxonomy(collection.creator, "creator"),
        name: collection.creator,
        works: 0,
        views: 0,
      });
    }
  });

  return [...map.values()].sort(
    (a, b) => b.works - a.works || a.name.localeCompare(b.name),
  );
}

export function ArchiveCosplayersPage() {
  const catalog = useCatalog();
  const creators = useMemo(() => buildCreators(catalog), [catalog]);
  const totalWorks = creators.reduce((sum, creator) => sum + creator.works, 0);

  return (
    <DirectoryShell
      breadcrumb="Cosplayers"
      title="Cosplayers"
      lede={
        creators.length > 0
          ? "The makers behind the archive: cosplayers, photographers and editors whose works live here, with their covers, work counts and views."
          : "The makers behind the archive: cosplayers, photographers and editors whose collections live here. Profiles stay empty until creators are onboarded."
      }
      aside={
        <dl className="u-dir-stats">
          <div>
            <dt>Creators</dt>
            <dd>{String(creators.length).padStart(3, "0")}</dd>
          </div>
          <div>
            <dt>Works</dt>
            <dd>{String(totalWorks).padStart(3, "0")}</dd>
          </div>
        </dl>
      }
    >
      {creators.length === 0 ? (
        <EmptyDirectory
          icon={<SparklesIcon />}
          title="No creators listed yet"
          text="Cosplayer profiles will collect here once the archive opens to submissions. This shelf is intentionally empty for the preview."
          cta={{ to: "/contact", label: "Ask about joining" }}
        />
      ) : (
        <ul className="u-creator-grid">
          {creators.map((creator, index) => (
            <li key={creator.slug} className="u-creator-card">
              <span
                className={`u-creator-avatar ${TINT_CLASSES[index % 4]}${
                  creator.cover ? " has-image" : ""
                }`}
              >
                {creator.cover ? (
                  <CoverImage
                    src={creator.cover}
                    photo={creator.coverPhoto}
                    alt={
                      creator.coverTitle
                        ? `${creator.name} — cover from ${creator.coverTitle}`
                        : `${creator.name} cover`
                    }
                  />
                ) : (
                  <UserIcon aria-hidden="true" />
                )}
              </span>
              <Link
                to={cosplayerPath(creator.name, catalog)}
                className="u-creator-card-name"
              >
                {creator.name}
              </Link>
              <span className="u-creator-card-meta">
                {formatCount(creator.works)} works · {formatCount(creator.views)} views
              </span>
              <Link
                to={cosplayerPath(creator.name, catalog)}
                className="u-link u-link-button"
              >
                View profile
              </Link>
            </li>
          ))}
        </ul>
      )}
    </DirectoryShell>
  );
}

/* ------------------------------------------------------------------ */
/* Popular - a ranked chart                                           */
/* ------------------------------------------------------------------ */

export function ArchivePopularPage() {
  const catalog = useCatalog();

  const ranked = catalog.works
    .slice()
    .sort((a, b) => b.views - a.views || (b.addedAt ?? 0) - (a.addedAt ?? 0))
    .slice(0, 12);

  return (
    <DirectoryShell
      breadcrumb="Popular"
      title="Popular"
      lede={
        ranked.length > 0
          ? "The most-viewed works in the archive, ranked by views. Counts update as the catalog changes."
          : "The most-viewed works this week, ranked by plays. The chart resets every Monday and stays empty until works are published."
      }
      aside={
        <dl className="u-dir-stats">
          <div>
            <dt>Ranked</dt>
            <dd>{String(ranked.length).padStart(2, "0")}</dd>
          </div>
          <div>
            <dt>Resets</dt>
            <dd>MON</dd>
          </div>
        </dl>
      }
    >
      {ranked.length === 0 ? (
        <EmptyDirectory
          icon={<FlameIcon />}
          title="The chart is empty"
          text="Nothing has been played yet, so there is nothing to rank. This is the designed empty state: a quiet placeholder until the first works go live."
          cta={{ to: "/", label: "Browse the index" }}
        />
      ) : (
        <ol className="u-chart">
          {ranked.map((work, index) => {
            const cover = workCoverUrl(work);
            return (
              <li key={work.id} className="u-chart-row">
                <span className="u-chart-rank">{String(index + 1).padStart(2, "0")}</span>
                <span className={`u-chart-thumb u-cover ${TINT_CLASSES[index % 4]}`}>
                  {cover ? (
                    <CoverImage
                      src={cover}
                      photo={workCoverPhoto(work)}
                      alt={`${work.title} by ${work.creator}`}
                    />
                  ) : (
                    <span className="u-cover-mark" aria-hidden="true">
                      <ImageIcon />
                    </span>
                  )}
                </span>
                <span className="u-chart-info">
                  <Link to={`/collection/${work.id}`} className="u-chart-title">
                    {work.title}
                  </Link>
                  <span className="u-chart-meta">
                    {work.creator} · <TierBadge tier={work.tier} />
                  </span>
                </span>
                <span className="u-chart-views">
                  <EyeIcon className="u-mini-icon" />
                  {formatCount(work.views)}
                </span>
              </li>
            );
          })}
        </ol>
      )}
    </DirectoryShell>
  );
}

/* Small hook to keep the component tidy. */
function useMemoRows(
  works: ArchiveWork[],
  filter: TierFilter,
  query: string,
  tagFilter: string,
) {
  const q = query.trim().toLowerCase();
  return useMemo(
    () =>
      works
        .filter((work) => filter === "all" || work.tier === filter)
        .filter((work) => !tagFilter || (work.tags ?? []).includes(tagFilter))
        .filter(
          (work) =>
            !q ||
            work.title.toLowerCase().includes(q) ||
            work.creator.toLowerCase().includes(q) ||
            (work.tags ?? []).some((tag) => tag.toLowerCase().includes(q)),
        )
        .sort((a, b) => a.title.localeCompare(b.title)),
    [works, filter, query, tagFilter],
  );
}

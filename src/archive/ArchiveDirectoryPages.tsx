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
  UserIcon,
  UsersIcon,
} from "./ArchiveIcons";
import { TierBadge, formatCount } from "./ArchiveBits";
import { TIER_FILTERS, type ArchiveWork, type TierFilter } from "./archiveData";
import { useCatalog } from "./archiveStore";
import "./archive.css";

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
        <Link to="/archive">Archive</Link>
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

  const rows = useMemoRows(catalog.works, filter, query);

  return (
    <DirectoryShell
      breadcrumb="Characters"
      title="Characters"
      lede="An alphabetical cast list of the fictional characters that appear across the archive. Every profile is a placeholder until works are published."
      aside={
        <dl className="u-dir-stats">
          <div>
            <dt>Characters</dt>
            <dd>{String(catalog.works.length).padStart(3, "0")}</dd>
          </div>
          <div>
            <dt>Tiers</dt>
            <dd>03</dd>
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
            placeholder="Filter by name"
          />
        </label>
      </div>

      {rows.length === 0 ? (
        <EmptyDirectory
          icon={<UsersIcon />}
          title={catalog.works.length === 0 ? "No characters yet" : "No characters match"}
          text={
            catalog.works.length === 0
              ? "Character profiles appear here once a collection is published. The layout is ready; the cast is intentionally empty."
              : "Try a different name or switch the tier filter back to All."
          }
          cta={{ to: "/archive", label: "Back to the index" }}
        />
      ) : (
        <ul className="u-dir-list">
          {rows.map((work, index) => (
            <li key={work.id} className="u-dir-row">
              <span className="u-dir-row-index">{String(index + 1).padStart(2, "0")}</span>
              <span className={`u-dir-avatar ${TINT_CLASSES[index % 4]}`} aria-hidden="true">
                <UserIcon />
              </span>
              <span className="u-dir-row-main">
                <Link to={`/archive/collection/${work.id}`} className="u-dir-row-title">
                  {work.title}
                </Link>
                <span className="u-dir-row-meta">{work.creator}</span>
              </span>
              <TierBadge tier={work.tier} />
              <span className="u-dir-row-views">
                <EyeIcon className="u-mini-icon" />
                {formatCount(work.views)}
              </span>
            </li>
          ))}
        </ul>
      )}
    </DirectoryShell>
  );
}

/* ------------------------------------------------------------------ */
/* Cosplayers - creators behind the works                             */
/* ------------------------------------------------------------------ */

export function ArchiveCosplayersPage() {
  const catalog = useCatalog();

  const creators =
    catalog.creators.length > 0
      ? catalog.creators
      : catalog.collections.map((collection) => ({
          slug: collection.creator.toLowerCase().replace(/\s+/g, "-"),
          name: collection.creator,
          works: collection.works,
          views: collection.views,
        }));

  const deduped = Array.from(new Map(creators.map((c) => [c.slug, c])).values());

  return (
    <DirectoryShell
      breadcrumb="Cosplayers"
      title="Cosplayers"
      lede="The makers behind the archive: cosplayers, photographers and editors whose collections live here. Profiles stay empty until creators are onboarded."
      aside={
        <dl className="u-dir-stats">
          <div>
            <dt>Creators</dt>
            <dd>{String(deduped.length).padStart(3, "0")}</dd>
          </div>
          <div>
            <dt>Open invites</dt>
            <dd>00</dd>
          </div>
        </dl>
      }
    >
      {deduped.length === 0 ? (
        <EmptyDirectory
          icon={<SparklesIcon />}
          title="No creators listed yet"
          text="Cosplayer profiles will collect here once the archive opens to submissions. This shelf is intentionally empty for the preview."
          cta={{ to: "/archive/contact", label: "Ask about joining" }}
        />
      ) : (
        <ul className="u-creator-grid">
          {deduped.map((creator, index) => (
            <li key={creator.slug} className="u-creator-card">
              <span className={`u-creator-avatar ${TINT_CLASSES[index % 4]}`} aria-hidden="true">
                <UserIcon />
              </span>
              <span className="u-creator-card-name">{creator.name}</span>
              <span className="u-creator-card-meta">
                {formatCount(creator.works)} works · {formatCount(creator.views)} views
              </span>
              <Link to={`/archive?q=${encodeURIComponent(creator.name)}`} className="u-link u-link-button">
                View works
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

  const ranked = catalog.works.slice().sort((a, b) => b.views - a.views).slice(0, 12);

  return (
    <DirectoryShell
      breadcrumb="Popular"
      title="Popular"
      lede="The most-viewed works this week, ranked by plays. The chart resets every Monday and stays empty until works are published."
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
          cta={{ to: "/archive", label: "Browse the index" }}
        />
      ) : (
        <ol className="u-chart">
          {ranked.map((work, index) => (
            <li key={work.id} className="u-chart-row">
              <span className="u-chart-rank">{String(index + 1).padStart(2, "0")}</span>
              <span className={`u-chart-thumb u-cover ${TINT_CLASSES[index % 4]}`}>
                <span className="u-cover-mark" aria-hidden="true">
                  <ImageIcon />
                </span>
              </span>
              <span className="u-chart-info">
                <Link to={`/archive/collection/${work.id}`} className="u-chart-title">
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
          ))}
        </ol>
      )}
    </DirectoryShell>
  );
}

/* Small hook to keep the component tidy. */
function useMemoRows(works: ArchiveWork[], filter: TierFilter, query: string) {
  const q = query.trim().toLowerCase();
  return useMemo(
    () =>
      works
        .filter((work) => filter === "all" || work.tier === filter)
        .filter(
          (work) =>
            !q ||
            work.title.toLowerCase().includes(q) ||
            work.creator.toLowerCase().includes(q),
        )
        .sort((a, b) => a.title.localeCompare(b.title)),
    [works, filter, query, q],
  );
}

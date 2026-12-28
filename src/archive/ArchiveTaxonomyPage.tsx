import { useMemo } from "react";
import { Link, useParams, useSearchParams } from "react-router-dom";
import {
  ArrowUpRightIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  EyeIcon,
  ImageIcon,
  SearchIcon,
  SparklesIcon,
  TagIcon,
  UserIcon,
  UsersIcon,
} from "./ArchiveIcons";
import {
  CoverImage,
  WorkCard,
  formatCount,
  serial,
  workCoverPhoto,
  workCoverUrl,
} from "./ArchiveBits";
import {
  PAGE_SIZE,
  SORT_IDS,
  SORT_OPTIONS,
  TIER_FILTERS,
  TIER_LABEL,
  type ArchiveWork,
  type SortKey,
  type TierFilter,
} from "./archiveData";
import { useCatalog } from "./archiveStore";
import {
  buildTaxonomyIndex,
  resolveTaxonomyProfile,
  type TaxonomyEntry,
  type TaxonomyIndex,
  type TaxonomyKind,
  type TaxonomyProfile,
} from "./archiveTaxonomy";
import "../styles/archive.css";
import "../styles/archive-taxonomy.css";

const TIER_IDS = TIER_FILTERS.map((item) => item.id);
const TINTS = ["u-tint-1", "u-tint-2", "u-tint-3", "u-tint-4"];

function compareWorks(a: ArchiveWork, b: ArchiveWork, sort: SortKey): number {
  if (sort === "views") return b.views - a.views || a.title.localeCompare(b.title);
  if (sort === "title") return a.title.localeCompare(b.title);
  const da = a.addedAt ?? 0;
  const db = b.addedAt ?? 0;
  if (db !== da) return db - da;
  return a.title.localeCompare(b.title);
}

interface KindCopy {
  label: string;
  plural: string;
  directory: string;
  directoryLabel: string;
  lede: (name: string) => string;
}

const KIND_COPY: Record<TaxonomyKind, KindCopy> = {
  cosplayer: {
    label: "Cosplayer",
    plural: "Cosplayers",
    directory: "/cosplayers",
    directoryLabel: "All cosplayers",
    lede: (name) =>
      `Every published work by ${name}, with tier filters, sorting and the characters, tags and collections that appear alongside them.`,
  },
  character: {
    label: "Character",
    plural: "Characters",
    directory: "/characters",
    directoryLabel: "All characters",
    lede: (name) =>
      `Works grouped under ${name}, with tier filters, sorting and links to the cosplayers, tags and collections they appear in.`,
  },
  tag: {
    label: "Tag",
    plural: "Tags",
    directory: "/",
    directoryLabel: "Browse the index",
    lede: (name) =>
      `Works tagged ${name}, across every cosplayer and character, with tier filters, sorting and related tags.`,
  },
};

function KindIcon({ kind }: { kind: TaxonomyKind }) {
  if (kind === "cosplayer") return <UserIcon />;
  if (kind === "character") return <UsersIcon />;
  return <TagIcon />;
}

function decodeSafe(value: string | undefined): string {
  if (!value) return "";
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

/* ------------------------------------------------------------------ */
/* Shared frame                                                        */
/* ------------------------------------------------------------------ */

function Crumbs({ kind, name }: { kind: TaxonomyKind; name?: string }) {
  const copy = KIND_COPY[kind];
  return (
    <nav className="u-dcrumbs" aria-label="Breadcrumb">
      <Link to="/">Archive</Link>
      <ChevronRightIcon className="u-crumb-sep" />
      {kind === "tag" ? (
        <span>{copy.plural}</span>
      ) : (
        <Link to={copy.directory}>{copy.plural}</Link>
      )}
      {name ? (
        <>
          <ChevronRightIcon className="u-crumb-sep" />
          <span aria-current="page">{name}</span>
        </>
      ) : null}
    </nav>
  );
}

function HeroPlate({
  work,
  icon,
  label,
  kindLabel,
}: {
  work?: ArchiveWork;
  icon: React.ReactNode;
  label: string;
  kindLabel: string;
}) {
  const cover = work ? workCoverUrl(work) : undefined;
  return (
    <span
      className={`ut-plate ${TINTS[0]}${cover ? " has-image" : ""}`}
      role="img"
      aria-label={label}
    >
      {cover && work ? (
        <CoverImage
          src={cover}
          photo={workCoverPhoto(work)}
          alt=""
          sizes="(max-width: 960px) 104px, 168px"
        />
      ) : (
        <span className="ut-plate-icon" aria-hidden="true">
          {icon}
        </span>
      )}
      <span className="ut-plate-tag" aria-hidden="true">
        {kindLabel}
      </span>
    </span>
  );
}

function ProfileHero({ profile }: { profile: TaxonomyProfile }) {
  const copy = KIND_COPY[profile.kind];
  const lead = profile.works
    .slice()
    .sort((a, b) => compareWorks(a, b, "views"))[0];
  const plainName = profile.name.replace(/^#/, "");
  const isTag = profile.kind === "tag";

  return (
    <>
      <Crumbs kind={profile.kind} name={profile.name} />
      <header className="u-dir-hero ut-hero">
        <div className="u-dir-hero-main">
          <h1 className="u-dir-title ut-title">
            {isTag ? (
              <>
                <span className="ut-title-hash" aria-hidden="true">
                  #
                </span>
                <span>{plainName}</span>
              </>
            ) : (
              profile.name
            )}
          </h1>
          <p className="u-dir-lede ut-lede">{copy.lede(profile.name)}</p>
          {profile.blurb ? (
            <p className="ut-blurb">
              <span className="ut-blurb-mark" aria-hidden="true" />
              {profile.blurb}
            </p>
          ) : null}
          <div className="ut-hero-actions">
            <Link to={copy.directory} className="u-btn u-btn-ghost">
              {copy.directoryLabel}
              <ArrowUpRightIcon />
            </Link>
            {!isTag ? (
              <Link
                to={`/?q=${encodeURIComponent(plainName)}`}
                className="u-link u-link-button"
              >
                Search the index for “{plainName}”
              </Link>
            ) : null}
          </div>
        </div>
        <div className="u-dir-hero-aside ut-hero-aside">
          <HeroPlate
            work={lead}
            icon={<KindIcon kind={profile.kind} />}
            label={
              lead
                ? `${plainName} — cover from ${lead.title}`
                : `${plainName} — no cover published yet`
            }
            kindLabel={copy.label}
          />
          <dl className="u-dir-stats ut-stats">
            <div>
              <dt>Works</dt>
              <dd>{serial(profile.works.length)}</dd>
            </div>
            <div>
              <dt>
                <EyeIcon />
                Views
              </dt>
              <dd>{formatCount(profile.views)}</dd>
            </div>
            <div>
              <dt>{isTag ? "Tags" : profile.kind === "cosplayer" ? "Characters" : "Cosplayers"}</dt>
              <dd>
                {serial(
                  isTag
                    ? profile.tags.length
                    : profile.kind === "cosplayer"
                      ? profile.characters.length
                      : profile.cosplayers.length,
                )}
              </dd>
            </div>
          </dl>
        </div>
      </header>
    </>
  );
}

/* ------------------------------------------------------------------ */
/* Cross-link panels                                                   */
/* ------------------------------------------------------------------ */

function LinkList({
  entries,
  toHref,
  emptyLabel,
  tagStyle = false,
  currentSlug,
}: {
  entries: TaxonomyEntry[];
  toHref: (entry: TaxonomyEntry) => string;
  emptyLabel: string;
  tagStyle?: boolean;
  currentSlug?: string;
}) {
  const visible = entries.filter(
    (entry) => entry.slug.toLowerCase() !== currentSlug?.toLowerCase(),
  );
  if (visible.length === 0) {
    return <p className="ut-panel-empty">{emptyLabel}</p>;
  }
  return (
    <ul className={`ut-linklist${tagStyle ? " is-tags" : ""}`}>
      {visible.map((entry) => (
        <li key={entry.slug}>
          <Link to={toHref(entry)} className={tagStyle ? "ut-taglink" : "ut-linkrow"}>
            {tagStyle ? (
              <span className="ut-linklabel">
                <span className="ut-linkhash" aria-hidden="true">
                  #
                </span>
                {entry.label.replace(/^#/, "")}
              </span>
            ) : (
              <span className="ut-linklabel">{entry.label}</span>
            )}
            <span className="ut-linkcount">
              {entry.count}
              <span className="u-visually-hidden"> works</span>
            </span>
          </Link>
        </li>
      ))}
    </ul>
  );
}

function CrossLinks({ profile }: { profile: TaxonomyProfile }) {
  return (
    <section className="ut-cross" aria-labelledby="ut-cross-title">
      <div className="u-section-head">
        <div className="u-section-title-group">
          <span className="u-section-bar" aria-hidden="true" />
          <h2 id="ut-cross-title">Keep browsing</h2>
        </div>
        <span className="u-section-meta">Related profiles and tags</span>
      </div>
      <div className="ut-cross-grid">
        {profile.kind !== "cosplayer" ? (
          <div className="ut-panel">
            <div className="ut-panel-head">
              <span className="ut-panel-icon" aria-hidden="true">
                <UserIcon />
              </span>
              <h3 className="ut-panel-title">Cosplayers</h3>
              <span className="ut-panel-count">{profile.cosplayers.length}</span>
            </div>
            <LinkList
              entries={profile.cosplayers}
              toHref={(entry) => `/cosplayers/${entry.slug}`}
              emptyLabel="No cosplayer profiles are linked to these works yet."
            />
          </div>
        ) : null}

        {profile.kind !== "character" ? (
          <div className="ut-panel">
            <div className="ut-panel-head">
              <span className="ut-panel-icon" aria-hidden="true">
                <UsersIcon />
              </span>
              <h3 className="ut-panel-title">Characters</h3>
              <span className="ut-panel-count">{profile.characters.length}</span>
            </div>
            <LinkList
              entries={profile.characters}
              toHref={(entry) => `/characters/${entry.slug}`}
              emptyLabel="These works are not grouped under a character yet."
            />
          </div>
        ) : null}

        {profile.kind === "cosplayer" ? (
          <div className="ut-panel">
            <div className="ut-panel-head">
              <span className="ut-panel-icon" aria-hidden="true">
                <ImageIcon />
              </span>
              <h3 className="ut-panel-title">Collections</h3>
              <span className="ut-panel-count">{profile.collections.length}</span>
            </div>
            {profile.collections.length === 0 ? (
              <p className="ut-panel-empty">No collections are credited to this cosplayer yet.</p>
            ) : (
              <ul className="ut-linklist">
                {profile.collections.map((collection) => (
                  <li key={collection.slug}>
                    <Link to={`/collection/${collection.slug}`} className="ut-linkrow">
                      <span className="ut-linklabel">{collection.title}</span>
                      <span className="ut-linkcount">
                        {collection.works}
                        <span className="u-visually-hidden"> works</span>
                      </span>
                    </Link>
                  </li>
                ))}
              </ul>
            )}
          </div>
        ) : null}

        <div className="ut-panel ut-panel-tags">
          <div className="ut-panel-head">
            <span className="ut-panel-icon" aria-hidden="true">
              <TagIcon />
            </span>
            <h3 className="ut-panel-title">Tags</h3>
            <span className="ut-panel-count">{profile.tags.length}</span>
          </div>
          <LinkList
            entries={profile.tags}
            toHref={(entry) => `/tags/${entry.slug}`}
            emptyLabel="No tags on these works yet."
            tagStyle
            currentSlug={profile.kind === "tag" ? profile.slug : undefined}
          />
        </div>
      </div>
    </section>
  );
}

/* ------------------------------------------------------------------ */
/* Empty / not-found states                                            */
/* ------------------------------------------------------------------ */

function TaxonomyEmpty({
  kind,
  title,
  text,
  tone,
}: {
  kind: TaxonomyKind;
  title: string;
  text: string;
  tone: "empty" | "missing";
}) {
  const copy = KIND_COPY[kind];
  return (
    <div className="u-directory u-shell ut-page">
      <Crumbs kind={kind} />
      <header className="ut-state-hero">
        <h1 className="u-dir-title ut-title">{title}</h1>
        <p className="u-dir-lede ut-lede">{text}</p>
      </header>
      <div className={`u-dir-empty ut-state ut-state-${tone}`} role="status">
        <div className="u-dir-empty-head">
          <span className="u-dir-empty-icon" aria-hidden="true">
            {tone === "missing" ? <SearchIcon /> : <SparklesIcon />}
          </span>
          <h2 className="u-dir-empty-title">
            {tone === "missing" ? "Nothing here yet" : "The shelf is still empty"}
          </h2>
        </div>
        <p className="u-dir-empty-text">
          {tone === "missing"
            ? `No ${copy.label.toLowerCase()} profile matches this address. It may have been renamed, or it has not been published. The ${copy.plural.toLowerCase()} directory lists every profile that exists.`
            : `Profiles appear here as soon as works are published. This ${copy.label.toLowerCase()} shelf is intentionally empty for the preview.`}
        </p>
        <div className="ut-state-actions">
          <Link to={copy.directory} className="u-btn u-btn-primary">
            {copy.directoryLabel}
            <ArrowUpRightIcon />
          </Link>
          <Link to="/" className="u-btn u-btn-ghost">
            Back to the index
          </Link>
        </div>
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Route body                                                          */
/* ------------------------------------------------------------------ */

function TaxonomyRoute({ kind }: { kind: TaxonomyKind }) {
  const catalog = useCatalog();
  const { slug } = useParams();
  const index = useMemo<TaxonomyIndex>(() => buildTaxonomyIndex(catalog), [catalog]);
  const profile = useMemo(
    () => resolveTaxonomyProfile(index, kind, slug),
    [index, kind, slug],
  );

  const [params, setParams] = useSearchParams();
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

  const copy = KIND_COPY[kind];
  const shelf =
    kind === "cosplayer" ? index.cosplayers : kind === "character" ? index.characters : index.tags;

  if (!profile) {
    if (shelf.length === 0) {
      return (
        <TaxonomyEmpty
          kind={kind}
          title={`No ${copy.label.toLowerCase()} profiles yet`}
          text={`${copy.label} profiles are derived from published works and appear here as soon as the archive has content.`}
          tone="empty"
        />
      );
    }
    return (
      <TaxonomyEmpty
        kind={kind}
        title={`${copy.label} not found`}
        text={`The address “${decodeSafe(slug)}” does not match any published ${copy.label.toLowerCase()} profile.`}
        tone="missing"
      />
    );
  }

  const works = profile.works;
  const filtered = works
    .filter((work) => tier === "all" || work.tier === tier)
    .slice()
    .sort((a, b) => compareWorks(a, b, sort));
  const totalPages = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
  const safePage = Math.min(page, totalPages);
  const pageStart = (safePage - 1) * PAGE_SIZE;
  const pageWorks = filtered.slice(pageStart, pageStart + PAGE_SIZE);

  const tierCount = (id: TierFilter) =>
    works.filter((work) => id === "all" || work.tier === id).length;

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

  return (
    <div className="u-directory u-shell ut-page">
      <ProfileHero profile={profile} />

      <section className="ut-works" aria-labelledby="ut-works-title">
        <div className="u-section-head">
          <div className="u-section-title-group">
            <span className="u-section-bar" aria-hidden="true" />
            <h2 id="ut-works-title">Works</h2>
            <span className="u-section-count" aria-hidden="true">
              {filtered.length}
            </span>
          </div>
          <span className="u-section-meta">
            {filtered.length > 0
              ? `${serial(pageStart + 1)}–${serial(pageStart + pageWorks.length)} of ${serial(filtered.length)}`
              : "No works match"}
          </span>
        </div>

        <div className="u-filterbar ut-filterbar">
          <div
            className="u-tabs"
            role="group"
            aria-label={`Filter works by tier`}
          >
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
            <span className="u-filter-note">
              {tier !== "all"
                ? `${TIER_LABEL[tier as Exclude<TierFilter, "all">]} tier`
                : "All tiers"}
            </span>
          </div>
        </div>

        {filtered.length === 0 ? (
          <div className="u-noresults ut-noresults" role="status">
            <span className="u-noresults-icon" aria-hidden="true">
              <SearchIcon />
            </span>
            <h3 className="u-noresults-title">
              No {TIER_LABEL[tier as Exclude<TierFilter, "all">].toLowerCase()} works here
            </h3>
            <p className="u-noresults-text">
              None of the works on this profile sit in that tier. Switch back to All to see the
              full list.
            </p>
            <div className="u-noresults-actions">
              <button type="button" className="u-btn u-btn-ghost" onClick={() => setTier("all")}>
                Show all tiers
              </button>
            </div>
          </div>
        ) : (
          <div className="u-grid ut-grid">
            {pageWorks.map((work, position) => (
              <WorkCard key={work.id} work={work} index={pageStart + position} />
            ))}
          </div>
        )}

        {totalPages > 1 ? (
          <nav className="u-pagination ut-pagination" aria-label="Pagination">
            <span className="u-page-status" aria-live="polite">
              Showing {pageStart + 1}–{pageStart + pageWorks.length} of {filtered.length}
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
        ) : null}
      </section>

      <CrossLinks profile={profile} />
    </div>
  );
}

export function ArchiveCosplayerProfilePage() {
  return <TaxonomyRoute kind="cosplayer" />;
}

export function ArchiveCharacterProfilePage() {
  return <TaxonomyRoute kind="character" />;
}

export function ArchiveTagProfilePage() {
  return <TaxonomyRoute kind="tag" />;
}

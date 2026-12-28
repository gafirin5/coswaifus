import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link, useParams } from "react-router-dom";
import {
  ChevronLeftIcon,
  ChevronRightIcon,
  CloseIcon,
  EyeIcon,
  HeartIcon,
  ImageIcon,
  ShareIcon,
  StarIcon,
  TagIcon,
  UserIcon,
} from "./ArchiveIcons";
import {
  CoverImage,
  GhostTag,
  SkeletonLine,
  TierBadge,
  formatCount,
  photoImageUrl,
  photoLightboxUrl,
  photoSrcSet,
  serial,
  workCoverPhoto,
  workCoverUrl,
} from "./ArchiveBits";
import {
  RELATED_CARDS,
  STRIP_THUMBS,
  TIER_LABEL,
  type ArchiveWork,
  type Tier,
} from "./archiveData";
import {
  pushToast,
  toggleFavorite,
  useCatalog,
  useFavorites,
} from "./archiveStore";
import "../styles/archive-detail.css";

const TIER_ORDER: Tier[] = ["innocent", "lewd", "sinful"];
const TINT_CLASSES = ["u-tint-1", "u-tint-2", "u-tint-3", "u-tint-4"];
const PLATE_PREVIEW = 8;

interface GalleryPlate {
  key: string;
  url: string;
  srcSet?: string;
  lightboxUrl: string;
  title: string;
  alt: string;
  tier: Tier;
  views: number;
  tint: string;
  workId: string;
  photoId: string;
  originalName?: string;
  width?: number;
  height?: number;
  addedAt?: number;
}

interface ResolvedDetail {
  kind: "work" | "collection";
  id: string;
  title: string;
  creator: string;
  lede: string;
  tags: string[];
  tierStats: Record<Tier, number>;
  declaredTiers: Tier[];
  plates: GalleryPlate[];
  related: ArchiveWork[];
  views: number;
  worksCount: number;
  photoCount: number;
  updatedAt?: number;
  collectionSlug?: string | null;
  collectionTitle?: string;
}

function titleCase(slug: string | undefined): string {
  if (!slug) return "Untitled collection";
  if (slug === "preview") return "Collection preview";
  return slug
    .split("-")
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(" ");
}

function emptyTierStats(): Record<Tier, number> {
  return { innocent: 0, lewd: 0, sinful: 0 };
}

function workPlates(
  work: ArchiveWork,
  workIndex: number,
  plateOffset = 0,
  totalHint = 0,
): GalleryPlate[] {
  const photos = [...(work.photos ?? [])].sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
  return photos.map((photo, photoIndex) => {
    const ordinal = plateOffset + photoIndex + 1;
    const total = totalHint || photos.length;
    return {
      key: photo.id,
      url: photo.url || photoImageUrl(photo),
      srcSet: photoSrcSet(photo),
      lightboxUrl: photoLightboxUrl(photo),
      title:
        total > 1 ? `${work.title} · Plate ${serial(ordinal)}` : work.title,
      alt: `${work.title} by ${work.creator} — plate ${ordinal} of ${total}`,
      tier: work.tier,
      views: work.views,
      tint: TINT_CLASSES[(workIndex + photoIndex) % TINT_CLASSES.length],
      workId: work.id,
      photoId: photo.id,
      originalName: photo.originalName,
      width: photo.width,
      height: photo.height,
      addedAt: photo.addedAt,
    };
  });
}

function collectionPlates(members: ArchiveWork[]): GalleryPlate[] {
  const total = members.reduce((sum, work) => sum + (work.photos?.length ?? 0), 0);
  const plates: GalleryPlate[] = [];
  members.forEach((work, workIndex) => {
    const next = workPlates(work, workIndex, plates.length, total);
    plates.push(...next);
  });
  return plates;
}

function relatedForWork(work: ArchiveWork, catalog: ReturnType<typeof useCatalog>): ArchiveWork[] {
  return catalog.works
    .filter((item) => item.id !== work.id)
    .map((item, index) => {
      let score = 0;
      if (item.creator.toLowerCase() === work.creator.toLowerCase()) score += 4;
      if (work.collectionSlug && item.collectionSlug === work.collectionSlug) score += 3;
      if (item.tier === work.tier) score += 1;
      return { item, index, score };
    })
    .sort((a, b) => b.score - a.score || a.index - b.index)
    .slice(0, RELATED_CARDS)
    .map((entry) => entry.item);
}

function relatedForCollection(
  collectionSlug: string,
  members: ArchiveWork[],
  catalog: ReturnType<typeof useCatalog>,
): ArchiveWork[] {
  const memberIds = new Set(members.map((work) => work.id));
  return catalog.works
    .filter((item) => !memberIds.has(item.id) && item.collectionSlug !== collectionSlug)
    .map((item, index) => {
      let score = 0;
      if (members.some((m) => m.creator.toLowerCase() === item.creator.toLowerCase())) score += 2;
      return { item, index, score };
    })
    .sort((a, b) => b.score - a.score || a.index - b.index)
    .slice(0, RELATED_CARDS)
    .map((entry) => entry.item);
}

function resolveDetail(
  slug: string | undefined,
  catalog: ReturnType<typeof useCatalog>,
): ResolvedDetail | null {
  if (!slug || slug === "preview") return null;

  const work = catalog.works.find((item) => item.id === slug);
  if (work) {
    const index = catalog.works.indexOf(work);
    const plates = workPlates(work, index);
    const tierStats = emptyTierStats();
    tierStats[work.tier] = 1;
    const collection = work.collectionSlug
      ? catalog.collections.find((item) => item.slug === work.collectionSlug)
      : undefined;
    const description = (work.description ?? "").trim();
    return {
      kind: "work",
      id: work.id,
      title: work.title,
      creator: work.creator,
      lede:
        description ||
        `A fictional character work by ${work.creator}, filed under the ${TIER_LABEL[work.tier]} tier${work.tags?.length ? ` and tagged ${work.tags.map((tag) => `#${tag}`).join(", ")}` : ""}.`,
      tags: work.tags ?? [],
      tierStats,
      declaredTiers: [work.tier],
      plates,
      related: relatedForWork(work, catalog),
      views: work.views,
      worksCount: 1,
      photoCount: plates.length,
      updatedAt: work.updatedAt ?? work.addedAt,
      collectionSlug: work.collectionSlug ?? null,
      collectionTitle: collection?.title,
    };
  }

  const collection = catalog.collections.find((item) => item.slug === slug);
  if (collection) {
    const members = catalog.works.filter(
      (item) => item.collectionSlug === collection.slug,
    );
    const plates = collectionPlates(members);
    const tierStats = emptyTierStats();
    members.forEach((member) => {
      tierStats[member.tier] += 1;
    });
    const worksCount = members.length || collection.works || 0;
    const views = members.length
      ? members.reduce((sum, member) => sum + (member.views || 0), 0)
      : collection.views || 0;
    const description = (collection.description ?? "").trim();
    const tierCount = collection.tiers?.length || 1;
    return {
      kind: "collection",
      id: collection.slug,
      title: collection.title,
      creator: collection.creator,
      lede:
        description ||
        `${collection.title} gathers ${worksCount} fictional character work${worksCount === 1 ? "" : "s"} by ${collection.creator}, spanning ${tierCount} tier${tierCount === 1 ? "" : "s"}.`,
      tags: collection.tags ?? [],
      tierStats,
      declaredTiers: collection.tiers ?? [],
      plates,
      related: relatedForCollection(collection.slug, members, catalog),
      views,
      worksCount,
      photoCount: plates.length,
      updatedAt: collection.updatedAt ?? collection.addedAt,
    };
  }

  return null;
}

function formatDate(timestamp: number | undefined): string {
  if (!timestamp || !Number.isFinite(timestamp)) return "—";
  const date = new Date(timestamp);
  if (Number.isNaN(date.getTime())) return "—";
  return date.toLocaleDateString(undefined, {
    year: "numeric",
    month: "short",
    day: "numeric",
  });
}

export default function CollectionPage() {
  const { slug } = useParams<{ slug: string }>();
  const catalog = useCatalog();
  const favorites = useFavorites();

  const detail = useMemo(() => resolveDetail(slug, catalog), [slug, catalog]);

  const [index, setIndex] = useState(0);
  const [lightboxOpen, setLightboxOpen] = useState(false);

  const detailKey = detail ? `${detail.kind}:${detail.id}` : `preview:${slug ?? ""}`;

  /* Reset the stage whenever the route changes to another entry. */
  useEffect(() => {
    setIndex(0);
    setLightboxOpen(false);
  }, [detailKey]);

  const plates = detail?.plates ?? [];
  const plateTotal = plates.length;
  const safeIndex = plateTotal === 0 ? 0 : Math.min(index, plateTotal - 1);
  const activePlate = plateTotal > 0 ? plates[safeIndex] : null;
  const saved = detail ? favorites.ids.includes(detail.id) : false;

  const go = useCallback(
    (next: number) => {
      if (plateTotal === 0) return;
      setIndex(((next % plateTotal) + plateTotal) % plateTotal);
    },
    [plateTotal],
  );
  const prev = useCallback(() => go(safeIndex - 1), [go, safeIndex]);
  const next = useCallback(() => go(safeIndex + 1), [go, safeIndex]);

  function handleSave() {
    if (!detail) return;
    const nowFavorite = toggleFavorite(detail.id);
    pushToast(
      "success",
      nowFavorite
        ? `Saved “${detail.title}” to favorites.`
        : `Removed “${detail.title}” from favorites.`,
    );
  }

  async function handleCopy() {
    if (typeof window === "undefined") return;
    const url = window.location.href;
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(url);
      } else {
        throw new Error("clipboard unavailable");
      }
      pushToast("success", "Share link copied.");
    } catch {
      pushToast("info", `Copy this link: ${url}`);
    }
  }

  const title = detail?.title ?? titleCase(slug);

  /* Arrow keys drive the stage whenever the viewer is on screen and the
     fullscreen dialog is closed, unless the user is typing in a field. */
  useEffect(() => {
    if (!detail || lightboxOpen) return;
    function handleKey(event: KeyboardEvent) {
      const target = event.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.tagName === "SELECT" ||
          target.isContentEditable)
      ) {
        return;
      }
      if (event.key === "ArrowLeft") {
        event.preventDefault();
        prev();
      } else if (event.key === "ArrowRight") {
        event.preventDefault();
        next();
      }
    }
    window.addEventListener("keydown", handleKey);
    return () => window.removeEventListener("keydown", handleKey);
  }, [detail, lightboxOpen, prev, next]);

  return (
    <div className="ud-detail u-shell">
      <nav className="ud-crumbs" aria-label="Breadcrumb">
        <Link to="/">Archive</Link>
        <ChevronRightIcon className="ud-crumb-sep" />
        <Link to="/#collections">Collections</Link>
        <ChevronRightIcon className="ud-crumb-sep" />
        <span aria-current="page">{title}</span>
      </nav>

      {detail ? (
        <PopulatedDetail
          detail={detail}
          saved={saved}
          activePlate={activePlate}
          plateTotal={plateTotal}
          safeIndex={safeIndex}
          plates={plates}
          onPrev={prev}
          onNext={next}
          onSelect={go}
          onOpenLightbox={() => setLightboxOpen(true)}
          onSave={handleSave}
          onCopy={handleCopy}
        />
      ) : (
        <EmptyDetail slug={slug} saved={saved} onSave={handleSave} onCopy={handleCopy} />
      )}

      {detail && lightboxOpen && activePlate ? (
        <PlateLightbox
          plate={activePlate}
          plates={plates}
          safeIndex={safeIndex}
          onClose={() => setLightboxOpen(false)}
          onPrev={prev}
          onNext={next}
        />
      ) : null}
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Populated detail                                                   */
/* ------------------------------------------------------------------ */

function PopulatedDetail({
  detail,
  saved,
  activePlate,
  plateTotal,
  safeIndex,
  plates,
  onPrev,
  onNext,
  onSelect,
  onOpenLightbox,
  onSave,
  onCopy,
}: {
  detail: ResolvedDetail;
  saved: boolean;
  activePlate: GalleryPlate | null;
  plateTotal: number;
  safeIndex: number;
  plates: GalleryPlate[];
  onPrev: () => void;
  onNext: () => void;
  onSelect: (index: number) => void;
  onOpenLightbox: () => void;
  onSave: () => void;
  onCopy: () => void;
}) {
  const activeTiers = TIER_ORDER.filter((tier) => detail.tierStats[tier] > 0);
  const declared = detail.declaredTiers.length
    ? TIER_ORDER.filter((tier) => detail.declaredTiers.includes(tier))
    : TIER_ORDER;
  const displayTiers = activeTiers.length > 0 ? activeTiers : declared;
  const primaryMetricLabel = detail.kind === "collection" ? "Works" : "Plates";
  const primaryMetricValue =
    detail.kind === "collection" ? detail.worksCount : plateTotal;

  return (
    <>
      <header className="ud-hero">
        <div className="ud-hero-grid">
          <div className="ud-hero-main">
            <h1 className="ud-title">{detail.title}</h1>

            <div className="ud-chips">
              {displayTiers.map((tier) => (
                <span key={tier} className={`ud-chip is-${tier}`}>
                  <span className="ud-dot" aria-hidden="true" />
                  {TIER_LABEL[tier]}
                  <span className="ud-chip-count">{detail.tierStats[tier]}</span>
                </span>
              ))}
            </div>

            <div className="ud-creator">
              <span className="u-avatar" aria-hidden="true">
                <UserIcon />
              </span>
              <span>
                <span className="ud-creator-name">{detail.creator}</span>
                <span className="ud-creator-sub">
                  {detail.kind === "collection" ? "Collection creator" : "Work creator"}
                </span>
              </span>
            </div>

            <p className="ud-lede">{detail.lede}</p>

            <div className="ud-tags" aria-label="Tags">
              {detail.tags.length > 0 ? (
                detail.tags.map((tag) => (
                  <Link
                    key={tag}
                    to={`/?q=${encodeURIComponent(tag)}`}
                    className="ud-tag is-filled"
                  >
                    <TagIcon className="ud-tag-icon" />
                    {tag}
                  </Link>
                ))
              ) : (
                <span className="ud-tag">No tags yet</span>
              )}
            </div>
          </div>

          <div className="ud-hero-side">
            <dl className="ud-metrics">
              <div className="ud-metric">
                <dt>{primaryMetricLabel}</dt>
                <dd>{serial(primaryMetricValue)}</dd>
              </div>
              <div className="ud-metric">
                <dt>
                  <EyeIcon />
                  Views
                </dt>
                <dd>{formatCount(detail.views)}</dd>
              </div>
              <div className="ud-metric">
                <dt>Saved</dt>
                <dd>{saved ? "Yes" : "No"}</dd>
              </div>
            </dl>
            <div className="ud-hero-actions">
              <button
                type="button"
                className={`u-btn ${saved ? "u-btn-ghost ud-btn-saved" : "u-btn-primary"}`}
                aria-pressed={saved}
                onClick={onSave}
              >
                {saved ? <StarIcon filled /> : <HeartIcon />}
                {saved ? "Saved" : "Save to favorites"}
              </button>
              <button type="button" className="u-btn u-btn-ghost" onClick={onCopy}>
                <ShareIcon />
                Copy link
              </button>
            </div>
          </div>
        </div>
      </header>

      <div className="ud-body">
        <div className="ud-body-main">
          <div className="ud-sec-head">
            <div className="ud-sec-title">
              <span className="ud-sec-bar" aria-hidden="true" />
              <h2 id="ud-viewer-title">Viewer</h2>
              <span className="ud-pill">{plateTotal}</span>
            </div>
            <span className="ud-sec-meta">
              {plateTotal > 0 ? "Arrow keys · Esc to close" : "Awaiting photos"}
            </span>
          </div>

          <section aria-labelledby="ud-viewer-title">
            <div className="ud-stage-frame">
              <div className="ud-stage-shell">
                {activePlate ? (
                  <div className={`u-cover ${activePlate.tint} ud-stage ud-stage-photo`}>
                    <img
                      className="ud-stage-img"
                      src={activePlate.url}
                      srcSet={activePlate.srcSet}
                      sizes="(min-width: 1200px) 960px, 100vw"
                      width={activePlate.width || undefined}
                      height={activePlate.height || undefined}
                      alt={activePlate.alt}
                      loading="eager"
                      decoding="async"
                    />
                    <span className="ud-stage-tier">
                      <TierBadge tier={activePlate.tier} />
                    </span>
                    <span className="ud-stage-index" aria-hidden="true">
                      {serial(safeIndex + 1)}
                    </span>
                  </div>
                ) : (
                  <div
                    className="u-cover u-tint-2 ud-stage"
                    role="img"
                    aria-label={`No photos in ${detail.title} yet`}
                  >
                    <span className="u-cover-ring" aria-hidden="true" />
                    <span className="u-cover-mark" aria-hidden="true">
                      <ImageIcon />
                    </span>
                    <span className="u-cover-label">No photos yet</span>
                  </div>
                )}
                <button
                  type="button"
                  className="ud-stage-expand"
                  aria-label="Open plate fullscreen"
                  onClick={onOpenLightbox}
                  disabled={!activePlate}
                >
                  <ExpandIcon />
                </button>
              </div>
              <div className="ud-stage-nav">
                <button
                  type="button"
                  className="ud-stage-btn"
                  disabled={plateTotal <= 1}
                  aria-label="Previous plate"
                  onClick={onPrev}
                >
                  <ChevronLeftIcon />
                </button>
                <span className="ud-stage-count" aria-live="polite">
                  <b>{plateTotal === 0 ? 0 : safeIndex + 1}</b> / {plateTotal}
                </span>
                <button
                  type="button"
                  className="ud-stage-btn"
                  disabled={plateTotal <= 1}
                  aria-label="Next plate"
                  onClick={onNext}
                >
                  <ChevronRightIcon />
                </button>
              </div>
            </div>

            {plates.length > 0 ? (
              <ul className="ud-strip" aria-label="Plate thumbnails">
                {plates.map((plate, plateIndex) => (
                  <li key={plate.key}>
                    <button
                      type="button"
                      className={`ud-strip-item u-cover ${plate.tint}${
                        plateIndex === safeIndex ? " is-current" : ""
                      }`}
                      aria-label={`Show plate ${plateIndex + 1}: ${plate.title}`}
                      aria-pressed={plateIndex === safeIndex}
                      onClick={() => onSelect(plateIndex)}
                    >
                      <img
                        className="ud-strip-img"
                        src={plate.url}
                        srcSet={plate.srcSet}
                        sizes="120px"
                        width={plate.width || undefined}
                        height={plate.height || undefined}
                        alt=""
                        loading="lazy"
                        decoding="async"
                      />
                      <span className="ud-strip-no" aria-hidden="true">
                        {serial(plateIndex + 1)}
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="ud-empty-note ud-viewer-empty">
                {detail.kind === "collection"
                  ? "No photos have been published in this collection yet."
                  : "No photos have been uploaded for this work yet."}
              </p>
            )}
          </section>

          <section className="ud-gallery" aria-labelledby="ud-gallery-title">
            <div className="ud-sec-head">
              <div className="ud-sec-title">
                <span className="ud-sec-bar" aria-hidden="true" />
                <h2 id="ud-gallery-title">Plates</h2>
                <span className="ud-pill">{serial(plateTotal)}</span>
              </div>
              <span className="ud-sec-meta">{detail.creator}</span>
            </div>
            {plates.length > 0 ? (
              <ul className="ud-grid" aria-label="All plates">
                {plates.map((plate, plateIndex) => (
                  <li key={plate.key}>
                    <button
                      type="button"
                      className={`ud-plate u-cover ${plate.tint}${
                        plateIndex === safeIndex ? " is-current" : ""
                      }`}
                      aria-label={`Open plate ${plateIndex + 1}: ${plate.title}`}
                      aria-pressed={plateIndex === safeIndex}
                      onClick={() => onSelect(plateIndex)}
                    >
                      <img
                        className="ud-plate-img"
                        src={plate.url}
                        srcSet={plate.srcSet}
                        sizes="(min-width: 900px) 300px, 45vw"
                        width={plate.width || undefined}
                        height={plate.height || undefined}
                        alt={plate.alt}
                        loading="lazy"
                        decoding="async"
                      />
                      <span className="ud-plate-tier">
                        <TierBadge tier={plate.tier} />
                      </span>
                      <span className="ud-plate-index">{serial(plateIndex + 1)}</span>
                      <span className="ud-plate-hover" aria-hidden="true">
                        <span>
                          <ImageIcon />
                        </span>
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            ) : (
              <div className="ud-gallery-empty" role="status">
                <span className="ud-gallery-empty-icon" aria-hidden="true">
                  <ImageIcon />
                </span>
                <div>
                  <h3>No photos yet</h3>
                  <p>
                    {detail.kind === "collection"
                      ? "Works filed in this collection have not published any images yet."
                      : "This work has no uploaded images yet. Photos will appear here once they are added in Studio."}
                  </p>
                </div>
              </div>
            )}
          </section>
        </div>

        <aside className="ud-rail" aria-label="Entry details">
          <div className="ud-rail-block">
            <h3>Actions</h3>
            <div className="ud-actions">
              <button
                type="button"
                className={`u-btn ${saved ? "u-btn-ghost ud-btn-saved" : "u-btn-primary"}`}
                aria-pressed={saved}
                onClick={onSave}
              >
                {saved ? <StarIcon filled /> : <HeartIcon />}
                {saved ? "Saved to favorites" : "Save to favorites"}
              </button>
              <button type="button" className="u-btn u-btn-ghost" onClick={onCopy}>
                <ShareIcon />
                Copy share link
              </button>
              <Link to="/favorites" className="u-link u-link-button ud-rail-link">
                View all favorites
                <ChevronRightIcon />
              </Link>
            </div>
          </div>

          <div className="ud-rail-block">
            <h3>Tiers</h3>
            <div className="ud-legend">
              {TIER_ORDER.map((tier) => (
                <span key={tier} className="ud-legend-item">
                  <span className={`ud-dot is-${tier}`} aria-hidden="true" />
                  {TIER_LABEL[tier]}
                  <small>{detail.tierStats[tier]}</small>
                </span>
              ))}
            </div>
          </div>

          <div className="ud-rail-block">
            <h3>Tags</h3>
            <div className="ud-tags">
              {detail.tags.length > 0 ? (
                detail.tags.map((tag) => (
                  <Link
                    key={tag}
                    to={`/?q=${encodeURIComponent(tag)}`}
                    className="ud-tag is-filled"
                  >
                    {tag}
                  </Link>
                ))
              ) : (
                <span className="ud-tag">No tags yet</span>
              )}
            </div>
          </div>

          <div className="ud-rail-block">
            <h3>Metadata</h3>
            <dl className="ud-meta">
              <div>
                <dt>Type</dt>
                <dd>{detail.kind === "collection" ? "Collection" : "Single work"}</dd>
              </div>
              <div>
                <dt>Creator</dt>
                <dd>{detail.creator}</dd>
              </div>
              {detail.kind === "collection" ? (
                <div>
                  <dt>Works</dt>
                  <dd>{detail.worksCount}</dd>
                </div>
              ) : null}
              {detail.collectionSlug ? (
                <div>
                  <dt>Collection</dt>
                  <dd>
                    <Link to={`/collection/${detail.collectionSlug}`} className="u-link">
                      {detail.collectionTitle || detail.collectionSlug}
                    </Link>
                  </dd>
                </div>
              ) : null}
              <div>
                <dt>Plates</dt>
                <dd>{plateTotal}</dd>
              </div>
              <div>
                <dt>Views</dt>
                <dd>{formatCount(detail.views)}</dd>
              </div>
              <div>
                <dt>Updated</dt>
                <dd>{formatDate(detail.updatedAt)}</dd>
              </div>
              <div>
                <dt>Content</dt>
                <dd>Fictional · 18+</dd>
              </div>
            </dl>
          </div>
        </aside>
      </div>

      <section className="ud-related" aria-labelledby="ud-related-title">
        <div className="ud-sec-head">
          <div className="ud-sec-title">
            <span className="ud-sec-bar" aria-hidden="true" />
            <h2 id="ud-related-title">Related works</h2>
            <span className="ud-pill">{serial(detail.related.length)}</span>
          </div>
          <span className="ud-sec-meta">From the same archive</span>
        </div>
        {detail.related.length > 0 ? (
          <div className="ud-related-grid">
            {detail.related.map((work, relatedIndex) => (
              <RelatedCard key={work.id} work={work} index={relatedIndex} />
            ))}
          </div>
        ) : (
          <p className="ud-empty-note">
            Nothing related has been published yet.
          </p>
        )}
      </section>

      <div className="ud-nav">
        <Link to="/" className="u-link">
          <ChevronLeftIcon />
          Back to the archive
        </Link>
        <Link to="/favorites" className="u-link">
          Your favorites
          <ChevronRightIcon />
        </Link>
      </div>
    </>
  );
}

function RelatedCard({ work, index }: { work: ArchiveWork; index: number }) {
  const cover = workCoverUrl(work);
  const coverPhoto = workCoverPhoto(work);
  return (
    <article className="ud-related-card u-card-real">
      <Link
        to={`/collection/${work.id}`}
        className="ud-related-link"
        aria-label={`Open ${work.title}`}
      >
        <div className={`u-cover ${TINT_CLASSES[index % TINT_CLASSES.length]}`}>
          <span className="ud-cover-tier">
            <TierBadge tier={work.tier} />
          </span>
          <CoverImage
            src={cover}
            photo={coverPhoto}
            alt={`${work.title} by ${work.creator}`}
          />
          {!cover ? (
            <>
              <span className="u-cover-mark" aria-hidden="true">
                <ImageIcon />
              </span>
              <span className="u-cover-label">No image</span>
            </>
          ) : null}
        </div>
        <span className="ud-related-title">{work.title}</span>
        <span className="ud-related-meta">
          {work.creator} · {formatCount(work.views)} views
        </span>
      </Link>
      <RelatedFavoriteButton id={work.id} label={work.title} />
    </article>
  );
}

function RelatedFavoriteButton({ id, label }: { id: string; label: string }) {
  const favorites = useFavorites();
  const active = favorites.ids.includes(id);
  return (
    <button
      type="button"
      className={`u-fav-btn u-fav-btn-card${active ? " is-active" : ""}`}
      aria-pressed={active}
      aria-label={active ? `Remove ${label} from favorites` : `Save ${label} to favorites`}
      onClick={() => {
        const nowFavorite = toggleFavorite(id);
        pushToast(
          "success",
          nowFavorite
            ? `Saved “${label}” to favorites.`
            : `Removed “${label}” from favorites.`,
        );
      }}
    >
      <StarIcon filled={active} />
    </button>
  );
}

/* ------------------------------------------------------------------ */
/* Designed empty state (preview + unknown slugs)                     */
/* ------------------------------------------------------------------ */

function EmptyDetail({
  slug,
  saved,
  onSave,
  onCopy,
}: {
  slug: string | undefined;
  saved: boolean;
  onSave: () => void;
  onCopy: () => void;
}) {
  const isUnknown = Boolean(slug) && slug !== "preview";
  const title = isUnknown ? "Collection not found" : "Collection preview";

  return (
    <>
      <header className="ud-hero">
        <div className="ud-hero-grid">
          <div className="ud-hero-main">
            <div className="ud-chips">
              {TIER_ORDER.map((tier) => (
                <span key={tier} className={`ud-chip is-${tier}`}>
                  <span className="ud-dot" aria-hidden="true" />
                  {TIER_LABEL[tier]}
                </span>
              ))}
            </div>

            <h1 className="ud-title">{title}</h1>

            <div className="ud-creator">
              <span className="u-avatar" aria-hidden="true">
                <UserIcon />
              </span>
              <span>
                <span className="ud-creator-name">Unknown creator</span>
                <span className="ud-creator-sub">Profile unavailable</span>
              </span>
            </div>

            <p className="ud-lede">
              {isUnknown
                ? `There is no collection filed under “${slug}”. The archive is intentionally empty for this preview, so only the placeholder route resolves.`
                : "No description has been published for this collection. When a creator adds one, it will appear here alongside the works, tiers, and credits."}
            </p>

            <div className="ud-tags" aria-label="Tags (empty)">
              <span className="ud-tag">No tags yet</span>
            </div>
          </div>

          <div className="ud-hero-side">
            <dl className="ud-metrics">
              <div className="ud-metric">
                <dt>Works</dt>
                <dd>0</dd>
              </div>
              <div className="ud-metric">
                <dt>
                  <EyeIcon />
                  Views
                </dt>
                <dd>0</dd>
              </div>
              <div className="ud-metric">
                <dt>Saved</dt>
                <dd>{saved ? "Yes" : "No"}</dd>
              </div>
            </dl>
            <div className="ud-hero-actions">
              {isUnknown ? (
                <Link to="/" className="u-btn u-btn-primary">
                  Browse the archive
                  <ChevronRightIcon />
                </Link>
              ) : (
                <button
                  type="button"
                  className={`u-btn ${saved ? "u-btn-ghost ud-btn-saved" : "u-btn-primary"}`}
                  aria-pressed={saved}
                  onClick={onSave}
                >
                  {saved ? <StarIcon filled /> : <HeartIcon />}
                  {saved ? "Saved" : "Save to favorites"}
                </button>
              )}
              <button type="button" className="u-btn u-btn-ghost" onClick={onCopy}>
                <ShareIcon />
                Copy link
              </button>
            </div>
          </div>
        </div>
      </header>

      <div className="ud-body">
        <div className="ud-body-main">
          <div className="ud-sec-head">
            <div className="ud-sec-title">
              <span className="ud-sec-bar" aria-hidden="true" />
              <h2 id="ud-viewer-title">Viewer</h2>
              <span className="ud-pill">0</span>
            </div>
            <span className="ud-sec-meta">No works yet</span>
          </div>

          <section aria-labelledby="ud-viewer-title">
            <div className="ud-stage-frame">
              <div className="u-cover u-tint-2 ud-stage">
                <span className="u-cover-ring" aria-hidden="true" />
                <span className="u-cover-mark" aria-hidden="true">
                  <ImageIcon />
                </span>
                <span className="u-cover-label">
                  {isUnknown ? "Nothing filed here" : "No works yet"}
                </span>
              </div>
              <div className="ud-stage-nav">
                <button type="button" className="ud-stage-btn" disabled aria-label="Previous work">
                  <ChevronLeftIcon />
                </button>
                <span className="ud-stage-count">
                  <b>0</b> / 0
                </span>
                <button type="button" className="ud-stage-btn" disabled aria-label="Next work">
                  <ChevronRightIcon />
                </button>
              </div>
            </div>

            <ul className="ud-strip" aria-label="Collection thumbnails">
              {Array.from({ length: STRIP_THUMBS }, (_, stripIndex) => (
                <li
                  key={stripIndex}
                  className={`ud-strip-item u-cover u-tint-${(stripIndex % 4) + 1}${
                    stripIndex === 0 ? " is-current" : ""
                  }`}
                  aria-hidden="true"
                >
                  <ImageIcon />
                </li>
              ))}
            </ul>
          </section>

          <section className="ud-gallery" aria-labelledby="ud-gallery-title">
            <div className="ud-sec-head">
              <div className="ud-sec-title">
                <span className="ud-sec-bar" aria-hidden="true" />
                <h2 id="ud-gallery-title">Plates</h2>
                <span className="ud-pill">000</span>
              </div>
              <span className="ud-sec-meta">Awaiting uploads</span>
            </div>
            <ul className="ud-grid" aria-label="Empty plates">
              {Array.from({ length: PLATE_PREVIEW }, (_, plateIndex) => {
                const tier = TIER_ORDER[plateIndex % TIER_ORDER.length];
                return (
                  <li
                    key={plateIndex}
                    className={`ud-plate u-cover u-tint-${(plateIndex % 4) + 1}`}
                    aria-hidden="true"
                  >
                    <span className="ud-plate-tier">
                      <TierBadge tier={tier} />
                    </span>
                    <span className="ud-plate-index">{serial(plateIndex + 1)}</span>
                    <span className="ud-plate-hover">
                      <span>
                        <ImageIcon />
                      </span>
                    </span>
                  </li>
                );
              })}
            </ul>
          </section>
        </div>

        <aside className="ud-rail" aria-label="Collection details">
          <div className="ud-rail-block">
            <h3>Actions</h3>
            <div className="ud-actions">
              {isUnknown ? (
                <Link to="/" className="u-btn u-btn-primary">
                  Browse the archive
                </Link>
              ) : (
                <button
                  type="button"
                  className={`u-btn ${saved ? "u-btn-ghost ud-btn-saved" : "u-btn-primary"}`}
                  aria-pressed={saved}
                  onClick={onSave}
                >
                  {saved ? <StarIcon filled /> : <HeartIcon />}
                  {saved ? "Saved to favorites" : "Save to favorites"}
                </button>
              )}
              <button type="button" className="u-btn u-btn-ghost" onClick={onCopy}>
                <ShareIcon />
                Copy share link
              </button>
            </div>
          </div>

          <div className="ud-rail-block">
            <h3>Tiers</h3>
            <div className="ud-legend">
              {TIER_ORDER.map((tier) => (
                <span key={tier} className="ud-legend-item">
                  <span className={`ud-dot is-${tier}`} aria-hidden="true" />
                  {TIER_LABEL[tier]}
                  <small>0</small>
                </span>
              ))}
            </div>
          </div>

          <div className="ud-rail-block">
            <h3>Tags</h3>
            <div className="u-chip-row">
              <GhostTag width={52} />
              <GhostTag width={72} />
              <GhostTag width={44} />
              <GhostTag width={64} />
            </div>
          </div>

          <div className="ud-rail-block">
            <h3>Metadata</h3>
            <dl className="ud-meta">
              <div>
                <dt>Published</dt>
                <dd>Not yet</dd>
              </div>
              <div>
                <dt>Updated</dt>
                <dd>Not yet</dd>
              </div>
              <div>
                <dt>Visibility</dt>
                <dd>Public preview</dd>
              </div>
              <div>
                <dt>Content</dt>
                <dd>Fictional · 18+</dd>
              </div>
            </dl>
          </div>
        </aside>
      </div>

      <section className="ud-related" aria-labelledby="ud-related-title">
        <div className="ud-sec-head">
          <div className="ud-sec-title">
            <span className="ud-sec-bar" aria-hidden="true" />
            <h2 id="ud-related-title">Related collections</h2>
            <span className="ud-pill">000</span>
          </div>
          <span className="ud-sec-meta">Nothing published</span>
        </div>
        <div className="ud-related-grid">
          {Array.from({ length: RELATED_CARDS }, (_, relatedIndex) => (
            <div key={relatedIndex} className="ud-related-card" aria-hidden="true">
              <div className={`u-cover u-tint-${(relatedIndex % 4) + 1}`}>
                <span className="u-cover-mark">
                  <ImageIcon />
                </span>
              </div>
              <SkeletonLine width={[78, 62, 70, 54][relatedIndex % 4]} />
              <SkeletonLine width={[42, 36, 48, 32][relatedIndex % 4]} className="u-skel-sm" />
            </div>
          ))}
        </div>
        <p className="ud-empty-note">Nothing related has been published yet.</p>
      </section>

      <div className="ud-nav">
        <Link to="/" className="u-link">
          <ChevronLeftIcon />
          Back to the archive
        </Link>
        <Link to="/collection/preview" className="u-link">
          Collection preview
          <ChevronRightIcon />
        </Link>
      </div>
    </>
  );
}

/* ------------------------------------------------------------------ */
/* Lightbox                                                           */
/* ------------------------------------------------------------------ */

function PlateLightbox({
  plate,
  plates,
  safeIndex,
  onClose,
  onPrev,
  onNext,
}: {
  plate: GalleryPlate;
  plates: GalleryPlate[];
  safeIndex: number;
  onClose: () => void;
  onPrev: () => void;
  onNext: () => void;
}) {
  const closeRef = useRef<HTMLButtonElement>(null);
  const dialogRef = useRef<HTMLDivElement>(null);
  const openerRef = useRef<HTMLElement | null>(null);
  const touchRef = useRef<{ x: number; y: number; t: number } | null>(null);

  useEffect(() => {
    /* Remember what opened the dialog so focus can return to it on close. */
    openerRef.current = document.activeElement as HTMLElement | null;
    closeRef.current?.focus();
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = previousOverflow;
      const opener = openerRef.current;
      if (opener && typeof opener.focus === "function" && document.contains(opener)) {
        opener.focus();
      }
    };
  }, []);

  useEffect(() => {
    function handleKey(event: KeyboardEvent) {
      if (event.key === "Escape") {
        event.preventDefault();
        onClose();
        return;
      }
      if (event.key === "ArrowLeft") {
        event.preventDefault();
        onPrev();
        return;
      }
      if (event.key === "ArrowRight") {
        event.preventDefault();
        onNext();
        return;
      }
      if (event.key === "Tab" && dialogRef.current) {
        const focusables = dialogRef.current.querySelectorAll<HTMLElement>(
          "button:not([disabled]), a[href]",
        );
        if (focusables.length === 0) return;
        const first = focusables[0];
        const last = focusables[focusables.length - 1];
        if (event.shiftKey && document.activeElement === first) {
          event.preventDefault();
          last.focus();
        } else if (!event.shiftKey && document.activeElement === last) {
          event.preventDefault();
          first.focus();
        }
      }
    }
    document.addEventListener("keydown", handleKey);
    return () => document.removeEventListener("keydown", handleKey);
  }, [onClose, onPrev, onNext]);

  const onlyOne = plates.length <= 1;

  /* Horizontal swipe on the stage moves between plates. A swipe must travel
     further horizontally than vertically and pass a 44px threshold, so a tap
     or a vertical drag never closes the dialog or skips a plate. */
  function handleTouchStart(event: React.TouchEvent<HTMLDivElement>) {
    const touch = event.touches[0];
    if (!touch) return;
    touchRef.current = { x: touch.clientX, y: touch.clientY, t: Date.now() };
  }

  function handleTouchEnd(event: React.TouchEvent<HTMLDivElement>) {
    const start = touchRef.current;
    touchRef.current = null;
    if (!start || onlyOne) return;
    const touch = event.changedTouches[0];
    if (!touch) return;
    const dx = touch.clientX - start.x;
    const dy = touch.clientY - start.y;
    if (Math.abs(dx) < 44 || Math.abs(dx) <= Math.abs(dy) * 1.2) return;
    if (Date.now() - start.t > 900) return;
    if (dx < 0) onNext();
    else onPrev();
  }

  return (
    <div className="ud-lightbox" onClick={onClose}>
      <div
        ref={dialogRef}
        className="ud-lightbox-inner"
        role="dialog"
        aria-modal="true"
        aria-label={`${plate.title} fullscreen`}
        onClick={(event) => event.stopPropagation()}
      >
        <div className="ud-lightbox-bar">
          <span className="ud-lightbox-count" aria-hidden="true">
            {String(safeIndex + 1).padStart(2, "0")} / {plates.length}
          </span>
          <button
            ref={closeRef}
            type="button"
            className="ud-lightbox-btn"
            aria-label="Close fullscreen (Escape)"
            onClick={onClose}
          >
            <CloseIcon />
          </button>
        </div>
        <div
          className="ud-lightbox-stage"
          onTouchStart={handleTouchStart}
          onTouchEnd={handleTouchEnd}
        >
          <button
            type="button"
            className="ud-lightbox-btn ud-lightbox-prev"
            aria-label="Previous plate"
            disabled={onlyOne}
            onClick={onPrev}
          >
            <ChevronLeftIcon />
          </button>
          <div className={`u-cover ${plate.tint} ud-lightbox-plate`}>
            <img
              className="ud-lightbox-img"
              src={plate.lightboxUrl}
              width={plate.width || undefined}
              height={plate.height || undefined}
              alt={plate.alt}
              decoding="async"
            />
            <span className="ud-stage-tier">
              <TierBadge tier={plate.tier} />
            </span>
          </div>
          <button
            type="button"
            className="ud-lightbox-btn ud-lightbox-next"
            aria-label="Next plate"
            disabled={onlyOne}
            onClick={onNext}
          >
            <ChevronRightIcon />
          </button>
        </div>
        <p className="ud-lightbox-caption" aria-live="polite">
          {plate.title}
          {plate.width && plate.height ? ` · ${plate.width} × ${plate.height}` : ""}
        </p>
      </div>
    </div>
  );
}

function ExpandIcon() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.6} aria-hidden="true">
      <path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

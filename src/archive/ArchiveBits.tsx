import { useEffect, useState, type ReactNode } from "react";
import { Link } from "react-router-dom";
import { EyeIcon, ImageIcon, StarIcon } from "./ArchiveIcons";
import { isFavorite, pushToast, toggleFavorite, useFavorites } from "./archiveStore";
import {
  collectionCoverPhoto as apiCollectionCoverPhoto,
  coverUrl,
  photoImageUrl as apiPhotoImageUrl,
  photoSrcSet,
  workCoverPhoto as apiWorkCoverPhoto,
} from "./archiveApi";
import {
  TIER_LABEL,
  type ArchiveCollection,
  type ArchivePhoto,
  type ArchiveWork,
  type Tier,
  type TierFilter,
} from "./archiveData";

export function serial(value: number): string {
  return String(value).padStart(3, "0");
}

export function SkeletonLine({
  width = 100,
  className = "",
}: {
  width?: number;
  className?: string;
}) {
  return (
    <span
      className={`u-skel ${className}`.trim()}
      style={{ width: `${width}%` }}
      aria-hidden="true"
    />
  );
}

export function TierBadge({ tier, label }: { tier: TierFilter; label?: string }) {
  const text = label ?? (tier === "all" ? "All" : TIER_LABEL[tier]);
  return <span className={`u-tier u-tier-${tier}`}>{text}</span>;
}

const CARD_TIERS: Tier[] = ["innocent", "lewd", "sinful"];
const CARD_TITLE_WIDTHS = [82, 64, 74, 58];
const CARD_CREATOR_WIDTHS = [46, 38, 52, 42];

export function WorkCardSkeleton({ index }: { index: number }) {
  const tint = (index % 4) + 1;
  const tier = CARD_TIERS[index % CARD_TIERS.length];
  return (
    <Link
      to="/collection/preview"
      className="u-card"
      aria-label={`Open empty collection preview, plate ${serial(index + 1)}`}
    >
      <div className={`u-cover u-tint-${tint}`}>
        <span className="u-cover-ring" aria-hidden="true" />
        <span className="u-card-tier">
          <TierBadge tier={tier} />
        </span>
        <span className="u-cover-mark" aria-hidden="true">
          <ImageIcon />
        </span>
        <span className="u-cover-label">No image</span>
      </div>
      <div className="u-card-body">
        <SkeletonLine
          width={CARD_TITLE_WIDTHS[index % CARD_TITLE_WIDTHS.length]}
          className="u-skel-title"
        />
        <div className="u-card-creator">
          <span className="u-avatar u-avatar-sm" aria-hidden="true" />
          <SkeletonLine
            width={CARD_CREATOR_WIDTHS[index % CARD_CREATOR_WIDTHS.length]}
            className="u-skel-sm"
          />
        </div>
        <div className="u-card-foot">
          <EyeIcon className="u-mini-icon" />
          <span>0 views</span>
        </div>
      </div>
    </Link>
  );
}

export function TrendingRowSkeleton({ rank }: { rank: number }) {
  return (
    <li className="u-trend-row" aria-hidden="true">
      <span className="u-trend-rank">{String(rank).padStart(2, "0")}</span>
      <span className={`u-trend-thumb u-cover u-tint-${(rank % 4) + 1}`} />
      <span className="u-trend-info">
        <SkeletonLine width={70 - (rank % 3) * 12} />
        <SkeletonLine width={40} className="u-skel-sm" />
      </span>
      <span className="u-trend-views">0 views</span>
    </li>
  );
}

export function RecentCardSkeleton({ index }: { index: number }) {
  return (
    <li className="u-recent-card" aria-hidden="true">
      <div className={`u-cover u-tint-${(index % 4) + 1}`}>
        <span className="u-cover-mark">
          <ImageIcon />
        </span>
      </div>
      <SkeletonLine width={[80, 60, 70, 50, 66][index % 5]} />
      <SkeletonLine width={[45, 38, 50, 34, 42][index % 5]} className="u-skel-sm" />
    </li>
  );
}

export function GhostTag({ width }: { width: number }) {
  return <span className="u-chip-ghost" style={{ width }} aria-hidden="true" />;
}

export function PlaceholderLink({ children }: { children: ReactNode }) {
  return (
    <a
      href="#"
      className="u-footer-link"
      aria-disabled="true"
      title="Not available in this preview"
      onClick={(event) => event.preventDefault()}
    >
      {children}
    </a>
  );
}

export function formatCount(value: number): string {
  if (!Number.isFinite(value) || value <= 0) return "0";
  if (value >= 1_000_000) {
    const n = value / 1_000_000;
    return `${n >= 10 ? Math.round(n) : n.toFixed(1).replace(/\.0$/, "")}M`;
  }
  if (value >= 1_000) {
    const n = value / 1_000;
    return `${n >= 10 ? Math.round(n) : n.toFixed(1).replace(/\.0$/, "")}k`;
  }
  return String(value);
}

/*
 * Favorite toggle. Reads/writes the shared archive store directly, so any card
 * on any page stays in sync. Uses the store snapshot (not a prop) for its
 * pressed state so the header badge and the card always agree.
 */
export function FavoriteButton({
  id,
  label,
  className = "",
}: {
  id: string;
  label: string;
  className?: string;
}) {
  const favorites = useFavorites();
  const active = favorites.ids.includes(id);
  return (
    <button
      type="button"
      className={`u-fav-btn${active ? " is-active" : ""} ${className}`.trim()}
      aria-pressed={active}
      aria-label={active ? `Remove ${label} from favorites` : `Save ${label} to favorites`}
      onClick={(event) => {
        event.preventDefault();
        event.stopPropagation();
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

const WORK_TINTS = ["u-tint-1", "u-tint-2", "u-tint-3", "u-tint-4"];

/* Resolve the media URL of a single uploaded photo. */
export function photoImageUrl(photo: ArchivePhoto): string {
  return apiPhotoImageUrl(photo);
}

/* Public URL for a work's cover (chosen cover, then first photo). */
export function workCoverUrl(work: ArchiveWork): string | undefined {
  return coverUrl(work);
}

/* Photo record behind a work's cover, for responsive srcSet rendering. */
export function workCoverPhoto(work: ArchiveWork): ArchivePhoto | undefined {
  return apiWorkCoverPhoto(work);
}

/* Photo record behind a collection's cover. */
export function collectionCoverPhoto(
  collection: ArchiveCollection,
  works: ArchiveWork[],
): ArchivePhoto | undefined {
  return apiCollectionCoverPhoto(collection, works);
}

/* Public cover for a collection: first member work with an image. */
export function collectionCoverUrl(
  collection: ArchiveCollection,
  works: ArchiveWork[],
): string | undefined {
  const photo = apiCollectionCoverPhoto(collection, works);
  if (photo) return photoImageUrl(photo);
  const members = works
    .filter((work) => work.collectionSlug === collection.slug)
    .map((work) => workCoverUrl(work))
    .filter((url): url is string => Boolean(url));
  return members[0];
}

export { mediaUrl, photoSrcSet, photoVariantUrl, photoLightboxUrl } from "./archiveApi";

/*
 * Real uploaded image inside a `.u-cover` container. Falls back to the
 * container's gradient placeholder if the image fails to load, so offline and
 * broken-media cases never leave a torn icon behind.
 */
export function CoverImage({
  src,
  photo,
  srcSet,
  sizes,
  alt,
  className = "",
  eager = false,
}: {
  src?: string;
  /* When given, supplies sm/md/lg srcSet and intrinsic width/height. */
  photo?: ArchivePhoto;
  srcSet?: string;
  sizes?: string;
  alt: string;
  className?: string;
  eager?: boolean;
}) {
  const [failed, setFailed] = useState(false);
  const resolvedSrc = src ?? (photo ? apiPhotoImageUrl(photo) : undefined);
  const resolvedSrcSet = srcSet ?? photoSrcSet(photo);
  useEffect(() => {
    setFailed(false);
  }, [resolvedSrc]);
  if (!resolvedSrc || failed) return null;
  return (
    <img
      src={resolvedSrc}
      srcSet={resolvedSrcSet || undefined}
      sizes={resolvedSrcSet ? sizes ?? "(max-width: 640px) 50vw, 360px" : undefined}
      alt={alt}
      width={photo?.width || undefined}
      height={photo?.height || undefined}
      className={`u-cover-img ${className}`.trim()}
      loading={eager ? "eager" : "lazy"}
      decoding="async"
      onError={() => setFailed(true)}
    />
  );
}

/* A populated work card (used when fixture data exists). Mirrors WorkCardSkeleton. */
export function WorkCard({ work, index }: { work: ArchiveWork; index: number }) {
  const tint = WORK_TINTS[index % WORK_TINTS.length];
  const cover = workCoverUrl(work);
  const coverPhoto = workCoverPhoto(work);
  return (
    <article className="u-card u-card-real">
      <Link
        to={`/collection/${work.id}`}
        className="u-card-link"
        aria-label={`Open ${work.title}`}
      >
        <div className={`u-cover ${tint}`}>
          <span className="u-cover-ring" aria-hidden="true" />
          <span className="u-card-tier">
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
        <div className="u-card-body">
          <span className="u-card-title">{work.title}</span>
          <div className="u-card-creator">
            <span className="u-avatar u-avatar-sm" aria-hidden="true" />
            <span className="u-card-creator-name">{work.creator}</span>
          </div>
          <div className="u-card-foot">
            <EyeIcon className="u-mini-icon" />
            <span>{formatCount(work.views)} views</span>
          </div>
        </div>
      </Link>
      <FavoriteButton id={work.id} label={work.title} className="u-fav-btn-card" />
    </article>
  );
}

/* Convenience re-exports so pages don't reach into the store for one-liners. */
export { isFavorite, toggleFavorite };

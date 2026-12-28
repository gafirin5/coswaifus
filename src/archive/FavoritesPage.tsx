import { Link } from "react-router-dom";
import {
  ArrowUpRightIcon,
  ChevronRightIcon,
  EyeIcon,
  HeartIcon,
  ImageIcon,
  LockIcon,
  StarIcon,
  TagIcon,
  UserIcon,
} from "./ArchiveIcons";
import {
  CoverImage,
  TierBadge,
  collectionCoverPhoto,
  collectionCoverUrl,
  formatCount,
  workCoverPhoto,
  workCoverUrl,
} from "./ArchiveBits";
import {
  type ArchiveCollection,
  type ArchiveWork,
  type Tier,
} from "./archiveData";
import { pushToast, toggleFavorite, useCatalog, useFavorites } from "./archiveStore";
import "../styles/archive-detail.css";

const EMPTY_PLATES = 3;
const TINT_CLASSES = ["u-tint-1", "u-tint-2", "u-tint-3", "u-tint-4"];

const FAV_POINTS = [
  {
    icon: <HeartIcon />,
    text: "Save any work or collection with one tap.",
  },
  {
    icon: <LockIcon />,
    text: "Your list lives only in this browser, so it stays private.",
  },
  {
    icon: <UserIcon />,
    text: "Pick up where you left off on this device.",
  },
];

type SavedItem =
  | { kind: "work"; id: string; work: ArchiveWork }
  | { kind: "collection"; id: string; collection: ArchiveCollection };

function collectionTier(collection: ArchiveCollection): Tier {
  if (collection.tiers.includes("sinful")) return "sinful";
  if (collection.tiers.includes("lewd")) return "lewd";
  return "innocent";
}

function RemoveFavoriteButton({ id, label }: { id: string; label: string }) {
  return (
    <button
      type="button"
      className="u-fav-btn u-fav-btn-card is-active"
      aria-pressed
      aria-label={`Remove ${label} from favorites`}
      onClick={() => {
        toggleFavorite(id);
        pushToast("info", `Removed “${label}” from favorites.`);
      }}
    >
      <StarIcon filled />
    </button>
  );
}

function SavedWorkCard({ item, index }: { item: Extract<SavedItem, { kind: "work" }>; index: number }) {
  const { work } = item;
  const cover = workCoverUrl(work);
  const coverPhoto = workCoverPhoto(work);
  return (
    <article className="ud-fav-card u-card-real">
      <Link
        to={`/collection/${work.id}`}
        className="ud-fav-card-link"
        aria-label={`Open ${work.title}`}
      >
        <div className={`u-cover ${TINT_CLASSES[index % TINT_CLASSES.length]}`}>
          <span className="u-cover-tier">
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
        <span className="ud-fav-card-body">
          <span className="ud-fav-card-kind">Work</span>
          <span className="ud-fav-card-title">{work.title}</span>
          <span className="ud-fav-card-meta">
            <UserIcon className="u-mini-icon" />
            {work.creator}
          </span>
          <span className="ud-fav-card-views">
            <EyeIcon className="u-mini-icon" />
            {formatCount(work.views)} views
          </span>
        </span>
      </Link>
      <RemoveFavoriteButton id={item.id} label={work.title} />
    </article>
  );
}

function SavedCollectionCard({
  item,
  index,
  works,
}: {
  item: Extract<SavedItem, { kind: "collection" }>;
  index: number;
  works: ArchiveWork[];
}) {
  const { collection } = item;
  const cover = collectionCoverUrl(collection, works);
  const coverPhoto = collectionCoverPhoto(collection, works);
  return (
    <article className="ud-fav-card u-card-real">
      <Link
        to={`/collection/${collection.slug}`}
        className="ud-fav-card-link"
        aria-label={`Open ${collection.title}`}
      >
        <div className={`u-cover ${TINT_CLASSES[index % TINT_CLASSES.length]}`}>
          <span className="u-cover-tier">
            <TierBadge tier={collectionTier(collection)} />
          </span>
          <CoverImage
            src={cover}
            photo={coverPhoto}
            alt={`${collection.title} collection cover`}
          />
          {!cover ? (
            <>
              <span className="u-cover-mark" aria-hidden="true">
                <TagIcon />
              </span>
              <span className="u-cover-label">Collection</span>
            </>
          ) : null}
        </div>
        <span className="ud-fav-card-body">
          <span className="ud-fav-card-kind">Collection</span>
          <span className="ud-fav-card-title">{collection.title}</span>
          <span className="ud-fav-card-meta">
            <UserIcon className="u-mini-icon" />
            {collection.creator}
          </span>
          <span className="ud-fav-card-views">
            {collection.works} works · {formatCount(collection.views)} views
          </span>
        </span>
      </Link>
      <RemoveFavoriteButton id={item.id} label={collection.title} />
    </article>
  );
}

export default function FavoritesPage() {
  const favorites = useFavorites();
  const catalog = useCatalog();

  const saved: SavedItem[] = favorites.ids
    .map((id): SavedItem | null => {
      const work = catalog.works.find((item) => item.id === id);
      if (work) return { kind: "work", id, work };
      const collection = catalog.collections.find((item) => item.slug === id);
      if (collection) return { kind: "collection", id, collection };
      return null;
    })
    .filter((item): item is SavedItem => item !== null);

  const unresolved = favorites.ids.length - saved.length;
  const count = saved.length;

  return (
    <div className="ud-simple u-shell">
      <nav className="ud-crumbs" aria-label="Breadcrumb">
        <Link to="/">Archive</Link>
        <ChevronRightIcon className="ud-crumb-sep" />
        <span aria-current="page">Favorites</span>
      </nav>

      <div className="ud-sec-head ud-fav-head">
        <div className="ud-sec-title">
          <span className="ud-sec-bar" aria-hidden="true" />
          <h1 id="ud-favorites-title">Favorites</h1>
          <span className="ud-pill" aria-live="polite">
            {count}
          </span>
        </div>
        <span className="ud-sec-meta">
          {count === 0
            ? "Saved works"
            : `${count} saved${unresolved > 0 ? ` · ${unresolved} not in catalog` : ""}`}
        </span>
      </div>

      <div className="ud-fav-layout">
        {count === 0 ? (
          <section className="ud-empty" aria-labelledby="ud-empty-title">
            <span className="ud-empty-icon" aria-hidden="true">
              <HeartIcon />
            </span>
            <h2 id="ud-empty-title">Nothing saved yet</h2>
            <p>
              Save any work or collection from the archive and it collects here, newest first.
              Your list is kept locally in this browser for the demo.
            </p>
            <div className="ud-hero-actions">
              <Link to="/" className="u-btn u-btn-primary">
                Browse the archive
                <ArrowUpRightIcon />
              </Link>
              <Link to="/login" className="u-btn u-btn-ghost">
                Sign in
              </Link>
            </div>

            <div className="ud-empty-grid" aria-hidden="true">
              <span className="ud-empty-grid-label">Your saved works will appear here</span>
              {Array.from({ length: EMPTY_PLATES }, (_, plateIndex) => (
                <div key={plateIndex} className={`u-cover u-tint-${(plateIndex % 4) + 1}`}>
                  <span className="u-cover-mark">
                    <ImageIcon />
                  </span>
                </div>
              ))}
            </div>
          </section>
        ) : (
          <section aria-labelledby="ud-fav-list-title">
            <h2 id="ud-fav-list-title" className="u-visually-hidden">
              Saved works and collections
            </h2>
            <ul className="ud-fav-grid">
              {saved.map((item, index) =>
                item.kind === "work" ? (
                  <li key={item.id}>
                    <SavedWorkCard item={item} index={index} />
                  </li>
                ) : (
                  <li key={item.id}>
                    <SavedCollectionCard item={item} index={index} works={catalog.works} />
                  </li>
                ),
              )}
            </ul>
            <p className="ud-fav-foot">
              <span>{count} saved · newest first</span>
              <Link to="/" className="u-link u-link-button">
                Keep browsing
                <ChevronRightIcon />
              </Link>
            </p>
          </section>
        )}

        <aside className="ud-fav-aside" aria-label="About favorites">
          <h2>How favorites work</h2>
          <p>A quiet shelf for the pieces worth keeping close.</p>
          <ul className="ud-fav-list">
            {FAV_POINTS.map((point) => (
              <li key={point.text}>
                {point.icon}
                <span>{point.text}</span>
              </li>
            ))}
          </ul>
          <p className="ud-fav-note">Demo session · saved in this browser only.</p>
        </aside>
      </div>
    </div>
  );
}


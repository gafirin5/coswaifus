import { Link, useLocation } from "react-router-dom";
import { ArrowUpRightIcon, ChevronRightIcon, SearchIcon } from "./ArchiveIcons";
import "../styles/archive.css";

/*
 * In-app 404 view. Without it React Router renders an empty <Outlet/> for any
 * unknown path, so the visitor gets a blank page while the head tags already
 * say "Page not found" and noindex.
 */
export default function ArchiveNotFoundPage() {
  const { pathname } = useLocation();
  const shown = pathname.length > 64 ? `${pathname.slice(0, 64)}…` : pathname;

  return (
    <div className="u-directory u-shell">
      <nav className="u-dcrumbs" aria-label="Breadcrumb">
        <Link to="/">Archive</Link>
        <ChevronRightIcon className="u-crumb-sep" />
        <span aria-current="page">Page not found</span>
      </nav>

      <header className="u-dir-hero">
        <div className="u-dir-hero-main">
          <h1 className="u-dir-title">This page isn’t in the archive.</h1>
          <p className="u-dir-lede">
            The address <code>{shown}</code> doesn’t match any published page, work or
            collection. It may have been renamed, unpublished, or mistyped.
          </p>
        </div>
      </header>

      <div className="u-dir-empty" role="status">
        <div className="u-dir-empty-head">
          <span className="u-dir-empty-icon" aria-hidden="true">
            <SearchIcon />
          </span>
          <h2 className="u-dir-empty-title">Where to go from here</h2>
        </div>
        <p className="u-dir-empty-text">
          Start from the index, browse the collections, or search for a title, creator
          or tag from the bar at the top of the page.
        </p>
        <Link to="/" className="u-btn u-btn-primary">
          Back to the index
          <ArrowUpRightIcon />
        </Link>
      </div>
    </div>
  );
}

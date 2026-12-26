import { useEffect, useRef, useState, type FormEvent } from "react";
import { Link, NavLink, Outlet, useLocation, useNavigate } from "react-router-dom";
import {
  CloseIcon,
  HeartIcon,
  LogoutIcon,
  MenuIcon,
  SearchIcon,
  UmbraMark,
  UserIcon,
} from "./ArchiveIcons";
import { GhostTag } from "./ArchiveBits";
import { ToastViewport } from "./ArchiveToasts";
import { useCatalog, useFavorites, useSession, logout } from "./archiveStore";
import "./archive.css";
import "./archive-detail.css";

const SITE_NAME = "Umbra Archive";

const PRIMARY_LINKS = [
  { to: "/archive", label: "Index", end: true },
  { to: "/archive/cosplayers", label: "Cosplayers" },
  { to: "/archive/characters", label: "Characters" },
  { to: "/archive/popular", label: "Popular" },
];

const ACCOUNT_LINKS = [
  { to: "/archive/favorites", label: "Favorites" },
  { to: "/archive/info", label: "About" },
  { to: "/archive/contact", label: "Contact" },
];

export default function ArchiveLayout() {
  const { pathname } = useLocation();
  const navigate = useNavigate();
  const catalog = useCatalog();
  const favorites = useFavorites();
  const session = useSession();

  const [query, setQuery] = useState("");
  const [menuOpen, setMenuOpen] = useState(false);
  const [accountOpen, setAccountOpen] = useState(false);

  const drawerRef = useRef<HTMLDivElement>(null);
  const menuButtonRef = useRef<HTMLButtonElement>(null);
  const accountRef = useRef<HTMLDivElement>(null);
  const accountButtonRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    window.scrollTo(0, 0);
    setMenuOpen(false);
    setAccountOpen(false);
  }, [pathname]);

  useEffect(() => {
    const previous = document.title;
    document.title = `${SITE_NAME} - character work index`;
    return () => {
      document.title = previous;
    };
  }, []);

  /* Mobile drawer: lock scroll, move focus in, restore on close, Escape closes. */
  useEffect(() => {
    if (!menuOpen) return;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const firstLink = drawerRef.current?.querySelector<HTMLElement>(
      "a, button, input",
    );
    firstLink?.focus();
    return () => {
      document.body.style.overflow = previousOverflow;
    };
  }, [menuOpen]);

  /* Account dropdown: close on an outside pointer press, like a native menu. */
  useEffect(() => {
    if (!accountOpen) return;
    function handlePointer(event: MouseEvent) {
      if (
        accountRef.current &&
        !accountRef.current.contains(event.target as Node)
      ) {
        setAccountOpen(false);
      }
    }
    document.addEventListener("mousedown", handlePointer);
    return () => document.removeEventListener("mousedown", handlePointer);
  }, [accountOpen]);

  function closeMenu() {
    setMenuOpen(false);
    menuButtonRef.current?.focus();
  }

  function handleGlobalKey(event: React.KeyboardEvent<HTMLDivElement>) {
    if (event.key === "Escape") {
      if (accountOpen) {
        setAccountOpen(false);
        accountButtonRef.current?.focus();
      }
      if (menuOpen) {
        event.preventDefault();
        closeMenu();
      }
    }
    /* Simple focus trap inside the drawer. */
    if (event.key === "Tab" && menuOpen && drawerRef.current) {
      const focusables = drawerRef.current.querySelectorAll<HTMLElement>(
        "a[href], button:not([disabled]), input, [tabindex]:not([tabindex='-1'])",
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

  function handleSearch(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const trimmed = query.trim();
    navigate(trimmed ? `/archive?q=${encodeURIComponent(trimmed)}` : "/archive");
    setMenuOpen(false);
  }

  function handleLogout() {
    setAccountOpen(false);
    logout();
  }

  const favCount = favorites.ids.length;

  return (
    <div className="umbra" onKeyDown={handleGlobalKey}>
      <a href="#archive-main" className="u-skip">
        Skip to content
      </a>

      <div className="u-announce">
        <span className="u-announce-dot" aria-hidden="true" />
        <span>
          A placeholder archive · <b>18+</b> · every collection is intentionally empty
        </span>
      </div>

      <header className="u-header">
        <div className="u-header-inner u-shell">
          <button
            ref={menuButtonRef}
            type="button"
            className="u-menu-btn"
            aria-label={menuOpen ? "Close menu" : "Open menu"}
            aria-expanded={menuOpen}
            aria-controls="u-drawer"
            onClick={() => setMenuOpen((open) => !open)}
          >
            {menuOpen ? <CloseIcon /> : <MenuIcon />}
          </button>

          <Link to="/archive" className="u-brand" aria-label={`${SITE_NAME} home`}>
            <UmbraMark className="u-brand-mark" />
            <span className="u-brand-word">Umbra</span>
            <span className="u-brand-sub">Archive</span>
          </Link>

          <nav className="u-primary-nav" aria-label="Primary">
            {PRIMARY_LINKS.map((link) => (
              <NavLink
                key={link.to}
                to={link.to}
                end={link.end}
                className={({ isActive }) =>
                  `u-primary-link${isActive ? " is-active" : ""}`
                }
              >
                {link.label}
              </NavLink>
            ))}
          </nav>

          <form className="u-search" role="search" onSubmit={handleSearch}>
            <SearchIcon className="u-search-icon" />
            <input
              type="search"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="Search the archive"
              aria-label="Search the archive"
            />
          </form>

          <nav className="u-nav" aria-label="Account">
            <NavLink
              to="/archive/favorites"
              className={({ isActive }) => `u-nav-link${isActive ? " is-active" : ""}`}
              aria-label={`Favorites${favCount ? `, ${favCount} saved` : ""}`}
            >
              <HeartIcon />
              <span>Favorites</span>
              {favCount > 0 ? (
                <span className="u-badge-count" aria-hidden="true">
                  {favCount > 99 ? "99+" : favCount}
                </span>
              ) : null}
            </NavLink>

            {session ? (
              <div className="u-account" ref={accountRef}>
                <button
                  ref={accountButtonRef}
                  type="button"
                  className="u-nav-link u-account-btn"
                  aria-haspopup="menu"
                  aria-expanded={accountOpen}
                  onClick={() => setAccountOpen((open) => !open)}
                >
                  <UserIcon />
                  <span>{session.name}</span>
                </button>
                {accountOpen ? (
                  <div className="u-account-menu" role="menu" aria-label="Account">
                    <div className="u-account-id" role="presentation">
                      <span className="u-account-name">{session.name}</span>
                      <span className="u-account-email">{session.email}</span>
                    </div>
                    <Link
                      to="/archive/favorites"
                      className="u-account-item"
                      role="menuitem"
                      onClick={() => setAccountOpen(false)}
                    >
                      <HeartIcon />
                      Favorites
                    </Link>
                    <Link
                      to="/archive/info"
                      className="u-account-item"
                      role="menuitem"
                      onClick={() => setAccountOpen(false)}
                    >
                      About the archive
                    </Link>
                    <button
                      type="button"
                      className="u-account-item u-account-logout"
                      role="menuitem"
                      onClick={handleLogout}
                    >
                      <LogoutIcon />
                      Log out
                    </button>
                  </div>
                ) : null}
              </div>
            ) : (
              <NavLink
                to="/archive/login"
                className={({ isActive }) => `u-nav-link${isActive ? " is-active" : ""}`}
                aria-label="Login"
              >
                <UserIcon />
                <span>Login</span>
              </NavLink>
            )}
          </nav>
        </div>

        <nav className="u-scroll-nav" aria-label="Primary mobile">
          {PRIMARY_LINKS.map((link) => (
            <NavLink
              key={link.to}
              to={link.to}
              end={link.end}
              className={({ isActive }) =>
                `u-scroll-link${isActive ? " is-active" : ""}`
              }
            >
              {link.label}
            </NavLink>
          ))}
        </nav>
      </header>

      {menuOpen ? (
        <div className="u-drawer-overlay" onClick={closeMenu}>
          <div
            id="u-drawer"
            ref={drawerRef}
            className="u-drawer"
            role="dialog"
            aria-modal="true"
            aria-label="Menu"
            onClick={(event) => event.stopPropagation()}
          >
            <div className="u-drawer-head">
              <Link
                to="/archive"
                className="u-brand"
                aria-label={`${SITE_NAME} home`}
                onClick={closeMenu}
              >
                <UmbraMark className="u-brand-mark" />
                <span className="u-brand-word">Umbra</span>
                <span className="u-brand-sub">Archive</span>
              </Link>
              <button
                type="button"
                className="u-icon-btn"
                aria-label="Close menu"
                onClick={closeMenu}
              >
                <CloseIcon />
              </button>
            </div>

            <form className="u-search u-drawer-search" role="search" onSubmit={handleSearch}>
              <SearchIcon className="u-search-icon" />
              <input
                type="search"
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                placeholder="Search the archive"
                aria-label="Search the archive"
              />
            </form>

            <div className="u-drawer-section">
              <h2 className="u-drawer-label">Browse</h2>
              <ul className="u-drawer-list">
                {PRIMARY_LINKS.map((link) => (
                  <li key={link.to}>
                    <NavLink to={link.to} end={link.end} onClick={closeMenu}>
                      {link.label}
                    </NavLink>
                  </li>
                ))}
              </ul>
            </div>

            <div className="u-drawer-section">
              <h2 className="u-drawer-label">Account</h2>
              <ul className="u-drawer-list">
                <li>
                  <NavLink to="/archive/favorites" onClick={closeMenu}>
                    Favorites{favCount ? ` (${favCount})` : ""}
                  </NavLink>
                </li>
                {ACCOUNT_LINKS.map((link) => (
                  <li key={link.to}>
                    <NavLink to={link.to} onClick={closeMenu}>
                      {link.label}
                    </NavLink>
                  </li>
                ))}
                {session ? (
                  <li>
                    <button
                      type="button"
                      className="u-drawer-logout"
                      onClick={() => {
                        closeMenu();
                        handleLogout();
                      }}
                    >
                      Log out ({session.email})
                    </button>
                  </li>
                ) : (
                  <li>
                    <NavLink to="/archive/login" onClick={closeMenu}>
                      Login
                    </NavLink>
                  </li>
                )}
              </ul>
            </div>
          </div>
        </div>
      ) : null}

      <main id="archive-main" className="u-main">
        <Outlet />
      </main>

      <ToastViewport />

      <footer className="u-footer">
        <div className="u-footer-top u-shell">
          <div className="u-footer-brand">
            <Link to="/archive" className="u-brand" aria-label={`${SITE_NAME} home`}>
              <UmbraMark className="u-brand-mark" />
              <span className="u-brand-word">Umbra</span>
            </Link>
            <p>An index of character works, kept in the dark.</p>
            <span className="u-adult">18+</span>
          </div>

          <div className="u-footer-col">
            <h2>Popular Tags</h2>
            {catalog.popularTags.length === 0 ? (
              <>
                <div className="u-tag-cloud">
                  <GhostTag width={54} />
                  <GhostTag width={78} />
                  <GhostTag width={44} />
                  <GhostTag width={66} />
                  <GhostTag width={52} />
                  <GhostTag width={84} />
                </div>
                <p className="u-footer-empty">No tags yet.</p>
              </>
            ) : (
              <div className="u-tag-cloud">
                {catalog.popularTags.map((tag) => (
                  <Link
                    key={tag}
                    to={`/archive?q=${encodeURIComponent(tag)}`}
                    className="u-tag"
                  >
                    {tag}
                  </Link>
                ))}
              </div>
            )}
          </div>

          <div className="u-footer-col">
            <h2>Quick Links</h2>
            <ul>
              <li>
                <Link className="u-footer-link" to="/archive">
                  Archive
                </Link>
              </li>
              <li>
                <Link className="u-footer-link" to="/archive/cosplayers">
                  Cosplayers
                </Link>
              </li>
              <li>
                <Link className="u-footer-link" to="/archive/characters">
                  Characters
                </Link>
              </li>
              <li>
                <Link className="u-footer-link" to="/archive/popular">
                  Popular
                </Link>
              </li>
              <li>
                <Link className="u-footer-link" to="/archive/favorites">
                  Favorites
                </Link>
              </li>
            </ul>
          </div>

          <div className="u-footer-col">
            <h2>Community</h2>
            <ul>
              <li>
                <Link className="u-footer-link" to="/archive/info">
                  About the archive
                </Link>
              </li>
              <li>
                <Link className="u-footer-link" to="/archive/tos">
                  Terms of use
                </Link>
              </li>
              <li>
                <Link className="u-footer-link" to="/archive/contact">
                  Contact
                </Link>
              </li>
              <li>
                <Link className="u-footer-link" to="/archive/login">
                  Sign in
                </Link>
              </li>
            </ul>
          </div>
        </div>

        <div className="u-footer-bottom u-shell">
          <span>© 2026 Umbra Archive</span>
          <span>18+ · Fictional character works only. No real people are depicted.</span>
          <span>UI prototype · placeholder content</span>
        </div>
      </footer>
    </div>
  );
}

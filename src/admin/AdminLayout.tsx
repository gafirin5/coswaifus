import { useEffect, useRef, useState, type FormEvent } from "react";
import { Link, Navigate, NavLink, Outlet, useLocation, useNavigate } from "react-router-dom";
import { Logo } from "../components/SiteHeader";
import {
  AnalyticsIcon,
  BellIcon,
  CloseIcon,
  CommentsIcon,
  DashboardIcon,
  LogoutIcon,
  MenuIcon,
  SearchIcon,
  SettingsIcon,
  ShieldIcon,
  UsersIcon,
  VideosIcon,
} from "./icons";
import { signOut, useSession } from "./store";
import { relativeTime } from "./metrics";
import { DemoTag } from "./ui";

export const NAV_ITEMS = [
  { to: "/admin", label: "Dashboard", end: true, icon: DashboardIcon },
  { to: "/admin/videos", label: "Videos", end: false, icon: VideosIcon },
  { to: "/admin/users", label: "Users & Channels", end: false, icon: UsersIcon },
  { to: "/admin/comments", label: "Comments", end: false, icon: CommentsIcon },
  { to: "/admin/analytics", label: "Analytics", end: false, icon: AnalyticsIcon },
  { to: "/admin/settings", label: "Settings", end: false, icon: SettingsIcon },
] as const;

const NOTIFICATIONS = [
  { id: "n1", tone: "amber", title: "3 comments await moderation", detail: "Open the moderation queue", to: "/admin/comments", at: "12m ago" },
  { id: "n2", tone: "cyan", title: "“Ocean Loop” processing finished", detail: "Ready to publish", to: "/admin/videos", at: "1h ago" },
  { id: "n3", tone: "green", title: "Weekly analytics report ready", detail: "Views up across the catalog", to: "/admin/analytics", at: "Yesterday" },
];

export function RequireAuth({ children }: { children: React.ReactNode }) {
  const session = useSession();
  const location = useLocation();
  if (!session) {
    return <Navigate to="/admin/login" replace state={{ from: location.pathname }} />;
  }
  return <>{children}</>;
}

function useCloseOnOutside<T extends HTMLElement>(open: boolean, onClose: () => void) {
  const ref = useRef<T>(null);
  useEffect(() => {
    if (!open) return;
    const onPointer = (event: MouseEvent) => {
      if (ref.current && !ref.current.contains(event.target as Node)) onClose();
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    document.addEventListener("mousedown", onPointer);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onPointer);
      document.removeEventListener("keydown", onKey);
    };
  }, [open, onClose]);
  return ref;
}

export default function AdminLayout() {
  const session = useSession();
  const location = useLocation();
  const navigate = useNavigate();
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [bellOpen, setBellOpen] = useState(false);
  const [profileOpen, setProfileOpen] = useState(false);
  const [search, setSearch] = useState("");
  const bellRef = useCloseOnOutside<HTMLDivElement>(bellOpen, () => setBellOpen(false));
  const profileRef = useCloseOnOutside<HTMLDivElement>(profileOpen, () => setProfileOpen(false));

  useEffect(() => {
    setDrawerOpen(false);
    setBellOpen(false);
    setProfileOpen(false);
  }, [location.pathname]);

  if (!session) return null;

  const onSearch = (event: FormEvent) => {
    event.preventDefault();
    const term = search.trim();
    navigate(term ? `/admin/videos?q=${encodeURIComponent(term)}` : "/admin/videos");
    setSearch("");
  };

  const logout = () => {
    signOut();
    navigate("/admin/login", { replace: true });
  };

  const nav = (
    <nav className="adm-nav" aria-label="Admin sections">
      {NAV_ITEMS.map((item) => {
        const Icon = item.icon;
        return (
          <NavLink
            key={item.to}
            to={item.to}
            end={item.end}
            className={({ isActive }) => `adm-nav-link${isActive ? " is-active" : ""}`}
          >
            <Icon className="adm-nav-icon" />
            <span>{item.label}</span>
          </NavLink>
        );
      })}
    </nav>
  );

  return (
    <div className={`adm-shell${drawerOpen ? " drawer-open" : ""}`}>
      <aside className="adm-sidebar" aria-label="Admin sidebar">
        <Link to="/admin" className="adm-brand" aria-label="DemoTube admin home">
          <Logo />
          <span className="adm-brand-tag">admin</span>
        </Link>
        {nav}
        <div className="adm-sidebar-foot">
          <DemoTag />
          <Link to="/" className="adm-sidebar-link">
            <ShieldIcon className="adm-nav-icon" />
            View public site
          </Link>
        </div>
      </aside>

      {drawerOpen ? (
        <div className="adm-drawer-backdrop" onClick={() => setDrawerOpen(false)} aria-hidden="true" />
      ) : null}

      <div className="adm-main">
        <header className="adm-topbar">
          <button
            type="button"
            className="adm-icon-btn adm-menu-btn"
            aria-label="Open navigation"
            onClick={() => setDrawerOpen(true)}
          >
            <MenuIcon />
          </button>
          <form className="adm-search" onSubmit={onSearch} role="search">
            <SearchIcon className="adm-search-icon" />
            <input
              type="search"
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              placeholder="Search videos, users, comments…"
              aria-label="Search admin"
            />
            <kbd>/</kbd>
          </form>
          <div className="adm-topbar-actions">
            <div className="adm-popover-wrap" ref={bellRef}>
              <button
                type="button"
                className={`adm-icon-btn${bellOpen ? " is-active" : ""}`}
                aria-label="Notifications"
                aria-expanded={bellOpen}
                onClick={() => setBellOpen((value) => !value)}
              >
                <BellIcon />
                <span className="adm-bell-dot" aria-hidden="true" />
              </button>
              {bellOpen ? (
                <div className="adm-popover" role="menu">
                  <div className="adm-popover-head">
                    <strong>Notifications</strong>
                    <DemoTag>Demo</DemoTag>
                  </div>
                  <ul className="adm-notif-list">
                    {NOTIFICATIONS.map((item) => (
                      <li key={item.id}>
                        <Link to={item.to} className="adm-notif">
                          <span className={`adm-notif-dot is-${item.tone}`} aria-hidden="true" />
                          <span className="adm-notif-text">
                            <strong>{item.title}</strong>
                            <span>{item.detail}</span>
                          </span>
                          <span className="adm-notif-time">{item.at}</span>
                        </Link>
                      </li>
                    ))}
                  </ul>
                </div>
              ) : null}
            </div>

            <div className="adm-popover-wrap" ref={profileRef}>
              <button
                type="button"
                className="adm-profile-btn"
                aria-label="Account menu"
                aria-expanded={profileOpen}
                onClick={() => setProfileOpen((value) => !value)}
              >
                <span className="avatar adm-profile-avatar" style={{ background: "linear-gradient(135deg,#8b5cf6,#22d3ee)" }}>
                  DA
                </span>
                <span className="adm-profile-text">
                  <strong>Demo Admin</strong>
                  <span>{session.email}</span>
                </span>
              </button>
              {profileOpen ? (
                <div className="adm-popover is-right" role="menu">
                  <div className="adm-profile-meta">
                    <strong>Demo Admin</strong>
                    <span>{session.email}</span>
                    <span className="adm-profile-role">Signed in · demo session</span>
                  </div>
                  <Link to="/admin/settings" className="adm-menu-item" role="menuitem">
                    <SettingsIcon className="adm-nav-icon" />
                    Settings
                  </Link>
                  <Link to="/" className="adm-menu-item" role="menuitem">
                    <ShieldIcon className="adm-nav-icon" />
                    Public site
                  </Link>
                  <button type="button" className="adm-menu-item is-danger" role="menuitem" onClick={logout}>
                    <LogoutIcon className="adm-nav-icon" />
                    Log out
                  </button>
                </div>
              ) : null}
            </div>
          </div>
        </header>

        <main className="adm-content" id="admin-content">
          <Outlet />
        </main>
      </div>

      <div className={`adm-drawer${drawerOpen ? " is-open" : ""}`} aria-hidden={!drawerOpen}>
        <div className="adm-drawer-head">
          <span className="adm-brand">
            <Logo />
          </span>
          <button
            type="button"
            className="adm-icon-btn"
            aria-label="Close navigation"
            onClick={() => setDrawerOpen(false)}
          >
            <CloseIcon />
          </button>
        </div>
        {nav}
        <div className="adm-sidebar-foot">
          <Link to="/" className="adm-sidebar-link">
            <ShieldIcon className="adm-nav-icon" />
            View public site
          </Link>
          <button type="button" className="adm-sidebar-link" onClick={logout}>
            <LogoutIcon className="adm-nav-icon" />
            Log out
          </button>
        </div>
      </div>
    </div>
  );
}

export function AdminPageHeader({
  eyebrow,
  title,
  description,
  actions,
  children,
}: {
  eyebrow?: string;
  title: string;
  description?: string;
  actions?: React.ReactNode;
  children?: React.ReactNode;
}) {
  return (
    <div className="adm-page-head">
      <div className="adm-page-head-row">
        <div>
          {eyebrow ? <p className="eyebrow">{eyebrow}</p> : null}
          <h1 className="adm-page-title">{title}</h1>
          {description ? <p className="adm-page-desc">{description}</p> : null}
        </div>
        {actions ? <div className="adm-page-actions">{actions}</div> : null}
      </div>
      {children}
    </div>
  );
}

export function ActivityList({
  items,
}: {
  items: { id: string; text: string; at: string; tone: string }[];
}) {
  return (
    <ul className="adm-activity">
      {items.map((item) => (
        <li key={item.id}>
          <span className={`adm-activity-dot is-${item.tone}`} aria-hidden="true" />
          <span className="adm-activity-text">{item.text}</span>
          <span className="adm-activity-time">{relativeTime(item.at)}</span>
        </li>
      ))}
    </ul>
  );
}

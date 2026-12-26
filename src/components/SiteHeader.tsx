import { Link, NavLink } from "react-router-dom";
import { useCatalog } from "../lib/useVideo";
import { useSiteSettings } from "../lib/useSettings";

export function Logo({ name = "DemoTube" }: { name?: string }) {
  return (
    <span className="brand">
      <span className="brand-mark" aria-hidden="true">
        <svg viewBox="0 0 24 24" fill="none">
          <path d="M9 6.5v11l9-5.5-9-5.5Z" fill="currentColor" />
        </svg>
      </span>
      <span className="brand-name">
        {name.endsWith("Tube") && name.length > 4 ? (
          <>
            {name.slice(0, -4)}
            <span>Tube</span>
          </>
        ) : (
          name
        )}
      </span>
    </span>
  );
}

export default function SiteHeader() {
  const settings = useSiteSettings();
  const { videos } = useCatalog();
  const firstId = videos[0]?.id;
  const nav = [
    { to: "/", label: "Home", end: true },
    { to: "/archive", label: "Archive", end: false },
    firstId ? { to: `/d/${firstId}`, label: "Watch demo", end: false } : null,
    firstId ? { to: `/e/${firstId}`, label: "Embed demo", end: false } : null,
  ].filter(Boolean) as { to: string; label: string; end: boolean }[];
  return (
    <header className="site-header">
      <div className="site-header-inner">
        <Link to="/" className="site-header-brand" aria-label={`${settings.siteName} home`}>
          <Logo name={settings.siteName || "DemoTube"} />
        </Link>
        <nav className="site-nav" aria-label="Primary">
          {nav.map((item) => (
            <NavLink
              key={item.to}
              to={item.to}
              end={item.end}
              className={({ isActive }) => `site-nav-link${isActive ? " is-active" : ""}`}
            >
              {item.label}
            </NavLink>
          ))}
        </nav>
        <Link to="/admin" className="site-badge is-link" aria-label="Open the admin panel">
          Admin
        </Link>
      </div>
    </header>
  );
}

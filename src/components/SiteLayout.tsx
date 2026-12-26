import type { CSSProperties } from "react";
import { Outlet } from "react-router-dom";
import SiteHeader from "./SiteHeader";
import { useSiteSettings } from "../lib/useSettings";

export default function SiteLayout() {
  const settings = useSiteSettings();
  const style = { "--brand": settings.accent } as CSSProperties;

  return (
    <div className="site" style={style}>
      <SiteHeader />
      {settings.maintenance ? (
        <div className="maintenance-banner" role="status">
          <strong>Maintenance mode</strong>
          <span>The site is read-only while an admin finishes some changes.</span>
        </div>
      ) : null}
      <main className="site-main">
        <Outlet />
      </main>
      <footer className="site-footer">
        <span>
          {settings.siteName || "DemoTube"} · {settings.tagline || "clean-room UI prototype"}
        </span>
        <span className="is-dim">Synthetic media generated locally with ffmpeg.</span>
      </footer>
    </div>
  );
}

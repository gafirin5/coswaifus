import { useMemo, useState } from "react";
import { Link } from "react-router-dom";
import VideoCard from "../components/VideoCard";
import { SearchIcon } from "../components/icons";
import { useCatalog } from "../lib/useVideo";

export default function LandingPage() {
  const { videos, loading, error } = useCatalog();
  const [query, setQuery] = useState("");

  const filtered = useMemo(() => {
    const needle = query.trim().toLowerCase();
    if (!needle) return videos;
    return videos.filter((video) =>
      [video.title, video.description, ...video.tags].join(" ").toLowerCase().includes(needle),
    );
  }, [videos, query]);

  const totalSeconds = videos.reduce((sum, video) => sum + video.duration, 0);

  return (
    <div className="landing">
      <section className="hero">
        <div className="hero-glow" aria-hidden="true" />
        <div className="hero-inner">
          <p className="eyebrow">Clean-room video UI prototype</p>
          <h1 className="hero-title">
            A modern watch page and{" "}
            <span className="gradient-text">embeddable player</span>, built from scratch.
          </h1>
          <p className="hero-sub">
            DemoTube is a small frontend/UI study: a dark watch page, a responsive HLS/MP4 player
            with custom controls, and an embed view that talks to its parent over postMessage. All
            media is synthetic ffmpeg output, and every asset here is original.
          </p>
          <div className="hero-actions">
            <Link className="button is-primary" to="/d/neon-city">
              Watch the demo
            </Link>
            <Link className="button is-ghost" to="/e/neon-city">
              Open embed player
            </Link>
          </div>
          <dl className="hero-stats">
            <div>
              <dt>Videos</dt>
              <dd>{videos.length || "…"}</dd>
            </div>
            <div>
              <dt>Total runtime</dt>
              <dd>{totalSeconds ? `${totalSeconds}s` : "…"}</dd>
            </div>
            <div>
              <dt>Streaming</dt>
              <dd>HLS + MP4</dd>
            </div>
            <div>
              <dt>Dependencies</dt>
              <dd>React · hls.js</dd>
            </div>
          </dl>
        </div>
      </section>

      <section className="listing" aria-labelledby="listing-title">
        <div className="listing-head">
          <h2 id="listing-title">Dummy catalog</h2>
          <label className="search-field">
            <SearchIcon className="search-icon" />
            <input
              type="search"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="Search titles and tags"
              aria-label="Search the catalog"
            />
          </label>
        </div>

        {loading ? <p className="status-line">Loading catalog…</p> : null}
        {error ? (
          <p className="status-line is-error" role="alert">
            {error}
          </p>
        ) : null}
        {!loading && !error && filtered.length === 0 ? (
          <p className="status-line">
            {videos.length === 0
              ? "No videos are published yet. Check back soon."
              : `No videos match “${query}”.`}
          </p>
        ) : null}

        <div className="video-grid">
          {filtered.map((video) => (
            <VideoCard key={video.id} video={video} />
          ))}
        </div>
      </section>
    </div>
  );
}

import { useCallback, useEffect, useRef, useState } from "react";
import { Link, useParams } from "react-router-dom";
import VideoCard from "../components/VideoCard";
import {
  ArrowLeftIcon,
  DownloadIcon,
  ShareIcon,
  ThumbsUpIcon,
} from "../components/icons";
import type { VideoMeta } from "../lib/api";
import { formatDate, formatTime, formatViews } from "../lib/format";
import { isEmbedOut, type EmbedCommand, type EmbedIn, type EmbedOut } from "../lib/embedMessages";
import { useCatalog, useVideo } from "../lib/useVideo";
import { approvedComments, useAdminState } from "../admin/store";
import { useSiteSettings } from "../lib/useSettings";

interface BridgeEvent {
  id: number;
  label: string;
}

function describeEvent(data: EmbedOut): string | null {
  switch (data.type) {
    case "player:ready":
      return `ready · ${Math.round(data.duration)}s${
        data.hls ? ` · HLS ${data.levels.map((level) => `${level}p`).join("/")}` : " · MP4"
      }`;
    case "player:playing":
      return "playing";
    case "player:paused":
      return "paused";
    case "player:time":
      return null;
    case "player:ended":
      return "ended";
    case "player:needs-gesture":
      return "needs gesture";
    case "player:quality":
      return `quality ${data.quality}`;
    case "player:error":
      return `error: ${data.message}`;
    default:
      return null;
  }
}

export default function WatchPage() {
  const { id } = useParams();
  const { video, loading, error } = useVideo(id);
  const catalog = useCatalog();
  const { state: adminState } = useAdminState();
  const settings = useSiteSettings();
  const comments =
    adminState && video && settings.commentsEnabled ? approvedComments(adminState, video.id) : [];
  const iframeRef = useRef<HTMLIFrameElement>(null);
  const eventId = useRef(0);
  const [bridgeEvents, setBridgeEvents] = useState<BridgeEvent[]>([]);
  const [bridgeReady, setBridgeReady] = useState(false);
  const [needsGesture, setNeedsGesture] = useState(false);
  const [progress, setProgress] = useState<{ current: number; duration: number } | null>(null);
  const [liked, setLiked] = useState(false);
  const [subscribed, setSubscribed] = useState(false);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    setBridgeReady(false);
    setNeedsGesture(false);
    setProgress(null);
    setBridgeEvents([]);
  }, [id]);

  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      const frame = iframeRef.current;
      if (!frame || event.source !== frame.contentWindow) return;
      if (!isEmbedOut(event.data)) return;
      const data = event.data;
      if (data.type === "player:ready") {
        setBridgeReady(true);
        setNeedsGesture(false);
      }
      if (data.type === "player:time") {
        setProgress({ current: data.currentTime, duration: data.duration });
        return;
      }
      if (data.type === "player:needs-gesture") setNeedsGesture(true);
      if (data.type === "player:playing") setNeedsGesture(false);
      const label = describeEvent(data);
      if (!label) return;
      eventId.current += 1;
      const entry = { id: eventId.current, label };
      setBridgeEvents((previous) => [entry, ...previous].slice(0, 6));
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, []);

  const sendCommand = useCallback((action: EmbedCommand, value?: number) => {
    const frame = iframeRef.current;
    if (!frame?.contentWindow) return;
    const message: EmbedIn = { type: "player:command", action, value };
    frame.contentWindow.postMessage(message, "*");
  }, []);

  const onShare = async () => {
    try {
      await navigator.clipboard.writeText(window.location.href);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1600);
    } catch {
      setCopied(false);
    }
  };

  if (loading) {
    return (
      <div className="page-shell">
        <p className="status-line">Loading video…</p>
      </div>
    );
  }

  if (error) {
    return (
      <div className="page-shell">
        <p className="status-line is-error" role="alert">
          {error}
        </p>
      </div>
    );
  }

  if (!video) {
    return (
      <div className="page-shell empty-state">
        <h1>Video not found</h1>
        <p>The demo catalog has no entry with id “{id}”.</p>
        <Link className="button is-primary" to="/">
          Back to the catalog
        </Link>
      </div>
    );
  }

  const related = catalog.videos.filter((item: VideoMeta) => item.id !== video.id);

  return (
    <div className="watch page-shell">
      <Link to="/" className="back-link">
        <ArrowLeftIcon />
        Back to catalog
      </Link>

      <div className="watch-grid">
        <div className="watch-main">
          <div className="watch-player-frame">
            <iframe
              key={video.id}
              ref={iframeRef}
              className="watch-embed"
              src={`/e/${video.id}`}
              title={`${video.title} player`}
              allow="autoplay; fullscreen; picture-in-picture; encrypted-media"
              allowFullScreen
            />
          </div>

          <section className="bridge-panel" aria-label="Embed postMessage bridge">
            <div className="bridge-head">
              <span className={`status-dot${bridgeReady ? " is-live" : ""}`} />
              <strong>Embed bridge</strong>
              <span className="bridge-status">
                {bridgeReady ? "connected" : "waiting for player…"}
                {progress ? ` · ${formatTime(progress.current)} / ${formatTime(progress.duration)}` : ""}
              </span>
            </div>
            <div className="bridge-actions">
              <button className="chip-button" type="button" onClick={() => sendCommand("play")}>
                Play
              </button>
              <button className="chip-button" type="button" onClick={() => sendCommand("pause")}>
                Pause
              </button>
              <button className="chip-button" type="button" onClick={() => sendCommand("mute")}>
                Mute
              </button>
              <button className="chip-button" type="button" onClick={() => sendCommand("unmute")}>
                Unmute
              </button>
              <button
                className="chip-button"
                type="button"
                onClick={() => sendCommand("seek", (progress?.duration ?? video.duration) / 2)}
              >
                Seek 50%
              </button>
              <a className="chip-button" href={`/e/${video.id}`} target="_blank" rel="noreferrer">
                Open embed
              </a>
            </div>
            {needsGesture ? (
              <p className="bridge-note">
                The player reported <code>needs-gesture</code>: the browser blocked unmuted
                autoplay. Click the play button inside the player once.
              </p>
            ) : null}
            <ul className="bridge-log" aria-live="polite">
              {bridgeEvents.length === 0 ? (
                <li className="is-dim">No events yet.</li>
              ) : (
                bridgeEvents.map((entry) => <li key={entry.id}>{entry.label}</li>)
              )}
            </ul>
          </section>

          <h1 className="watch-title">{video.title}</h1>
          <div className="watch-meta">
            <span>{formatViews(video.views)}</span>
            <span className="dot-sep" />
            <span>{formatDate(video.releaseDate)}</span>
            <span className="dot-sep" />
            <span>{formatTime(video.duration)}</span>
          </div>

          <div className="watch-actions">
            <button
              className={`pill-button${liked ? " is-active" : ""}`}
              type="button"
              onClick={() => setLiked((value) => !value)}
              aria-pressed={liked}
            >
              <ThumbsUpIcon />
              {(video.likes + (liked ? 1 : 0)).toLocaleString("en-US")}
            </button>
            <button className="pill-button" type="button" onClick={onShare}>
              <ShareIcon />
              {copied ? "Link copied" : "Share"}
            </button>
            {settings.downloadsEnabled ? (
              <details className="download-menu">
                <summary className="pill-button">
                  <DownloadIcon />
                  Download
                </summary>
                <div className="download-list">
                  {video.downloads.map((item) => (
                    <a key={item.href} href={item.href} download>
                      <span>{item.label}</span>
                      <span className="is-dim">{item.size}</span>
                    </a>
                  ))}
                  <p className="is-dim">Synthetic demo media only.</p>
                </div>
              </details>
            ) : null}
          </div>

          <div className="channel-card">
            <span
              className="avatar is-large"
              style={{ background: `linear-gradient(135deg, ${video.author.color}, #111827)` }}
              aria-hidden="true"
            >
              {video.author.initials}
            </span>
            <div className="channel-text">
              <strong>{video.author.name}</strong>
              <span className="is-dim">{video.author.handle}</span>
            </div>
            <button
              className={`button is-small${subscribed ? " is-ghost" : " is-primary"}`}
              type="button"
              onClick={() => setSubscribed((value) => !value)}
              aria-pressed={subscribed}
            >
              {subscribed ? "Subscribed" : "Subscribe"}
            </button>
          </div>

          <div className="description-card">
            <p>{video.description}</p>
            <div className="tag-row">
              {video.tags.map((tag) => (
                <span key={tag} className="tag">
                  #{tag}
                </span>
              ))}
            </div>
          </div>

          {settings.commentsEnabled ? (
            <section className="comments-card" aria-label="Comments">
              <h2 className="comments-title">Comments ({comments.length})</h2>
              {comments.length === 0 ? (
                <p className="is-dim">No approved comments yet. Moderators can approve them in the admin panel.</p>
              ) : (
                <ul className="comment-list">
                  {comments.map((comment) => (
                    <li key={comment.id} className="comment-item">
                      <span
                        className="avatar"
                        style={{ background: `linear-gradient(135deg, ${comment.color}, #111827)` }}
                        aria-hidden="true"
                      >
                        {comment.initials}
                      </span>
                      <div>
                        <div className="comment-head">
                          <strong>{comment.author}</strong>
                          <span className="is-dim">{formatDate(comment.createdAt.slice(0, 10))}</span>
                        </div>
                        <p>{comment.body}</p>
                      </div>
                    </li>
                  ))}
                </ul>
              )}
            </section>
          ) : null}
        </div>

        <aside className="watch-sidebar" aria-label="Up next">
          <h2>Up next</h2>
          <div className="sidebar-list">
            {related.map((item) => (
              <VideoCard key={item.id} video={item} compact />
            ))}
          </div>
          <div className="sidebar-note">
            <strong>About this demo</strong>
            <p>
              The watch page embeds <code>/e/{video.id}</code> in an iframe. The player posts
              events to this page and accepts commands back through <code>postMessage</code>.
            </p>
          </div>
        </aside>
      </div>
    </div>
  );
}

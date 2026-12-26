import { Link } from "react-router-dom";
import type { VideoMeta } from "../lib/api";
import { formatDate, formatTime, formatViews } from "../lib/format";

interface VideoCardProps {
  video: VideoMeta;
  compact?: boolean;
}

export default function VideoCard({ video, compact = false }: VideoCardProps) {
  return (
    <Link
      to={`/d/${video.id}`}
      className={`video-card${compact ? " is-compact" : ""}`}
      aria-label={`Watch ${video.title}`}
    >
      <div className="video-card-thumb">
        <img src={video.poster} alt="" loading="lazy" />
        <span className="video-card-duration">{formatTime(video.duration)}</span>
        {video.hls ? <span className="video-card-badge">HLS</span> : null}
      </div>
      <div className="video-card-body">
        <span
          className="avatar"
          style={{ background: `linear-gradient(135deg, ${video.author.color}, #111827)` }}
          aria-hidden="true"
        >
          {video.author.initials}
        </span>
        <div className="video-card-text">
          <h3 className="video-card-title">{video.title}</h3>
          <p className="video-card-meta">
            {video.author.name} · {formatViews(video.views)}
          </p>
          <p className="video-card-meta is-dim">{formatDate(video.releaseDate)}</p>
        </div>
      </div>
    </Link>
  );
}

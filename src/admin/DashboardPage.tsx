import { useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { AreaChart, DonutChart, Sparkline } from "./charts";
import { ActivityList, AdminPageHeader } from "./AdminLayout";
import {
  AnalyticsIcon,
  CommentsIcon,
  TrendDownIcon,
  TrendUpIcon,
  UploadIcon,
  UsersIcon,
  VideosIcon,
} from "./icons";
import {
  dashboardStats,
  formatNumber,
  RANGES,
  relativeTime,
  sparkFor,
  trafficSources,
  videoStats,
  viewsSeries,
  type RangeKey,
} from "./metrics";
import { useAdminState } from "./store";
import type { ActivityKind } from "./types";
import { DemoTag } from "./ui";

const ACTIVITY_TONE: Record<ActivityKind, string> = {
  upload: "cyan",
  edit: "brand",
  delete: "red",
  user: "green",
  comment: "amber",
  settings: "slate",
};

function Delta({ value }: { value: number }) {
  const up = value >= 0;
  return (
    <span className={`adm-delta${up ? " is-up" : " is-down"}`}>
      {up ? <TrendUpIcon /> : <TrendDownIcon />}
      {up ? "+" : ""}
      {value.toFixed(1)}%
    </span>
  );
}

export default function DashboardPage() {
  const { state } = useAdminState();
  const [range, setRange] = useState<RangeKey>("28d");
  const days = RANGES.find((item) => item.key === range)?.days ?? 28;

  const model = useMemo(() => {
    if (!state) return null;
    const stats = dashboardStats(state, days);
    const series = viewsSeries(state.videos, days);
    const sources = trafficSources(state.videos, days);
    const perVideo = state.videos
      .filter((video) => video.status === "published")
      .map((video) => videoStats(video, days))
      .sort((a, b) => b.rangeViews - a.rangeViews);
    const top = perVideo.slice(0, 5);
    const maxViews = Math.max(1, ...top.map((item) => item.rangeViews));
    const recent = [...state.videos]
      .sort((a, b) => new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime())
      .slice(0, 5);
    const pending = state.comments.filter((comment) => comment.status === "pending").length;
    return { stats, series, sources, top, maxViews, recent, pending };
  }, [state, days]);

  if (!state || !model) {
    return (
      <div className="adm-page">
        <p className="status-line">Loading dashboard…</p>
      </div>
    );
  }

  const { stats, series, sources, top, maxViews, recent, pending } = model;

  const cards = [
    {
      key: "views",
      label: "Views",
      value: formatNumber(stats.views),
      delta: stats.viewsDelta,
      icon: AnalyticsIcon,
      spark: sparkFor("views", days, stats.views),
      tone: "brand",
    },
    {
      key: "watch",
      label: "Watch time (hrs)",
      value: formatNumber(stats.watchHours),
      delta: stats.watchHoursDelta,
      icon: VideosIcon,
      spark: sparkFor("watch", days, stats.watchHours),
      tone: "cyan",
    },
    {
      key: "videos",
      label: "Published videos",
      value: formatNumber(stats.videos),
      delta: stats.videosDelta,
      icon: UploadIcon,
      spark: sparkFor("videos", days, stats.videos + 2),
      tone: "green",
    },
    {
      key: "subs",
      label: "Subscribers",
      value: formatNumber(stats.subscribers),
      delta: stats.subscribersDelta,
      icon: UsersIcon,
      spark: sparkFor("subs", days, stats.subscribers),
      tone: "amber",
    },
  ];

  return (
    <div className="adm-page">
      <AdminPageHeader
        eyebrow="Overview"
        title="Dashboard"
        description="How the DemoTube catalog is performing. All numbers are deterministic demo data."
        actions={
          <div className="adm-segmented" role="group" aria-label="Date range">
            {RANGES.map((item) => (
              <button
                key={item.key}
                type="button"
                className={`adm-seg${range === item.key ? " is-active" : ""}`}
                aria-pressed={range === item.key}
                onClick={() => setRange(item.key)}
              >
                {item.key}
              </button>
            ))}
          </div>
        }
      />

      <div className="adm-stat-grid">
        {cards.map((card) => {
          const Icon = card.icon;
          return (
            <div className={`adm-stat-card is-${card.tone}`} key={card.key} data-stat={card.key}>
              <div className="adm-stat-top">
                <span className="adm-stat-label">{card.label}</span>
                <span className="adm-stat-icon">
                  <Icon />
                </span>
              </div>
              <div className="adm-stat-value">{card.value}</div>
              <div className="adm-stat-foot">
                <Delta value={card.delta} />
                <span className="is-dim">vs previous period</span>
                <span className="adm-stat-spark">
                  <Sparkline data={card.spark} />
                </span>
              </div>
            </div>
          );
        })}
      </div>

      <div className="adm-grid-2">
        <section className="adm-card adm-span-2">
          <div className="adm-card-head">
            <div>
              <h2>Views over time</h2>
              <p className="is-dim">{RANGES.find((item) => item.key === range)?.label}</p>
            </div>
            <DemoTag />
          </div>
          <AreaChart data={series} label={`Views over the last ${days} days`} />
        </section>

        <section className="adm-card">
          <div className="adm-card-head">
            <div>
              <h2>Traffic sources</h2>
              <p className="is-dim">Where playback sessions start</p>
            </div>
          </div>
          <DonutChart data={sources} />
        </section>

        <section className="adm-card">
          <div className="adm-card-head">
            <div>
              <h2>Top videos</h2>
              <p className="is-dim">By views in range</p>
            </div>
            <Link className="adm-link" to="/admin/analytics">
              Analytics
            </Link>
          </div>
          {top.length === 0 ? (
            <p className="is-dim adm-pad">No published videos yet.</p>
          ) : (
            <ul className="adm-topvideos">
              {top.map((item) => (
                <li key={item.video.id}>
                  <img src={item.video.poster} alt="" />
                  <span className="adm-topvideo-text">
                    <Link to={`/admin/videos/${item.video.id}`} className="adm-topvideo-title">
                      {item.video.title}
                    </Link>
                    <span className="is-dim">{formatNumber(item.rangeViews)} views</span>
                    <span className="adm-bar-track is-thin">
                      <span
                        className="adm-bar-fill is-brand"
                        style={{ width: `${Math.max(3, (item.rangeViews / maxViews) * 100)}%` }}
                      />
                    </span>
                  </span>
                </li>
              ))}
            </ul>
          )}
        </section>

        <section className="adm-card">
          <div className="adm-card-head">
            <div>
              <h2>Recent uploads</h2>
              <p className="is-dim">Latest edits across the catalog</p>
            </div>
            <Link className="adm-link" to="/admin/videos">
              All videos
            </Link>
          </div>
          <ul className="adm-recent">
            {recent.map((video) => (
              <li key={video.id}>
                <img src={video.poster} alt="" />
                <span className="adm-recent-text">
                  <Link to={`/admin/videos/${video.id}`}>{video.title}</Link>
                  <span className="is-dim">
                    {video.status} · updated {relativeTime(video.updatedAt)}
                  </span>
                </span>
              </li>
            ))}
          </ul>
        </section>

        <section className="adm-card">
          <div className="adm-card-head">
            <div>
              <h2>Activity</h2>
              <p className="is-dim">Actions taken in this demo</p>
            </div>
            {pending > 0 ? (
              <Link className="adm-pill-link" to="/admin/comments">
                <CommentsIcon /> {pending} pending
              </Link>
            ) : null}
          </div>
          <ActivityList
            items={state.activity.slice(0, 8).map((item) => ({
              id: item.id,
              text: item.text,
              at: item.at,
              tone: ACTIVITY_TONE[item.kind],
            }))}
          />
        </section>
      </div>
    </div>
  );
}

import { useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { AdminPageHeader } from "./AdminLayout";
import { AreaChart, BarRow, DonutChart } from "./charts";
import { formatNumber, RANGES, trafficSources, videoStats, viewsSeries, type RangeKey } from "./metrics";
import { useAdminState } from "./store";
import { Badge, DemoTag } from "./ui";
import { formatTime } from "../lib/format";

type Metric = "views" | "likes";

export default function AnalyticsPage() {
  const { state } = useAdminState();
  const [range, setRange] = useState<RangeKey>("28d");
  const [metric, setMetric] = useState<Metric>("views");
  const days = RANGES.find((item) => item.key === range)?.days ?? 28;

  const model = useMemo(() => {
    if (!state) return null;
    const stats = state.videos.map((video) => videoStats(video, days));
    const published = stats.filter((item) => item.video.status === "published");
    const series = viewsSeries(state.videos, days);
    const sources = trafficSources(state.videos, days);
    const totalViews = published.reduce((sum, item) => sum + item.rangeViews, 0);
    const totalLikes = published.reduce((sum, item) => sum + item.likes, 0);
    const totalWatch = published.reduce((sum, item) => sum + item.watchTimeHours, 0);
    const avgDuration =
      published.length > 0
        ? published.reduce((sum, item) => sum + item.avgViewDuration, 0) / published.length
        : 0;
    return {
      published: published.sort((a, b) => b.rangeViews - a.rangeViews),
      series,
      sources,
      totalViews,
      totalLikes,
      totalWatch,
      avgDuration,
      engagement: totalViews > 0 ? (totalLikes / totalViews) * 100 : 0,
    };
  }, [state, days]);

  if (!state || !model) {
    return (
      <div className="adm-page">
        <p className="status-line">Loading analytics…</p>
      </div>
    );
  }

  const maxMetric = Math.max(1, ...model.published.map((item) => (metric === "views" ? item.rangeViews : item.likes)));
  const summary = [
    { label: "Views in range", value: formatNumber(model.totalViews) },
    { label: "Likes", value: formatNumber(model.totalLikes) },
    { label: "Watch time", value: `${formatNumber(Math.round(model.totalWatch))} h` },
    { label: "Engagement rate", value: `${model.engagement.toFixed(1)}%` },
    { label: "Avg. view duration", value: formatTime(Math.round(model.avgDuration)) },
  ];

  return (
    <div className="adm-page">
      <AdminPageHeader
        eyebrow="Insights"
        title="Analytics"
        description="Per-video performance across the published catalog. Numbers are derived from demo view counts."
        actions={
          <>
            <DemoTag />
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
          </>
        }
      />

      <div className="adm-summary-strip">
        {summary.map((item) => (
          <div key={item.label} className="adm-summary-cell">
            <span className="adm-stat-label">{item.label}</span>
            <strong>{item.value}</strong>
          </div>
        ))}
      </div>

      <div className="adm-grid-2">
        <section className="adm-card adm-span-2">
          <div className="adm-card-head">
            <div>
              <h2>Views trend</h2>
              <p className="is-dim">{RANGES.find((item) => item.key === range)?.label}</p>
            </div>
          </div>
          <AreaChart data={model.series} label={`Views trend for ${days} days`} height={240} />
        </section>

        <section className="adm-card">
          <div className="adm-card-head">
            <div>
              <h2>Traffic sources</h2>
              <p className="is-dim">Session origins</p>
            </div>
          </div>
          <DonutChart data={model.sources} />
        </section>

        <section className="adm-card">
          <div className="adm-card-head">
            <div>
              <h2>Top performers</h2>
              <p className="is-dim">Ranked by {metric}</p>
            </div>
            <div className="adm-segmented is-small" role="group" aria-label="Metric">
              <button
                type="button"
                className={`adm-seg${metric === "views" ? " is-active" : ""}`}
                onClick={() => setMetric("views")}
              >
                Views
              </button>
              <button
                type="button"
                className={`adm-seg${metric === "likes" ? " is-active" : ""}`}
                onClick={() => setMetric("likes")}
              >
                Likes
              </button>
            </div>
          </div>
          {model.published.length === 0 ? (
            <p className="is-dim adm-pad">No published videos to analyze.</p>
          ) : (
            <div className="adm-bars">
              {model.published.map((item) => (
                <BarRow
                  key={item.video.id}
                  label={item.video.title}
                  value={metric === "views" ? item.rangeViews : item.likes}
                  max={maxMetric}
                  caption={formatNumber(metric === "views" ? item.rangeViews : item.likes)}
                  tone={metric === "views" ? "brand" : "cyan"}
                />
              ))}
            </div>
          )}
        </section>
      </div>

      <section className="adm-card">
        <div className="adm-card-head">
          <div>
            <h2>Video breakdown</h2>
            <p className="is-dim">Views, likes, watch time and like rate per video</p>
          </div>
        </div>
        <div className="adm-table-wrap">
          <table className="adm-table" data-testid="analytics-table">
            <thead>
              <tr>
                <th>Video</th>
                <th>Status</th>
                <th className="adm-num">Views</th>
                <th className="adm-num">Likes</th>
                <th>Like rate</th>
                <th className="adm-num">Watch time</th>
              </tr>
            </thead>
            <tbody>
              {state.videos.map((video) => {
                const stat = videoStats(video, days);
                return (
                  <tr key={video.id}>
                    <td>
                      <Link to={`/admin/videos/${video.id}`} className="adm-inline-link">
                        {video.title}
                      </Link>
                    </td>
                    <td>
                      <Badge tone={video.status === "published" ? "green" : video.status === "draft" ? "amber" : "cyan"} dot>
                        {video.status}
                      </Badge>
                    </td>
                    <td className="adm-num">{formatNumber(stat.rangeViews)}</td>
                    <td className="adm-num">{formatNumber(stat.likes)}</td>
                    <td>
                      <div className="adm-rate-cell">
                        <span className="adm-bar-track is-thin">
                          <span
                            className="adm-bar-fill is-green"
                            style={{ width: `${Math.min(100, stat.likeRate * 12)}%` }}
                          />
                        </span>
                        <span>{stat.likeRate.toFixed(1)}%</span>
                      </div>
                    </td>
                    <td className="adm-num">{stat.watchTimeHours < 1 ? "<1" : formatNumber(Math.round(stat.watchTimeHours))} h</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}

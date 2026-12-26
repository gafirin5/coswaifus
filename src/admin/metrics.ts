import type { SeriesPoint } from "./charts";
import type { AdminState, AdminVideo } from "./types";

export type RangeKey = "7d" | "28d" | "90d";

export const RANGES: { key: RangeKey; label: string; days: number }[] = [
  { key: "7d", label: "Last 7 days", days: 7 },
  { key: "28d", label: "Last 28 days", days: 28 },
  { key: "90d", label: "Last 90 days", days: 90 },
];

/** Deterministic pseudo-random in [0, 1) from a seed string + index. */
function noise(seed: string, index: number): number {
  let hash = 2166136261;
  for (const char of `${seed}:${index}`) {
    hash ^= char.charCodeAt(0);
    hash = Math.imul(hash, 16777619);
  }
  return ((hash >>> 0) % 1000) / 1000;
}

export interface VideoStats {
  video: AdminVideo;
  rangeViews: number;
  likes: number;
  likeRate: number;
  watchTimeHours: number;
  avgViewDuration: number;
}

export function videoStats(video: AdminVideo, days: number): VideoStats {
  const seed = `${video.id}:${days}`;
  const published = video.status === "published";
  const rangeViews = published ? Math.round(video.views * (0.06 + (days / 365) * 1.2)) : 0;
  const likes = Math.round(video.likes * (published ? 0.25 : 0));
  const avgViewDuration = video.duration * (0.35 + noise(seed, 1) * 0.45);
  return {
    video,
    rangeViews,
    likes,
    likeRate: rangeViews > 0 ? (likes / rangeViews) * 100 : 0,
    watchTimeHours: (rangeViews * avgViewDuration) / 3600,
    avgViewDuration,
  };
}

export function viewsSeries(videos: AdminVideo[], days: number): SeriesPoint[] {
  const published = videos.filter((video) => video.status === "published");
  const totalViews = published.reduce((sum, video) => sum + video.views, 0);
  const points: SeriesPoint[] = [];
  const today = new Date();
  for (let offset = days - 1; offset >= 0; offset -= 1) {
    const date = new Date(today);
    date.setDate(today.getDate() - offset);
    const progress = (days - offset) / days;
    const growth = 0.55 + progress * 0.6;
    const wobble = 0.75 + noise(`views:${days}`, offset) * 0.5;
    const weekend = [0, 6].includes(date.getDay()) ? 1.18 : 1;
    const value = Math.round((totalViews / 90) * growth * wobble * weekend);
    const label =
      days <= 7
        ? date.toLocaleDateString("en-US", { weekday: "short", timeZone: "UTC" })
        : date.toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
    points.push({ label, value });
  }
  return points;
}

const SOURCES = ["Direct", "Search", "Suggested", "Embed", "External"];

export function trafficSources(videos: AdminVideo[], days: number): SeriesPoint[] {
  const totalViews = videos
    .filter((video) => video.status === "published")
    .reduce((sum, video) => sum + video.views, 0);
  const sessions = Math.round((totalViews * (days / 90)) / 3.2);
  const weights = [0.34, 0.27, 0.21, 0.11, 0.07];
  return SOURCES.map((label, index) => ({
    label,
    value: Math.round(sessions * weights[index] * (0.92 + noise(`src:${days}`, index) * 0.16)),
  }));
}

export interface DashboardStats {
  views: number;
  viewsDelta: number;
  watchHours: number;
  watchHoursDelta: number;
  videos: number;
  videosDelta: number;
  subscribers: number;
  subscribersDelta: number;
}

function trend(seed: string, days: number): number {
  return Math.round((noise(`trend:${seed}:${days}`, 1) * 22 - 7) * 10) / 10;
}

export function dashboardStats(state: AdminState, days: number): DashboardStats {
  const published = state.videos.filter((video) => video.status === "published");
  const views = published.reduce(
    (sum, video) => sum + Math.round(video.views * (days / 90)),
    0,
  );
  const watchHours = published.reduce(
    (sum, video) => sum + videoStats(video, days).watchTimeHours,
    0,
  );
  const subscribers = state.users.reduce((sum, user) => sum + user.subscribers, 0);
  return {
    views,
    viewsDelta: trend("views", days),
    watchHours: Math.round(watchHours),
    watchHoursDelta: trend("watch", days),
    videos: published.length,
    videosDelta: trend("videos", days),
    subscribers,
    subscribersDelta: trend("subs", days),
  };
}

export function sparkFor(seed: string, days: number, base: number): number[] {
  const count = 12;
  return Array.from({ length: count }, (_, index) => {
    const progress = index / (count - 1);
    return base * (0.4 + progress * 0.7) * (0.8 + noise(`${seed}:${days}`, index) * 0.4);
  });
}

export function relativeTime(iso: string): string {
  const then = new Date(iso).getTime();
  if (Number.isNaN(then)) return iso;
  const seconds = Math.round((Date.now() - then) / 1000);
  if (seconds < 60) return "just now";
  if (seconds < 3600) return `${Math.round(seconds / 60)}m ago`;
  if (seconds < 86400) return `${Math.round(seconds / 3600)}h ago`;
  if (seconds < 86400 * 30) return `${Math.round(seconds / 86400)}d ago`;
  return new Date(iso).toLocaleDateString("en-US", { month: "short", day: "numeric" });
}

export function formatNumber(value: number): string {
  return value.toLocaleString("en-US");
}

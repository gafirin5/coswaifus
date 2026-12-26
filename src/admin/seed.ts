import type { VideoMeta } from "../lib/api";
import type {
  AdminComment,
  AdminState,
  AdminUser,
  AdminVideo,
  SiteSettings,
} from "./types";

export const DEMO_CREDENTIALS = { email: "admin@demotube.demo", password: "demotube" };

export const DEFAULT_SETTINGS: SiteSettings = {
  siteName: "DemoTube",
  tagline: "Clean-room video UI prototype",
  accent: "#8b5cf6",
  downloadsEnabled: true,
  commentsEnabled: true,
  maintenance: false,
  defaultStatus: "draft",
  defaultAuthor: "DemoTube Studio",
  defaultTags: "demo, gradient",
};

const USERS: AdminUser[] = [
  {
    id: "u-demo",
    name: "DemoTube Studio",
    email: "studio@demotube.demo",
    handle: "@demotube",
    initials: "DT",
    color: "#7c3aed",
    role: "admin",
    status: "active",
    joined: "2026-09-02",
    subscribers: 128400,
    videos: 3,
  },
  {
    id: "u-mara",
    name: "Mara Lindqvist",
    email: "mara@demotube.demo",
    handle: "@mara",
    initials: "ML",
    color: "#0e7490",
    role: "editor",
    status: "active",
    joined: "2026-10-11",
    subscribers: 21450,
    videos: 0,
  },
  {
    id: "u-kai",
    name: "Kai Okafor",
    email: "kai@demotube.demo",
    handle: "@kaiokafor",
    initials: "KO",
    color: "#db2777",
    role: "editor",
    status: "active",
    joined: "2026-10-28",
    subscribers: 8730,
    videos: 0,
  },
  {
    id: "u-juno",
    name: "Juno Park",
    email: "juno@demotube.demo",
    handle: "@juno",
    initials: "JP",
    color: "#0891b2",
    role: "viewer",
    status: "pending",
    joined: "2026-11-30",
    subscribers: 340,
    videos: 0,
  },
  {
    id: "u-ines",
    name: "Ines Duarte",
    email: "ines@demotube.demo",
    handle: "@inesd",
    initials: "ID",
    color: "#b45309",
    role: "viewer",
    status: "suspended",
    joined: "2026-08-19",
    subscribers: 1210,
    videos: 0,
  },
  {
    id: "u-theo",
    name: "Theo Brandt",
    email: "theo@demotube.demo",
    handle: "@theob",
    initials: "TB",
    color: "#15803d",
    role: "viewer",
    status: "active",
    joined: "2026-12-04",
    subscribers: 95,
    videos: 0,
  },
];

const COMMENTS: AdminComment[] = [
  {
    id: "c-1",
    videoId: "neon-city",
    author: "Mara Lindqvist",
    initials: "ML",
    color: "#0e7490",
    body: "The adaptive quality switch is seamless. Great work on the buffer indicator.",
    createdAt: "2026-12-20T14:32:00Z",
    status: "approved",
    likes: 42,
  },
  {
    id: "c-2",
    videoId: "ocean-loop",
    author: "Kai Okafor",
    initials: "KO",
    color: "#db2777",
    body: "Perfect loop, no visible seam. Could watch this for hours.",
    createdAt: "2026-12-21T09:05:00Z",
    status: "approved",
    likes: 18,
  },
  {
    id: "c-3",
    videoId: "neon-city",
    author: "Juno Park",
    initials: "JP",
    color: "#0891b2",
    body: "Any chance of a 1080p rendition for this one?",
    createdAt: "2026-12-22T18:48:00Z",
    status: "pending",
    likes: 3,
  },
  {
    id: "c-4",
    videoId: "sunset-loop",
    author: "Ines Duarte",
    initials: "ID",
    color: "#b45309",
    body: "buy followers cheap click my profile link now!!!",
    createdAt: "2026-12-22T20:11:00Z",
    status: "hidden",
    likes: 0,
  },
  {
    id: "c-5",
    videoId: "sunset-loop",
    author: "Theo Brandt",
    initials: "TB",
    color: "#15803d",
    body: "The captions toggle saved my day. Keyboard shortcuts feel really snappy.",
    createdAt: "2026-12-23T07:20:00Z",
    status: "pending",
    likes: 7,
  },
  {
    id: "c-6",
    videoId: "ocean-loop",
    author: "Mara Lindqvist",
    initials: "ML",
    color: "#0e7490",
    body: "The teal palette is calming. Would love a matching poster set.",
    createdAt: "2026-12-23T10:02:00Z",
    status: "pending",
    likes: 5,
  },
];

function toAdminVideo(video: VideoMeta): AdminVideo {
  const created = new Date(`${video.releaseDate}T12:00:00Z`);
  return {
    ...video,
    status: "published",
    createdAt: created.toISOString(),
    updatedAt: new Date(created.getTime() + 86_400_000 * 2).toISOString(),
  };
}

/** Extra demo rows that only exist in the admin store (not in the public seed). */
function extraVideos(): AdminVideo[] {
  const now = new Date("2026-12-21T15:30:00Z").toISOString();
  return [
    {
      id: "studio-tour-draft",
      title: "Studio Tour — Behind the Scenes",
      description:
        "A draft walkthrough of the synthetic render pipeline. Kept unpublished until the voice-over is recorded.",
      tags: ["demo", "draft", "behind-the-scenes"],
      duration: 46,
      releaseDate: "2026-12-19",
      views: 0,
      likes: 0,
      author: { name: "DemoTube Studio", handle: "@demotube", initials: "DT", color: "#7c3aed" },
      poster: "/media/demo-3/poster.jpg",
      mp4: "/media/demo-3/demo-3.mp4",
      downloads: [{ label: "MP4 720p", href: "/media/demo-3/demo-3.mp4", size: "673 KB" }],
      status: "draft",
      createdAt: now,
      updatedAt: now,
    },
    {
      id: "ocean-teaser-processing",
      title: "Ocean Teaser — Encoding",
      description:
        "A short teaser currently being transcoded to HLS. Shows the processing state in the admin panel.",
      tags: ["demo", "processing", "teaser"],
      duration: 8,
      releaseDate: "2026-12-23",
      views: 0,
      likes: 0,
      author: { name: "Mara Lindqvist", handle: "@mara", initials: "ML", color: "#0e7490" },
      poster: "/media/demo-2/poster.jpg",
      mp4: "/media/demo-2/demo-2.mp4",
      downloads: [{ label: "MP4 720p", href: "/media/demo-2/demo-2.mp4", size: "252 KB" }],
      status: "processing",
      createdAt: now,
      updatedAt: now,
    },
  ];
}

/** Builds a fresh admin state from the public catalog seed. */
export function buildInitialState(catalog: VideoMeta[]): AdminState {
  const videos = [...catalog.map(toAdminVideo), ...extraVideos()];
  return {
    version: 1,
    seeded: true,
    videos,
    users: USERS.map((user) => ({
      ...user,
      videos: videos.filter((video) => video.author.name === user.name).length,
    })),
    comments: COMMENTS.filter((comment) => videos.some((video) => video.id === comment.videoId)),
    settings: { ...DEFAULT_SETTINGS },
    activity: [
      {
        id: "a-1",
        kind: "upload",
        text: "Sunset Loop was uploaded as a draft",
        at: "2026-12-22T16:10:00Z",
      },
      {
        id: "a-2",
        kind: "comment",
        text: "Juno Park left a comment awaiting moderation",
        at: "2026-12-22T18:48:00Z",
      },
      {
        id: "a-3",
        kind: "settings",
        text: "Maintenance mode was toggled off",
        at: "2026-12-23T08:00:00Z",
      },
      {
        id: "a-4",
        kind: "user",
        text: "Theo Brandt joined as a viewer",
        at: "2026-12-23T09:12:00Z",
      },
    ],
  };
}

import type { VideoMeta } from "../lib/api";

export type VideoStatus = "published" | "draft" | "processing";

export interface AdminVideo extends VideoMeta {
  status: VideoStatus;
  createdAt: string;
  updatedAt: string;
}

export type UserRole = "admin" | "editor" | "viewer";
export type UserStatus = "active" | "suspended" | "pending";

export interface AdminUser {
  id: string;
  name: string;
  email: string;
  handle: string;
  initials: string;
  color: string;
  role: UserRole;
  status: UserStatus;
  joined: string;
  subscribers: number;
  videos: number;
}

export type CommentStatus = "pending" | "approved" | "hidden";

export interface AdminComment {
  id: string;
  videoId: string;
  author: string;
  initials: string;
  color: string;
  body: string;
  createdAt: string;
  status: CommentStatus;
  likes: number;
}

export interface SiteSettings {
  siteName: string;
  tagline: string;
  accent: string;
  downloadsEnabled: boolean;
  commentsEnabled: boolean;
  maintenance: boolean;
  defaultStatus: VideoStatus;
  defaultAuthor: string;
  defaultTags: string;
}

export type ActivityKind = "upload" | "edit" | "delete" | "user" | "comment" | "settings";

export interface ActivityItem {
  id: string;
  kind: ActivityKind;
  text: string;
  at: string;
}

export interface AdminState {
  version: 1;
  seeded: boolean;
  videos: AdminVideo[];
  users: AdminUser[];
  comments: AdminComment[];
  settings: SiteSettings;
  activity: ActivityItem[];
}

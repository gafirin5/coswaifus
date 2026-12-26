import { useEffect, useState } from "react";
import type { VideoMeta } from "../lib/api";
import { buildInitialState, DEMO_CREDENTIALS } from "./seed";
import type {
  ActivityItem,
  ActivityKind,
  AdminComment,
  AdminState,
  AdminUser,
  AdminVideo,
  SiteSettings,
  VideoStatus,
} from "./types";

const STATE_KEY = "demotube.admin.state.v1";
const AUTH_KEY = "demotube.admin.session.v1";
const SESSION_TTL_MS = 12 * 60 * 60 * 1000;

interface StoredSession {
  email: string;
  name: string;
  at: number;
}

let cachedState: AdminState | null = null;
let loadPromise: Promise<AdminState> | null = null;
const stateListeners = new Set<() => void>();
const authListeners = new Set<() => void>();
let cachedSession: StoredSession | null | undefined;

function readJson<T>(key: string): T | null {
  try {
    const raw = window.localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : null;
  } catch {
    return null;
  }
}

function writeJson(key: string, value: unknown) {
  try {
    window.localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // Storage can be unavailable (private mode); the in-memory state still works.
  }
}

async function fetchCatalog(): Promise<VideoMeta[]> {
  const response = await fetch("/api/videos.json");
  if (!response.ok) throw new Error(`Catalog request failed with status ${response.status}`);
  const data = (await response.json()) as { videos: VideoMeta[] };
  return data.videos;
}

function isAdminState(value: unknown): value is AdminState {
  if (!value || typeof value !== "object") return false;
  const candidate = value as Partial<AdminState>;
  return (
    candidate.version === 1 &&
    Array.isArray(candidate.videos) &&
    Array.isArray(candidate.users) &&
    Array.isArray(candidate.comments) &&
    typeof candidate.settings === "object" &&
    Array.isArray(candidate.activity)
  );
}

function persist(next: AdminState) {
  writeJson(STATE_KEY, next);
}

function emitState() {
  for (const listener of stateListeners) listener();
}

export function getCachedState(): AdminState | null {
  return cachedState;
}

/** Loads the admin store: localStorage first, otherwise seeds from the public catalog. */
export function ensureState(): Promise<AdminState> {
  if (cachedState) return Promise.resolve(cachedState);
  const stored = readJson<unknown>(STATE_KEY);
  if (isAdminState(stored)) {
    cachedState = stored;
    return Promise.resolve(stored);
  }
  if (!loadPromise) {
    loadPromise = fetchCatalog()
      .then((videos) => {
        const seeded = buildInitialState(videos);
        cachedState = seeded;
        persist(seeded);
        return seeded;
      })
      .finally(() => {
        loadPromise = null;
      });
  }
  return loadPromise;
}

export function subscribeState(listener: () => void): () => void {
  stateListeners.add(listener);
  return () => stateListeners.delete(listener);
}

function commit(next: AdminState) {
  cachedState = next;
  persist(next);
  emitState();
}

/** Applies a mutation to the store, persists it and notifies subscribers. */
export function updateState(recipe: (draft: AdminState) => void) {
  if (!cachedState) return;
  const draft = structuredClone(cachedState);
  recipe(draft);
  commit(draft);
}

export function resetAdminState() {
  try {
    window.localStorage.removeItem(STATE_KEY);
  } catch {
    // ignore
  }
  cachedState = null;
  loadPromise = null;
  emitState();
  void ensureState();
}

export function useAdminState(): { state: AdminState | null; loading: boolean } {
  const [state, setState] = useState<AdminState | null>(getCachedState());

  useEffect(() => {
    let active = true;
    const unsubscribe = subscribeState(() => {
      if (active) setState(getCachedState());
    });
    ensureState()
      .then((next) => {
        if (active) setState(next);
      })
      .catch(() => {
        if (active) setState(getCachedState());
      });
    return () => {
      active = false;
      unsubscribe();
    };
  }, []);

  return { state, loading: state === null };
}

/* ------------------------------------------------------------------ auth */

export function readSession(): StoredSession | null {
  if (cachedSession !== undefined) return cachedSession;
  const stored = readJson<StoredSession>(AUTH_KEY);
  if (!stored || typeof stored.at !== "number" || Date.now() - stored.at > SESSION_TTL_MS) {
    cachedSession = null;
    try {
      window.localStorage.removeItem(AUTH_KEY);
    } catch {
      // ignore
    }
    return cachedSession;
  }
  cachedSession = stored;
  return cachedSession;
}

export function useSession(): StoredSession | null {
  const [session, setSession] = useState<StoredSession | null>(readSession);
  useEffect(() => {
    const listener = () => setSession(readSession());
    authListeners.add(listener);
    return () => {
      authListeners.delete(listener);
    };
  }, []);
  return session;
}

export interface SignInResult {
  ok: boolean;
  error?: string;
}

export function signIn(email: string, password: string): SignInResult {
  const normalized = email.trim().toLowerCase();
  if (normalized !== DEMO_CREDENTIALS.email) {
    return { ok: false, error: "Unknown demo account. Use the credentials shown on this page." };
  }
  if (password !== DEMO_CREDENTIALS.password) {
    return { ok: false, error: "Wrong password for the demo account." };
  }
  const session: StoredSession = {
    email: DEMO_CREDENTIALS.email,
    name: "Demo Admin",
    at: Date.now(),
  };
  cachedSession = session;
  writeJson(AUTH_KEY, session);
  for (const listener of authListeners) listener();
  return { ok: true };
}

export function signOut() {
  cachedSession = null;
  try {
    window.localStorage.removeItem(AUTH_KEY);
  } catch {
    // ignore
  }
  for (const listener of authListeners) listener();
}

/* --------------------------------------------------------------- helpers */

export function logActivity(draft: AdminState, kind: ActivityKind, text: string) {
  const entry: ActivityItem = {
    id: `a-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
    kind,
    text,
    at: new Date().toISOString(),
  };
  draft.activity = [entry, ...draft.activity].slice(0, 30);
}

export function slugify(input: string): string {
  const base = input
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40);
  return base || "video";
}

export function uniqueVideoId(draft: AdminState, title: string, ignoreId?: string): string {
  const base = slugify(title);
  let candidate = base;
  let counter = 2;
  while (draft.videos.some((video) => video.id === candidate && video.id !== ignoreId)) {
    candidate = `${base}-${counter}`;
    counter += 1;
  }
  return candidate;
}

export function uniqueUserId(): string {
  return `u-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`;
}

export interface VideoInput {
  title: string;
  description: string;
  tags: string;
  authorName: string;
  poster: string;
  hls: string;
  mp4: string;
  duration: number;
  status: VideoStatus;
  releaseDate: string;
}

const PALETTE = ["#7c3aed", "#0e7490", "#db2777", "#0891b2", "#b45309", "#15803d"];

function colorFor(name: string): string {
  let hash = 0;
  for (const char of name) hash = (hash * 31 + char.charCodeAt(0)) >>> 0;
  return PALETTE[hash % PALETTE.length];
}

function initialsFor(name: string): string {
  return (
    name
      .split(/\s+/)
      .filter(Boolean)
      .slice(0, 2)
      .map((part) => part[0]?.toUpperCase() ?? "")
      .join("") || "DT"
  );
}

export function authorFromName(name: string, handle?: string) {
  return {
    name,
    handle: handle ?? `@${slugify(name).replace(/-/g, "")}`,
    initials: initialsFor(name),
    color: colorFor(name),
  };
}

export function parseTags(input: string): string[] {
  return Array.from(
    new Set(
      input
        .split(/[,\n]/)
        .map((tag) => tag.trim().replace(/^#/, "").toLowerCase())
        .filter(Boolean),
    ),
  );
}

export function videoFromInput(input: VideoInput, existing?: AdminVideo): AdminVideo {
  const author = authorFromName(input.authorName);
  const now = new Date().toISOString();
  const hls = input.hls.trim();
  const mp4 = input.mp4.trim();
  const downloads = mp4
    ? [{ label: "MP4", href: mp4, size: "—" }]
    : hls
      ? [{ label: "HLS", href: hls, size: "stream" }]
      : [];
  return {
    id: existing?.id ?? "",
    title: input.title.trim(),
    description: input.description.trim(),
    tags: parseTags(input.tags),
    duration: Math.max(0, Math.round(input.duration)),
    releaseDate: input.releaseDate,
    views: existing?.views ?? 0,
    likes: existing?.likes ?? 0,
    author,
    poster: input.poster.trim(),
    hls: hls || undefined,
    mp4,
    captions: existing?.captions,
    downloads,
    status: input.status,
    createdAt: existing?.createdAt ?? now,
    updatedAt: now,
  };
}

export function updateVideo(id: string, input: VideoInput): AdminVideo | null {
  let saved: AdminVideo | null = null;
  updateState((draft) => {
    const index = draft.videos.findIndex((video) => video.id === id);
    if (index === -1) return;
    const next = videoFromInput(input, draft.videos[index]);
    saved = next;
    draft.videos[index] = next;
    logActivity(draft, "edit", `“${next.title}” was updated`);
  });
  return saved;
}

export function createVideo(input: VideoInput): AdminVideo | null {
  let created: AdminVideo | null = null;
  updateState((draft) => {
    const video = videoFromInput(input);
    video.id = uniqueVideoId(draft, input.title);
    video.createdAt = new Date().toISOString();
    draft.videos.unshift(video);
    created = video;
    logActivity(draft, "upload", `“${video.title}” was added as ${video.status}`);
  });
  return created;
}

export function deleteVideos(ids: string[]) {
  updateState((draft) => {
    const removed = draft.videos.filter((video) => ids.includes(video.id));
    draft.videos = draft.videos.filter((video) => !ids.includes(video.id));
    draft.comments = draft.comments.filter((comment) => !ids.includes(comment.videoId));
    for (const video of removed) {
      logActivity(draft, "delete", `“${video.title}” was deleted`);
    }
  });
}

export function setVideoStatus(ids: string[], status: VideoStatus) {
  updateState((draft) => {
    for (const video of draft.videos) {
      if (!ids.includes(video.id)) continue;
      video.status = status;
      video.updatedAt = new Date().toISOString();
      logActivity(
        draft,
        "edit",
        `“${video.title}” was ${status === "published" ? "published" : status === "draft" ? "unpublished" : "marked processing"}`,
      );
    }
  });
}

export function setUsersStatus(ids: string[], status: AdminUser["status"]) {
  updateState((draft) => {
    for (const user of draft.users) {
      if (!ids.includes(user.id)) continue;
      user.status = status;
      logActivity(draft, "user", `${user.name} is now ${status}`);
    }
  });
}

export function setUserRole(id: string, role: AdminUser["role"]) {
  updateState((draft) => {
    const user = draft.users.find((item) => item.id === id);
    if (!user) return;
    user.role = role;
    logActivity(draft, "user", `${user.name} was set to ${role}`);
  });
}

export interface NewUserInput {
  name: string;
  email: string;
  role: AdminUser["role"];
  status: AdminUser["status"];
}

export function addUser(input: NewUserInput): AdminUser | null {
  let added: AdminUser | null = null;
  updateState((draft) => {
    const user: AdminUser = {
      id: uniqueUserId(),
      name: input.name.trim(),
      email: input.email.trim(),
      handle: authorFromName(input.name).handle,
      initials: initialsFor(input.name),
      color: colorFor(input.name),
      role: input.role,
      status: input.status,
      joined: new Date().toISOString().slice(0, 10),
      subscribers: 0,
      videos: 0,
    };
    draft.users.push(user);
    added = user;
    logActivity(draft, "user", `${user.name} was added as ${user.role}`);
  });
  return added;
}

export function removeUser(id: string) {
  updateState((draft) => {
    const user = draft.users.find((item) => item.id === id);
    draft.users = draft.users.filter((item) => item.id !== id);
    if (user) logActivity(draft, "user", `${user.name} was removed`);
  });
}

export function setCommentStatus(id: string, status: AdminComment["status"]) {
  updateState((draft) => {
    const comment = draft.comments.find((item) => item.id === id);
    if (!comment) return;
    comment.status = status;
    logActivity(draft, "comment", `Comment by ${comment.author} was ${status}`);
  });
}

export function deleteComment(id: string) {
  updateState((draft) => {
    const comment = draft.comments.find((item) => item.id === id);
    draft.comments = draft.comments.filter((item) => item.id !== id);
    if (comment) logActivity(draft, "comment", `Comment by ${comment.author} was deleted`);
  });
}

export function saveSettings(settings: SiteSettings) {
  updateState((draft) => {
    draft.settings = { ...settings };
    logActivity(draft, "settings", "Site settings were saved");
  });
}

export function addComment(input: { videoId: string; author: string; body: string }) {
  updateState((draft) => {
    draft.comments.unshift({
      id: `c-${Date.now().toString(36)}`,
      videoId: input.videoId,
      author: input.author,
      initials: initialsFor(input.author),
      color: colorFor(input.author),
      body: input.body,
      createdAt: new Date().toISOString(),
      status: "pending",
      likes: 0,
    });
  });
}

/* --------------------------------------------------- public catalog bridge */

/** Public catalog: published admin videos, in store order. */
export function publicVideos(state: AdminState): VideoMeta[] {
  return state.videos
    .filter((video) => video.status === "published")
    .map((video) => ({
      id: video.id,
      title: video.title,
      description: video.description,
      tags: video.tags,
      duration: video.duration,
      releaseDate: video.releaseDate,
      views: video.views,
      likes: video.likes,
      author: video.author,
      poster: video.poster,
      hls: video.hls,
      mp4: video.mp4,
      captions: video.captions,
      downloads: video.downloads,
    }));
}

export function approvedComments(state: AdminState, videoId: string): AdminComment[] {
  return state.comments.filter(
    (comment) => comment.videoId === videoId && comment.status === "approved",
  );
}

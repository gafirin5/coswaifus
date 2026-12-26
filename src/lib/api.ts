import { ensureState, publicVideos, subscribeState } from "../admin/store";

export interface VideoAuthor {
  name: string;
  handle: string;
  initials: string;
  color: string;
}

export interface VideoDownload {
  label: string;
  href: string;
  size: string;
}

export interface VideoMeta {
  id: string;
  title: string;
  description: string;
  tags: string[];
  duration: number;
  releaseDate: string;
  views: number;
  likes: number;
  author: VideoAuthor;
  poster: string;
  hls?: string;
  mp4: string;
  captions?: string;
  downloads: VideoDownload[];
}

let catalogPromise: Promise<VideoMeta[]> | null = null;

/**
 * Mock API: the public catalog is derived from the admin store, which is seeded
 * from /api/videos.json and then edited locally in the browser.
 */
export function getVideos(): Promise<VideoMeta[]> {
  if (!catalogPromise) {
    catalogPromise = ensureState()
      .then((state) => publicVideos(state))
      .catch((error: unknown) => {
        catalogPromise = null;
        throw error;
      });
  }
  return catalogPromise;
}

export async function getVideo(id: string | undefined): Promise<VideoMeta | null> {
  if (!id) return null;
  const videos = await getVideos();
  return videos.find((video) => video.id === id) ?? null;
}

const catalogListeners = new Set<() => void>();

/** Notifies listeners whenever the underlying catalog changes. */
export function subscribeCatalog(listener: () => void): () => void {
  catalogListeners.add(listener);
  return () => catalogListeners.delete(listener);
}

subscribeState(() => {
  catalogPromise = null;
  for (const listener of catalogListeners) listener();
});

// Another tab edited the store: drop the cache and refresh.
if (typeof window !== "undefined") {
  window.addEventListener("storage", (event) => {
    if (event.key !== null && !event.key.startsWith("demotube.admin.state")) return;
    catalogPromise = null;
    for (const listener of catalogListeners) listener();
  });
}

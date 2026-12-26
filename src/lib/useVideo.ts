import { useEffect, useState } from "react";
import { getVideo, getVideos, subscribeCatalog, type VideoMeta } from "./api";

interface VideoState {
  video: VideoMeta | null;
  loading: boolean;
  error: string | null;
}

export function useVideo(id: string | undefined): VideoState {
  const [state, setState] = useState<VideoState>({ video: null, loading: true, error: null });

  useEffect(() => {
    let cancelled = false;
    const load = (initial: boolean) => {
      if (initial) setState({ video: null, loading: true, error: null });
      getVideo(id)
        .then((video) => {
          if (!cancelled) setState({ video, loading: false, error: null });
        })
        .catch((error: unknown) => {
          if (!cancelled) {
            setState({
              video: null,
              loading: false,
              error: error instanceof Error ? error.message : "Unknown catalog error",
            });
          }
        });
    };
    load(true);
    const unsubscribe = subscribeCatalog(() => load(false));
    return () => {
      cancelled = true;
      unsubscribe();
    };
  }, [id]);

  return state;
}

/** Full public catalog that re-renders when the admin store changes. */
export function useCatalog(): { videos: VideoMeta[]; loading: boolean; error: string | null } {
  const [state, setState] = useState<{
    videos: VideoMeta[];
    loading: boolean;
    error: string | null;
  }>({ videos: [], loading: true, error: null });

  useEffect(() => {
    let cancelled = false;
    const load = () => {
      getVideos()
        .then((items) => {
          if (!cancelled) setState({ videos: items, loading: false, error: null });
        })
        .catch((reason: unknown) => {
          if (!cancelled) {
            setState({
              videos: [],
              loading: false,
              error: reason instanceof Error ? reason.message : "Could not load the catalog",
            });
          }
        });
    };
    load();
    const unsubscribe = subscribeCatalog(load);
    return () => {
      cancelled = true;
      unsubscribe();
    };
  }, []);

  return state;
}

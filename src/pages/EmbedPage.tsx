import { useCallback, useEffect, useRef } from "react";
import { useParams } from "react-router-dom";
import VideoPlayer, { type PlayerHandle } from "../components/VideoPlayer";
import type { EmbedIn, EmbedOut } from "../lib/embedMessages";
import { useVideo } from "../lib/useVideo";

export default function EmbedPage() {
  const { id } = useParams();
  const { video, loading, error } = useVideo(id);
  const playerRef = useRef<PlayerHandle>(null);
  const lastTimeSent = useRef(0);

  const send = useCallback((message: EmbedOut) => {
    if (window.parent === window) return;
    window.parent.postMessage(message, "*");
  }, []);

  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      if (window.parent !== window && event.source !== window.parent) return;
      const data = event.data as EmbedIn | null;
      if (!data || typeof data !== "object" || data.type !== "player:command") return;
      const player = playerRef.current;
      if (!player) return;
      switch (data.action) {
        case "play":
          player.play();
          break;
        case "pause":
          player.pause();
          break;
        case "toggle":
          player.toggle();
          break;
        case "mute":
          player.setMuted(true);
          break;
        case "unmute":
          player.setMuted(false);
          break;
        case "seek":
          if (typeof data.value === "number") player.seek(data.value);
          break;
      }
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, []);

  return (
    <div className="embed-page">
      {video ? (
        <VideoPlayer
          ref={playerRef}
          video={video}
          embed
          onReady={(info) =>
            send({
              type: "player:ready",
              videoId: video.id,
              duration: info.duration,
              hls: info.hls,
              levels: info.levels,
            })
          }
          onPlaying={() => send({ type: "player:playing" })}
          onPaused={() => send({ type: "player:paused" })}
          onTime={(currentTime, duration) => {
            const now = performance.now();
            if (now - lastTimeSent.current < 500) return;
            lastTimeSent.current = now;
            send({ type: "player:time", currentTime, duration });
          }}
          onEnded={() => send({ type: "player:ended" })}
          onNeedsGesture={() => send({ type: "player:needs-gesture" })}
          onQuality={(quality) => send({ type: "player:quality", quality })}
          onError={(message) => send({ type: "player:error", message })}
        />
      ) : (
        <div className="embed-status">
          {loading ? "Loading player…" : error ? `Player error: ${error}` : `No video “${id}”.`}
        </div>
      )}
    </div>
  );
}

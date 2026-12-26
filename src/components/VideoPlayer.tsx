import type Hls from "hls.js";
import {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
} from "react";
import type { VideoMeta } from "../lib/api";
import { formatTime } from "../lib/format";
import {
  CaptionsIcon,
  ExitFullscreenIcon,
  FullscreenIcon,
  PauseIcon,
  PlayIcon,
  ReplayIcon,
  VolumeHighIcon,
  VolumeMutedIcon,
} from "./icons";

export interface PlayerHandle {
  play(): void;
  pause(): void;
  toggle(): void;
  setMuted(muted: boolean): void;
  seek(time: number): void;
}

export interface PlayerEvents {
  onReady?: (info: { duration: number; hls: boolean; levels: number[] }) => void;
  onPlaying?: () => void;
  onPaused?: () => void;
  onTime?: (currentTime: number, duration: number) => void;
  onEnded?: () => void;
  onNeedsGesture?: () => void;
  onQuality?: (quality: string) => void;
  onError?: (message: string) => void;
}

interface VideoPlayerProps extends PlayerEvents {
  video: VideoMeta;
  embed?: boolean;
}

interface QualityLevel {
  index: number;
  height: number;
  bitrate: number;
}

const SPEEDS = [0.5, 0.75, 1, 1.25, 1.5, 2];

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

const VideoPlayer = forwardRef<PlayerHandle, VideoPlayerProps>(function VideoPlayer(
  { video, embed = false, ...events },
  ref,
) {
  const eventsRef = useRef<PlayerEvents>(events);
  eventsRef.current = events;

  const videoRef = useRef<HTMLVideoElement>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const progressRef = useRef<HTMLDivElement>(null);
  const hlsRef = useRef<Hls | null>(null);
  const hideTimer = useRef<number | null>(null);
  const clickTimer = useRef<number | null>(null);

  const [started, setStarted] = useState(false);
  const [playing, setPlaying] = useState(false);
  const [waiting, setWaiting] = useState(true);
  const [ended, setEnded] = useState(false);
  const [duration, setDuration] = useState(0);
  const [current, setCurrent] = useState(0);
  const [buffered, setBuffered] = useState(0);
  const [volume, setVolume] = useState(1);
  const [muted, setMuted] = useState(false);
  const [rate, setRate] = useState(1);
  const [levels, setLevels] = useState<QualityLevel[]>([]);
  const [level, setLevel] = useState(-1);
  const [activeLevel, setActiveLevel] = useState(-1);
  const [isHls, setIsHls] = useState(false);
  const [fullscreen, setFullscreen] = useState(false);
  const [captionsOn, setCaptionsOn] = useState(false);
  const [controlsVisible, setControlsVisible] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [hoverX, setHoverX] = useState(0);
  const [hoverTime, setHoverTime] = useState<number | null>(null);
  const [dragging, setDragging] = useState(false);

  const readBuffered = useCallback((element: HTMLVideoElement) => {
    const ranges = element.buffered;
    if (!ranges.length) {
      setBuffered(0);
      return;
    }
    let end = 0;
    for (let i = 0; i < ranges.length; i += 1) {
      if (ranges.start(i) <= element.currentTime + 0.5) {
        end = Math.max(end, ranges.end(i));
      }
    }
    if (!end) end = ranges.end(ranges.length - 1);
    setBuffered(end);
  }, []);

  const play = useCallback(() => {
    const element = videoRef.current;
    if (!element) return;
    const attempt = element.play();
    if (attempt) {
      attempt.catch(() => {
        eventsRef.current.onNeedsGesture?.();
      });
    }
  }, []);

  const pause = useCallback(() => {
    videoRef.current?.pause();
  }, []);

  const toggle = useCallback(() => {
    const element = videoRef.current;
    if (!element) return;
    if (element.ended) {
      element.currentTime = 0;
      play();
      return;
    }
    if (element.paused) play();
    else element.pause();
  }, [play]);

  const seek = useCallback((time: number) => {
    const element = videoRef.current;
    if (!element) return;
    const max = Number.isFinite(element.duration) ? element.duration : duration;
    element.currentTime = clamp(time, 0, max || 0);
    setCurrent(element.currentTime);
  }, [duration]);

  const applyMuted = useCallback((nextMuted: boolean) => {
    const element = videoRef.current;
    if (!element) return;
    element.muted = nextMuted;
    if (!nextMuted && element.volume === 0) element.volume = 0.6;
  }, []);

  const applyVolume = useCallback((value: number) => {
    const element = videoRef.current;
    if (!element) return;
    const next = clamp(value, 0, 1);
    element.volume = next;
    element.muted = next === 0;
  }, []);

  const toggleMute = useCallback(() => {
    const element = videoRef.current;
    if (!element) return;
    applyMuted(!element.muted);
  }, [applyMuted]);

  const toggleFullscreen = useCallback(() => {
    const container = containerRef.current;
    if (!container) return;
    if (document.fullscreenElement) {
      void document.exitFullscreen().catch(() => {});
    } else {
      void container.requestFullscreen().catch(() => {});
    }
  }, []);

  const toggleCaptions = useCallback(() => {
    const element = videoRef.current;
    if (!element || !element.textTracks.length) return;
    const track = element.textTracks[0];
    const next = track.mode !== "showing";
    track.mode = next ? "showing" : "hidden";
    setCaptionsOn(next);
  }, []);

  const changeLevel = useCallback(
    (value: string) => {
      const index = value === "auto" ? -1 : Number(value);
      setLevel(index);
      if (hlsRef.current) hlsRef.current.currentLevel = index;
      const info = levels.find((item) => item.index === index);
      eventsRef.current.onQuality?.(index === -1 ? "Auto" : `${info?.height ?? "?"}p`);
    },
    [levels],
  );

  const changeRate = useCallback((value: number) => {
    const element = videoRef.current;
    if (!element) return;
    element.playbackRate = value;
    setRate(value);
  }, []);

  useImperativeHandle(ref, () => ({ play, pause, toggle, setMuted: applyMuted, seek }), [
    play,
    pause,
    toggle,
    applyMuted,
    seek,
  ]);

  // Source setup: HLS through hls.js when available, MP4 otherwise.
  useEffect(() => {
    const element = videoRef.current;
    if (!element) return;

    setError(null);
    setStarted(false);
    setPlaying(false);
    setWaiting(true);
    setEnded(false);
    setDuration(video.duration);
    setCurrent(0);
    setBuffered(0);
    setLevels([]);
    setLevel(-1);
    setActiveLevel(-1);
    setCaptionsOn(false);

    let disposed = false;
    let hls: Hls | null = null;

    const useMp4 = () => {
      if (disposed) return;
      setIsHls(false);
      element.src = video.mp4;
      element.load();
      eventsRef.current.onReady?.({ duration: video.duration, hls: false, levels: [] });
    };

    if (video.hls) {
      // hls.js is only fetched when a video actually has an HLS source.
      import("hls.js")
        .then(({ default: HlsCtor }) => {
          if (disposed) return;
          if (!HlsCtor.isSupported()) {
            useMp4();
            return;
          }
          setIsHls(true);
          hls = new HlsCtor({ enableWorker: true, backBufferLength: 90 });
          hlsRef.current = hls;
          hls.on(HlsCtor.Events.MEDIA_ATTACHED, () => {
            if (video.hls) hls?.loadSource(video.hls);
          });
          hls.on(HlsCtor.Events.MANIFEST_PARSED, (_event, data) => {
            const parsed = data.levels.map((item, index) => ({
              index,
              height: item.height,
              bitrate: item.bitrate,
            }));
            setLevels(parsed);
            eventsRef.current.onReady?.({
              duration: element.duration || video.duration,
              hls: true,
              levels: parsed.map((item) => item.height),
            });
          });
          hls.on(HlsCtor.Events.LEVEL_SWITCHED, (_event, data) => {
            setActiveLevel(data.level);
          });
          hls.on(HlsCtor.Events.ERROR, (_event, data) => {
            if (!data.fatal) return;
            if (data.type === HlsCtor.ErrorTypes.MEDIA_ERROR) {
              hls?.recoverMediaError();
              return;
            }
            hls?.destroy();
            hlsRef.current = null;
            useMp4();
          });
          hls.attachMedia(element);
        })
        .catch(() => useMp4());
    } else {
      useMp4();
    }

    return () => {
      disposed = true;
      hls?.destroy();
      hlsRef.current = null;
    };
    // The catalog entry is immutable per id; re-run only when the source changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [video.id, video.hls, video.mp4, video.duration]);

  // Media element events.
  useEffect(() => {
    const element = videoRef.current;
    if (!element) return;

    const onLoadedMetadata = () => {
      setDuration(Number.isFinite(element.duration) ? element.duration : 0);
      setWaiting(false);
    };
    const onDurationChange = () => {
      if (Number.isFinite(element.duration)) setDuration(element.duration);
    };
    const onTimeUpdate = () => {
      setCurrent(element.currentTime);
      readBuffered(element);
      eventsRef.current.onTime?.(element.currentTime, element.duration || 0);
    };
    const onProgress = () => readBuffered(element);
    const onPlay = () => {
      setPlaying(true);
      setStarted(true);
      setEnded(false);
      eventsRef.current.onPlaying?.();
    };
    const onPause = () => {
      setPlaying(false);
      eventsRef.current.onPaused?.();
    };
    const onWaiting = () => setWaiting(true);
    const onCanPlay = () => setWaiting(false);
    const onVolumeChange = () => {
      setVolume(element.volume);
      setMuted(element.muted);
    };
    const onRateChange = () => setRate(element.playbackRate);
    const onEnded = () => {
      setPlaying(false);
      setEnded(true);
      setWaiting(false);
      eventsRef.current.onEnded?.();
    };
    const onError = () => {
      setWaiting(false);
      const message = "This video source could not be loaded.";
      setError(message);
      eventsRef.current.onError?.(message);
    };

    element.addEventListener("loadedmetadata", onLoadedMetadata);
    element.addEventListener("durationchange", onDurationChange);
    element.addEventListener("timeupdate", onTimeUpdate);
    element.addEventListener("progress", onProgress);
    element.addEventListener("play", onPlay);
    element.addEventListener("pause", onPause);
    element.addEventListener("waiting", onWaiting);
    element.addEventListener("canplay", onCanPlay);
    element.addEventListener("playing", onCanPlay);
    element.addEventListener("volumechange", onVolumeChange);
    element.addEventListener("ratechange", onRateChange);
    element.addEventListener("ended", onEnded);
    element.addEventListener("error", onError);

    return () => {
      element.removeEventListener("loadedmetadata", onLoadedMetadata);
      element.removeEventListener("durationchange", onDurationChange);
      element.removeEventListener("timeupdate", onTimeUpdate);
      element.removeEventListener("progress", onProgress);
      element.removeEventListener("play", onPlay);
      element.removeEventListener("pause", onPause);
      element.removeEventListener("waiting", onWaiting);
      element.removeEventListener("canplay", onCanPlay);
      element.removeEventListener("playing", onCanPlay);
      element.removeEventListener("volumechange", onVolumeChange);
      element.removeEventListener("ratechange", onRateChange);
      element.removeEventListener("ended", onEnded);
      element.removeEventListener("error", onError);
    };
  }, [readBuffered]);

  // Fullscreen tracking.
  useEffect(() => {
    const onChange = () => setFullscreen(Boolean(document.fullscreenElement));
    document.addEventListener("fullscreenchange", onChange);
    return () => document.removeEventListener("fullscreenchange", onChange);
  }, []);

  const scheduleHide = useCallback(() => {
    if (hideTimer.current) window.clearTimeout(hideTimer.current);
    hideTimer.current = window.setTimeout(() => {
      if (videoRef.current && !videoRef.current.paused) setControlsVisible(false);
    }, 3000);
  }, []);

  const revealControls = useCallback(() => {
    setControlsVisible(true);
    scheduleHide();
  }, [scheduleHide]);

  // Auto-hide the controls while playing.
  useEffect(() => {
    if (!playing) {
      if (hideTimer.current) window.clearTimeout(hideTimer.current);
      setControlsVisible(true);
      return;
    }
    scheduleHide();
    return () => {
      if (hideTimer.current) window.clearTimeout(hideTimer.current);
    };
  }, [playing, scheduleHide]);

  // Keyboard shortcuts (window-level; ignored while typing in a form field).
  const actionsRef = useRef({ toggle, seek, setVolume: applyVolume, toggleMute, toggleFullscreen, toggleCaptions });
  actionsRef.current = { toggle, seek, setVolume: applyVolume, toggleMute, toggleFullscreen, toggleCaptions };
  const captionsAvailable = Boolean(video.captions);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === "INPUT" ||
          target.tagName === "SELECT" ||
          target.tagName === "TEXTAREA" ||
          target.isContentEditable)
      ) {
        return;
      }
      const element = videoRef.current;
      if (!element) return;
      const actions = actionsRef.current;
      switch (event.key.toLowerCase()) {
        case " ":
        case "k":
          event.preventDefault();
          actions.toggle();
          break;
        case "arrowright":
          event.preventDefault();
          actions.seek(element.currentTime + 5);
          break;
        case "arrowleft":
          event.preventDefault();
          actions.seek(element.currentTime - 5);
          break;
        case "arrowup":
          event.preventDefault();
          actions.setVolume(element.volume + 0.1);
          break;
        case "arrowdown":
          event.preventDefault();
          actions.setVolume(element.volume - 0.1);
          break;
        case "m":
          actions.toggleMute();
          break;
        case "f":
          actions.toggleFullscreen();
          break;
        case "c":
          if (captionsAvailable) actions.toggleCaptions();
          break;
        default:
          if (/^[0-9]$/.test(event.key) && Number.isFinite(element.duration)) {
            actions.seek((Number(event.key) / 10) * element.duration);
          }
      }
      revealControls();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [captionsAvailable, revealControls]);

  const handleVideoClick = (event: ReactMouseEvent<HTMLVideoElement>) => {
    if (event.detail === 1) {
      clickTimer.current = window.setTimeout(() => {
        clickTimer.current = null;
        toggle();
      }, 220);
    } else if (event.detail === 2) {
      if (clickTimer.current) {
        window.clearTimeout(clickTimer.current);
        clickTimer.current = null;
      }
      toggleFullscreen();
    }
  };

  const ratioFromClientX = (clientX: number): number => {
    const rect = progressRef.current?.getBoundingClientRect();
    if (!rect || rect.width === 0) return 0;
    return clamp((clientX - rect.left) / rect.width, 0, 1);
  };

  const handleProgressPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (!duration) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    setDragging(true);
    seek(ratioFromClientX(event.clientX) * duration);
  };

  const handleProgressPointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (!duration) return;
    const ratio = ratioFromClientX(event.clientX);
    setHoverX(ratio * 100);
    setHoverTime(ratio * duration);
    if (dragging) seek(ratio * duration);
  };

  const handleProgressPointerUp = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
    setDragging(false);
  };

  const playedPercent = duration > 0 ? clamp((current / duration) * 100, 0, 100) : 0;
  const bufferedPercent = duration > 0 ? clamp((buffered / duration) * 100, 0, 100) : 0;
  const activeLevelInfo = levels.find((item) => item.index === activeLevel);
  const qualityBadge = isHls && activeLevelInfo ? `${activeLevelInfo.height}p` : "";
  const timeLabel = `${formatTime(current)} / ${formatTime(duration)}`;

  return (
    <div
      ref={containerRef}
      className={`vp${embed ? " vp-embed" : ""}${fullscreen ? " is-fullscreen" : ""}${
        controlsVisible ? " controls-visible" : " controls-hidden"
      }`}
      onPointerMove={revealControls}
      onPointerLeave={() => {
        if (playing) setControlsVisible(false);
      }}
    >
      <video
        ref={videoRef}
        className="vp-video"
        poster={video.poster}
        playsInline
        preload="metadata"
        onClick={handleVideoClick}
        aria-label={video.title}
      >
        {video.captions ? (
          <track kind="captions" src={video.captions} srcLang="en" label="English" />
        ) : null}
      </video>

      {waiting && !error ? (
        <div className="vp-loading" aria-live="polite">
          <span className="vp-spinner" />
          <span className="vp-loading-label">Loading video…</span>
        </div>
      ) : null}

      {error ? (
        <div className="vp-error" role="alert">
          <strong>Playback problem</strong>
          <span>{error}</span>
        </div>
      ) : null}

      {!playing && !error ? (
        <button className="vp-bigplay" type="button" onClick={toggle} aria-label={ended ? "Replay video" : "Play video"}>
          {ended ? <ReplayIcon className="vp-bigplay-icon" /> : <PlayIcon className="vp-bigplay-icon" />}
        </button>
      ) : null}

      {embed ? <span className="vp-embed-badge">DemoTube · embed</span> : null}

      <div className="vp-controls">
        <div
          ref={progressRef}
          className={`vp-progress${dragging ? " is-dragging" : ""}`}
          role="slider"
          tabIndex={0}
          aria-label="Seek"
          aria-valuemin={0}
          aria-valuemax={Math.round(duration)}
          aria-valuenow={Math.round(current)}
          aria-valuetext={timeLabel}
          onPointerDown={handleProgressPointerDown}
          onPointerMove={handleProgressPointerMove}
          onPointerUp={handleProgressPointerUp}
          onPointerCancel={handleProgressPointerUp}
          onPointerLeave={() => {
            if (!dragging) setHoverTime(null);
          }}
        >
          <div className="vp-progress-track">
            <div className="vp-progress-buffer" style={{ width: `${bufferedPercent}%` }} />
            <div className="vp-progress-played" style={{ width: `${playedPercent}%` }} />
          </div>
          <div className="vp-progress-thumb" style={{ left: `${playedPercent}%` }} />
          {hoverTime !== null ? (
            <div
              className="vp-progress-tooltip"
              style={{ left: `clamp(26px, ${hoverX}%, calc(100% - 26px))` }}
            >
              {formatTime(hoverTime)}
            </div>
          ) : null}
        </div>

        <div className="vp-controls-row">
          <button
            className="vp-btn"
            type="button"
            onClick={toggle}
            aria-label={ended ? "Replay" : playing ? "Pause" : "Play"}
          >
            {ended ? <ReplayIcon /> : playing ? <PauseIcon /> : <PlayIcon />}
          </button>

          <div className="vp-volume">
            <button
              className="vp-btn"
              type="button"
              onClick={toggleMute}
              aria-label={muted ? "Unmute" : "Mute"}
            >
              {muted || volume === 0 ? <VolumeMutedIcon /> : <VolumeHighIcon />}
            </button>
            <input
              className="vp-volume-slider"
              type="range"
              min={0}
              max={1}
              step={0.01}
              value={muted ? 0 : volume}
              onChange={(event) => applyVolume(Number(event.target.value))}
              aria-label="Volume"
            />
          </div>

          <span className="vp-time">
            {formatTime(current)}
            <span className="vp-time-sep"> / </span>
            {formatTime(duration)}
          </span>

          {qualityBadge ? <span className="vp-quality-badge">{qualityBadge}</span> : null}

          <div className="vp-spacer" />

          {video.captions ? (
            <button
              className={`vp-btn${captionsOn ? " is-active" : ""}`}
              type="button"
              onClick={toggleCaptions}
              aria-label={captionsOn ? "Hide captions" : "Show captions"}
              aria-pressed={captionsOn}
            >
              <CaptionsIcon />
            </button>
          ) : null}

          {levels.length > 0 ? (
            <select
              className="vp-select"
              value={level === -1 ? "auto" : String(level)}
              onChange={(event) => changeLevel(event.target.value)}
              aria-label="Quality"
            >
              <option value="auto">Auto</option>
              {levels.map((item) => (
                <option key={item.index} value={item.index}>
                  {item.height}p
                </option>
              ))}
            </select>
          ) : null}

          <select
            className="vp-select"
            value={String(rate)}
            onChange={(event) => changeRate(Number(event.target.value))}
            aria-label="Playback speed"
          >
            {SPEEDS.map((speed) => (
              <option key={speed} value={speed}>
                {speed === 1 ? "1×" : `${speed}×`}
              </option>
            ))}
          </select>

          <button
            className="vp-btn"
            type="button"
            onClick={toggleFullscreen}
            aria-label={fullscreen ? "Exit fullscreen" : "Enter fullscreen"}
          >
            {fullscreen ? <ExitFullscreenIcon /> : <FullscreenIcon />}
          </button>
        </div>
      </div>

      {started && !playing && !ended && !error ? <span className="vp-paused-hint">Paused</span> : null}
    </div>
  );
});

export default VideoPlayer;

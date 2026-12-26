export type EmbedOut =
  | { type: "player:ready"; videoId: string; duration: number; hls: boolean; levels: number[] }
  | { type: "player:playing" }
  | { type: "player:paused" }
  | { type: "player:time"; currentTime: number; duration: number }
  | { type: "player:ended" }
  | { type: "player:needs-gesture" }
  | { type: "player:quality"; quality: string }
  | { type: "player:error"; message: string };

export type EmbedCommand =
  | "play"
  | "pause"
  | "toggle"
  | "mute"
  | "unmute"
  | "seek";

export interface EmbedIn {
  type: "player:command";
  action: EmbedCommand;
  value?: number;
}

export function isEmbedOut(data: unknown): data is EmbedOut {
  return (
    typeof data === "object" &&
    data !== null &&
    "type" in data &&
    typeof (data as { type: unknown }).type === "string" &&
    (data as { type: string }).type.startsWith("player:")
  );
}

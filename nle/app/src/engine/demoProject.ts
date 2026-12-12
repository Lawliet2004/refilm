import type {
  Clip,
  ColorGrade,
  MediaAsset,
  Project,
  ProjectSettings,
  TextStyle,
  Track,
  TrackKind,
  Transform,
} from "../types";
export const DEFAULT_TRANSFORM: Transform = {
  x: 0,
  y: 0,
  scale_x: 1,
  scale_y: 1,
  rotation_deg: 0,
  opacity: 1,
  anchor_x: 0,
  anchor_y: 0,
};

export const DEFAULT_COLOR: ColorGrade = {
  exposure: 0,
  contrast: 1,
  saturation: 1,
  temperature: 0,
  tint: 0,
  highlights: 0,
  shadows: 0,
  whites: 0,
  blacks: 0,
  vibrance: 0,
  vignette: 0,
  sharpen: 0,
  lut_path: null,
  lut_strength: 1,
};

export function createDefaultClip(
  partial: Partial<Clip> & { id: string; asset_id: string; name: string },
): Clip {
  return {
    timeline_start_us: 0,
    source_in_us: 0,
    duration_us: 5_000_000,
    speed: 1,
    enabled: true,
    blend_mode: "normal",
    linked_clip_id: null,
    label_color: null,
    category: "video",
    transform: { ...DEFAULT_TRANSFORM },
    color: { ...DEFAULT_COLOR },
    audio: { gain: 1, pan: 0, muted: false, fade_in_us: 0, fade_out_us: 0 },
    effects: [],
    keyframes: {},
    text: null,
    transition_in_us: 0,
    transition_out_us: 0,
    ...partial,
  };
}

export const SECOND = 1_000_000;
export const clamp = (n: number, low: number, high: number) => Math.max(low, Math.min(high, n));
export const endOf = (c: Clip) => c.timeline_start_us + c.duration_us;
export const trackEnd = (t: Track) => t.clips.reduce((end, c) => Math.max(end, endOf(c)), 0);
export const duration = (p?: Project | null) =>
  p?.tracks.reduce((end, t) => Math.max(end, trackEnd(t)), 0) ?? 0;
export const formatSeconds = (us: number) => {
  const t = Math.round(Math.max(0, us) / SECOND);
  return [Math.floor(t / 3600), Math.floor(t / 60) % 60, t % 60]
    .slice(t >= 3600 ? 0 : 1)
    .map((n) => String(n).padStart(2, "0"))
    .join(":");
};
export const id = (prefix: string) =>
  prefix + "-" + (globalThis.crypto?.randomUUID?.() ?? Math.random().toString(36).slice(2));
export const clipAt = (track: Track, us: number) =>
  track.clips.find((c) => c.timeline_start_us <= us && endOf(c) > us);
export const titleStyle = (caption = false): TextStyle => ({
  font_size: caption ? 44 : 84,
  color: "#ffffff",
  bg_color: "#101014",
  bg_opacity: caption ? 0.68 : 0,
  stroke_width: caption ? 1.5 : 0,
  align: "center",
  position_y: caption ? 0.84 : 0.5,
});
function track(kind: TrackKind, name: string): Track {
  return {
    id: name.toLowerCase(),
    name,
    kind,
    locked: false,
    muted: false,
    solo: false,
    visible: true,
    sync_lock: true,
    targeted: true,
    gain: 1,
    pan: 0,
    clips: [],
  };
}
export function emptyProject(name = "Untitled project", settings?: ProjectSettings): Project {
  return {
    id: id("project"),
    name,
    schema_version: 3,
    settings: settings ?? { width: 1920, height: 1080, fps: 24, sample_rate: 48000 },
    assets: [],
    tracks: [track("video", "V1"), track("subtitle", "T1"), track("audio", "A1"), track("audio", "A2")],
    playhead_us: 0,
    selected_clip_ids: [],
    revision: 0,
    markers: [],
    transcripts: [],
    use_proxies: false,
  };
}

// Short, graded excerpts and a locally composed score are bundled for offline use.
const samples = [
  ["Ridgeline", 6],
  ["Switchbacks", 6],
  ["Summit", 6],
  ["Glacier", 4],
  ["Falls", 3.5],
  ["Afterglow", 7],
  ["Clouds", 8],
  ["Valley", 7],
  ["Altitude", 28],
  ["Wind", 9],
  ["Cascade", 5],
] as const;

export function sampleName(asset: MediaAsset): string | undefined {
  return samples.find(([name]) => asset.id === "reel-" + name)?.[0];
}
export function createDemoProject(): Project {
  const p = emptyProject("Alpine Escape");
  p.id = "alpine-escape";
  p.assets = samples.map(([name, seconds], i) => {
    const video = i < 8,
      filename = name + (video ? ".mp4" : ".mp3");
    return {
      id: "reel-" + name,
      name: filename,
      path: "/reel/" + filename,
      kind: video ? "video" : "audio",
      width: video ? 1280 : 0,
      height: video ? 720 : 0,
      fps: video ? 24 : 0,
      has_audio: !video,
      sample_rate: video ? 0 : 44100,
      duration_us: seconds * SECOND,
      codec: video ? "h264" : "mp3",
      audio_channels: video ? 0 : 2,
    };
  });
  const [video, titles, music, ambience] = p.tracks;
  function put(t: Track, index: number, at: number, len: number, gain = 1) {
    const a = p.assets[index];
    const c = createDefaultClip({
      id: "cut-" + t.id + "-" + index + "-" + at,
      asset_id: a.id,
      name: a.name,
      category: t.kind === "audio" ? "audio" : "video",
      timeline_start_us: at * SECOND,
      duration_us: len * SECOND,
    });
    c.audio.gain = gain;
    t.clips.push(c);
    return c;
  }
  let start = 0;
  [4.5, 4, 5.5, 4, 3.5, 6.5].forEach((len, i) => {
    put(video, i, start, len);
    start += len;
  });
  function title(text: string, at: number, len: number) {
    const fade = { kind: "cross_dissolve" as const, duration_us: 400000 };
    titles.clips.push(
      createDefaultClip({
        id: "type-" + at,
        asset_id: "title",
        category: "title",
        name: text,
        text,
        timeline_start_us: at * SECOND,
        duration_us: len * SECOND,
        text_style: titleStyle(),
        transition_in: fade,
        transition_out: fade,
      }),
    );
  }
  title("Alpine Escape", 0.5, 3.5);
  title("Above the clouds", 14.25, 3.5);
  title("Dolomites, Italy", 23, 4);
  put(music, 8, 0, 28, 0.83);
  put(ambience, 9, 0, 6.25, 0.48);
  put(ambience, 9, 9, 8.5, 0.5);
  put(ambience, 10, 17.5, 5, 0.38);
  put(ambience, 9, 22.5, 5.5, 0.4);
  for (const c of ambience.clips) {
    c.audio.fade_in_us = 500000;
    c.audio.fade_out_us = 750000;
  }
  p.selected_clip_ids = [video.clips[2].id];
  p.playhead_us = 10_916_667;
  return p;
}

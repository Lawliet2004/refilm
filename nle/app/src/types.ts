export type TrackKind = "video" | "audio" | "subtitle";
export type MediaKind = "video" | "audio" | "image";
export type BlendMode = "normal" | "multiply" | "screen" | "overlay" | "add";
export type Easing = "linear" | "ease_in" | "ease_out" | "ease_in_out" | "hold";

export type ToolId =
  | "select"
  | "razor"
  | "ripple"
  | "roll"
  | "slip"
  | "slide"
  | "hand"
  | "zoom"
  | "text";

export type WorkspaceId = "edit" | "cut" | "color" | "audio" | "captions" | "agent";
export type ThemeMode = "dark" | "light";
export type TrackHeightPreset = "compact" | "normal" | "tall";
export type EditInsertMode = "overwrite" | "ripple" | "insert";

export interface ProjectSettings {
  width: number;
  height: number;
  fps: number;
  sample_rate: number;
}

export interface MediaAsset {
  id: string;
  name: string;
  path: string;
  proxy_path?: string | null;
  kind: MediaKind;
  duration_us: number;
  width: number;
  height: number;
  fps: number;
  has_audio: boolean;
  sample_rate: number;
  /** Optional UI metadata for AI-tagged items & offline/relink states */
  ai_tags?: ("transcribed" | "scene_split" | "faces")[];
  tags?: string[];
  missing?: boolean;
  proxy_status?: "none" | "generating" | "ready";
  swatch_color?: string;
}

export interface Transform {
  x: number;
  y: number;
  scale_x: number;
  scale_y: number;
  rotation_deg: number;
  opacity: number;
  anchor_x: number;
  anchor_y: number;
}

export interface ColorGrade {
  exposure: number;
  contrast: number;
  saturation: number;
  temperature: number;
  tint: number;
  highlights: number;
  shadows: number;
  whites: number;
  blacks: number;
  vibrance: number;
  vignette: number;
  sharpen: number;
  lut_path?: string | null;
  lut_strength: number;
}

export interface AudioProps {
  gain: number;
  pan: number;
  muted: boolean;
  fade_in_us: number;
  fade_out_us: number;
}

export interface Keyframe {
  time_us: number;
  value: number;
  easing: Easing;
}

export interface Effect {
  id: string;
  kind: string;
  enabled: boolean;
  params: Record<string, unknown>;
}

export interface Clip {
  id: string;
  asset_id: string;
  name: string;
  timeline_start_us: number;
  source_in_us: number;
  duration_us: number;
  speed: number;
  enabled: boolean;
  blend_mode: BlendMode;
  linked_clip_id?: string | null;
  label_color?: string | null;
  category?: "video" | "audio" | "title" | "effect" | "adjustment";
  transform: Transform;
  color: ColorGrade;
  audio: AudioProps;
  effects: Effect[];
  keyframes: Record<string, Keyframe[]>;
  text?: string | null;
  transition_in_us?: number;
  transition_out_us?: number;
}

export interface Track {
  id: string;
  name: string;
  kind: TrackKind;
  muted: boolean;
  solo: boolean;
  locked: boolean;
  visible: boolean;
  targeted: boolean;
  sync_lock: boolean;
  gain: number;
  pan: number;
  clips: Clip[];
  height_preset?: TrackHeightPreset;
  collapsed?: boolean;
}

export interface Marker {
  id: string;
  time_us: number;
  label: string;
  color: string;
}

export interface Project {
  schema_version: number;
  id: string;
  name: string;
  settings: ProjectSettings;
  assets: MediaAsset[];
  tracks: Track[];
  markers: Marker[];
  playhead_us: number;
  in_point_us?: number | null;
  out_point_us?: number | null;
  use_proxies: boolean;
  selected_clip_ids: string[];
  revision: number;
}

export interface ActivityEntry {
  revision: number;
  origin: "gui" | "cli" | "ai_agent";
  actor_id?: string;
  actor_name?: string;
  timestamp_ms?: number;
  summary: string;
  clip_ids?: string[];
}

export interface HistoryEntry {
  index: number;
  revision: number;
  label: string;
  current: boolean;
  actor_kind?: "human" | "agent";
  actor_name?: string;
  timestamp_ms?: number;
}

export interface AudioLevels {
  master_left_db: number;
  master_right_db: number;
  track_peaks_db: Record<string, number>;
}

export interface PlaybackTick {
  time_us: number;
  playing: boolean;
  rate: number;
  quality_divisor: number;
  loop_enabled: boolean;
  fps: number;
  dropped_frames: number;
  render_ms: number;
  frame_seq: number;
  levels: AudioLevels;
}

export interface EngineInfo {
  gpu: boolean;
  gpu_adapter?: string | null;
  audio_device_active: boolean;
  ipc_socket: string;
  runtime_mode?: "tauri" | "browser";
}

export interface VideoScopes {
  bins: number;
  cols: number;
  rows: number;
  luma_wave: number[];
  parade_r: number[];
  parade_g: number[];
  parade_b: number[];
  hist_r: number[];
  hist_g: number[];
  hist_b: number[];
  hist_luma: number[];
  vec_size: number;
  vectorscope: number[];
}

/* ==========================================================================
   Human + Agent Collaboration Types
   ========================================================================== */

export type AgentStatus =
  | "idle"
  | "reading"
  | "planning"
  | "editing"
  | "waiting_approval"
  | "error";

export type AgentPermission = "read_only" | "propose" | "direct";

export interface Collaborator {
  id: string;
  name: string;
  kind: "human" | "agent";
  provider?: "antigravity" | "claude_code" | "codex" | "custom";
  initials: string;
  color: string;
  status: AgentStatus;
  permission: AgentPermission;
  connected: boolean;
  playhead_us?: number;
  cursor_track_id?: string;
  status_detail?: string;
}

export type ProposalHunkKind =
  | "add_clip"
  | "trim_clip"
  | "split_clip"
  | "delete_clip"
  | "add_caption"
  | "color_grade";

export interface ProposalHunk {
  id: string;
  kind: ProposalHunkKind;
  title: string;
  description: string;
  track_id: string;
  target_clip_id?: string;
  start_us: number;
  duration_us: number;
  status: "pending" | "accepted" | "rejected";
  /** Typed command payload executed on accept */
  command: Record<string, unknown>;
  /** Visual ghost metadata */
  label?: string;
  text?: string;
}

export interface AgentProposal {
  id: string;
  agent_id: string;
  agent_name: string;
  title: string;
  summary: string;
  created_at_ms: number;
  hunks: ProposalHunk[];
}

export interface AgentLock {
  id: string;
  scope: "track" | "clip" | "range";
  target_id?: string; // track_id or clip_id
  start_us?: number;
  end_us?: number;
  owner_name: string;
  reason: string;
}

export interface CommentReply {
  id: string;
  author_name: string;
  author_kind: "human" | "agent";
  text: string;
  timestamp_ms: number;
}

export interface TimelineComment {
  id: string;
  time_us: number;
  end_us?: number;
  author_name: string;
  author_kind: "human" | "agent";
  text: string;
  severity?: "note" | "warn" | "flag";
  resolved: boolean;
  timestamp_ms: number;
  replies: CommentReply[];
}

export interface TranscriptSegment {
  id: string;
  clip_id: string;
  speaker: string;
  start_us: number;
  end_us: number;
  text: string;
  has_filler?: boolean;
  deleted?: boolean;
}

export interface PromptMentionChip {
  id: string;
  kind: "clip" | "range" | "track";
  label: string;
  timecode: string;
  clip_id?: string;
  start_us?: number;
  end_us?: number;
  swatch?: string;
}

export interface AgentPlanStep {
  id: string;
  label: string;
  status: "pending" | "running" | "done" | "cancelled";
}

export interface AgentToolCall {
  id: string;
  tool: string;
  args: Record<string, unknown>;
  result_summary: string;
  duration_ms: number;
  ok: boolean;
}

export interface AgentMessage {
  id: string;
  role: "user" | "agent";
  agent_id?: string;
  author_name: string;
  text: string;
  timestamp_ms: number;
  chips?: PromptMentionChip[];
  plan?: AgentPlanStep[];
  tool_calls?: AgentToolCall[];
  estimate?: { tokens: number; cost_usd: number; eta_sec: number };
  proposal_id?: string;
}

export interface ToastItem {
  id: string;
  kind: "info" | "success" | "warn" | "error" | "agent";
  title: string;
  detail?: string;
  action_label?: string;
  on_action?: () => void;
}

export interface ExportJob {
  id: string;
  preset: string;
  filename: string;
  resolution: string;
  fps: number;
  est_size_mb: number;
  progress: number;
  status: "queued" | "rendering" | "done" | "error";
}

export interface ShortcutBinding {
  id: string;
  label: string;
  category: "Transport" | "Tools" | "Edit" | "View" | "Agent";
  keys: string;
}

/* ==========================================================================
   Timecode & Audio Utilities
   ========================================================================== */

export function formatTimecode(us: number): string {
  const neg = us < 0;
  const abs = Math.abs(Math.round(us));
  const totalMs = Math.floor(abs / 1000);
  const ms = totalMs % 1000;
  const totalSecs = Math.floor(totalMs / 1000);
  const secs = totalSecs % 60;
  const totalMins = Math.floor(totalSecs / 60);
  const mins = totalMins % 60;
  const hours = Math.floor(totalMins / 60);
  const p = (n: number, w = 2) => String(n).padStart(w, "0");
  return `${neg ? "-" : ""}${p(hours)}:${p(mins)}:${p(secs)}.${p(ms, 3)}`;
}

/** SMPTE timecode HH:MM:SS:FF */
export function formatSmpteTimecode(us: number, fps = 30): string {
  const neg = us < 0;
  const safeFps = fps > 0 && Number.isFinite(fps) ? fps : 30;
  const nominal = Math.max(1, Math.round(safeFps));
  const totalFrames = Math.floor((Math.abs(us) / 1_000_000) * safeFps);
  const ff = totalFrames % nominal;
  const totalSecs = Math.floor(totalFrames / nominal);
  const ss = totalSecs % 60;
  const totalMins = Math.floor(totalSecs / 60);
  const mm = totalMins % 60;
  const hh = Math.floor(totalMins / 60);
  const p = (n: number) => String(n).padStart(2, "0");
  return `${neg ? "-" : ""}${p(hh)}:${p(mm)}:${p(ss)}:${p(ff)}`;
}

/** Parse SMPTE HH:MM:SS:FF or MM:SS or seconds into microseconds */
export function parseSmpteTimecode(input: string, fps = 30): number | null {
  const clean = input.trim();
  if (!clean) return null;
  if (/^\d+(\.\d+)?$/.test(clean)) {
    return Math.round(parseFloat(clean) * 1_000_000);
  }
  const parts = clean.split(/[:;.]/).map((s) => parseInt(s, 10));
  if (parts.some((n) => Number.isNaN(n))) return null;
  const safeFps = Math.max(1, Math.round(fps));
  if (parts.length === 4) {
    const [hh, mm, ss, ff] = parts;
    const totalFrames = ((hh * 3600 + mm * 60 + ss) * safeFps) + ff;
    return Math.round((totalFrames / safeFps) * 1_000_000);
  }
  if (parts.length === 3) {
    const [mm, ss, ff] = parts;
    const totalFrames = ((mm * 60 + ss) * safeFps) + ff;
    return Math.round((totalFrames / safeFps) * 1_000_000);
  }
  if (parts.length === 2) {
    const [mm, ss] = parts;
    return (mm * 60 + ss) * 1_000_000;
  }
  return null;
}

export function gainToDb(gain: number): string {
  if (gain <= 0.001) return "-∞ dB";
  const db = 20 * Math.log10(gain);
  return `${db >= 0 ? "+" : ""}${db.toFixed(1)} dB`;
}

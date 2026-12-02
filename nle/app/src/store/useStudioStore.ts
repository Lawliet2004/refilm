import { create } from "zustand";
import { invoke } from "@tauri-apps/api/core";
import { open, save } from "@tauri-apps/plugin-dialog";
import {
  ActivityEntry,
  AgentLock,
  AgentMessage,
  AgentPermission,
  AgentProposal,
  AudioLevels,
  Clip,
  Collaborator,
  EditInsertMode,
  EngineInfo,
  ExportJob,
  HistoryEntry,
  PlaybackTick,
  Project,
  PromptMentionChip,
  ShortcutBinding,
  ThemeMode,
  TimelineComment,
  ToastItem,
  ToolId,
  TranscriptSegment,
  WorkspaceId,
  formatSmpteTimecode,
} from "../types";
import { executeCommandBus, isTauriRuntime } from "../engine/commandBus";
import {
  createDemoCollaborators,
  createDemoComments,
  createDemoLocks,
  createDemoProject,
  createDemoTranscript,
  generateSyntheticWaveform,
} from "../engine/demoProject";
import { runMockAgentTurn } from "../engine/mockAgent";

export const DEFAULT_SHORTCUTS: ShortcutBinding[] = [
  { id: "play_pause", label: "Play / Pause", category: "Transport", keys: "Space" },
  { id: "shuttle_rev", label: "Shuttle Reverse", category: "Transport", keys: "J" },
  { id: "shuttle_stop", label: "Shuttle Stop", category: "Transport", keys: "K" },
  { id: "shuttle_fwd", label: "Shuttle Forward", category: "Transport", keys: "L" },
  { id: "mark_in", label: "Mark In", category: "Transport", keys: "I" },
  { id: "mark_out", label: "Mark Out", category: "Transport", keys: "O" },
  { id: "add_marker", label: "Add Marker", category: "Edit", keys: "M" },
  { id: "split_clip", label: "Split Clip at Playhead", category: "Edit", keys: "Mod+K" },
  { id: "undo", label: "Undo", category: "Edit", keys: "Mod+Z" },
  { id: "redo", label: "Redo", category: "Edit", keys: "Mod+Shift+Z" },
  { id: "command_palette", label: "Open Command Palette", category: "View", keys: "Mod+P" },
  { id: "fit_timeline", label: "Fit Timeline to Window", category: "View", keys: "\\" },
  { id: "tool_select", label: "Select Tool", category: "Tools", keys: "V" },
  { id: "tool_razor", label: "Razor Tool", category: "Tools", keys: "C" },
  { id: "tool_ripple", label: "Ripple Edit Tool", category: "Tools", keys: "B" },
  { id: "tool_roll", label: "Roll Edit Tool", category: "Tools", keys: "N" },
  { id: "tool_slip", label: "Slip Tool", category: "Tools", keys: "Y" },
  { id: "tool_slide", label: "Slide Tool", category: "Tools", keys: "U" },
  { id: "tool_hand", label: "Hand Tool", category: "Tools", keys: "H" },
  { id: "tool_zoom", label: "Zoom Tool", category: "Tools", keys: "Z" },
  { id: "tool_text", label: "Text Tool", category: "Tools", keys: "T" },
  { id: "toggle_agent_dock", label: "Toggle Agent Dock", category: "Agent", keys: "Mod+." },
];

export interface DispatchMeta {
  actorKind?: "human" | "agent";
  actorName?: string;
  label?: string;
  silent?: boolean;
}

interface LocalSnapshot {
  project: Project;
  label: string;
  actorKind: "human" | "agent";
  actorName: string;
  timestampMs: number;
}

let browserPlaybackRaf: number | null = null;
let browserLastTs = 0;
let agentCancelFlag = false;

const pendingWaveforms = new Set<string>();
const pendingThumbs = new Set<string>();

export function findSelectedClip(project: Project | null): Clip | null {
  if (!project || project.selected_clip_ids.length === 0) return null;
  const id = project.selected_clip_ids[0];
  for (const t of project.tracks) {
    const c = t.clips.find((x) => x.id === id);
    if (c) return c;
  }
  return null;
}

interface StudioState {
  project: Project | null;
  engineInfo: EngineInfo | null;
  activity: ActivityEntry[];
  history: HistoryEntry[];
  undoStack: LocalSnapshot[];
  undoIndex: number;
  cachedRanges: [number, number][];
  waveforms: Record<string, number[]>;
  thumbnails: Record<string, string[]>;

  // Real-time playback state
  playheadUs: number;
  playing: boolean;
  rate: number;
  qualityDivisor: number;
  loopEnabled: boolean;
  fps: number;
  droppedFrames: number;
  renderMs: number;
  frameSeq: number;
  levels: AudioLevels;
  masterGain: number;

  // Timeline & Editor UI state
  tool: ToolId;
  snapping: boolean;
  editMode: EditInsertMode;
  pxPerSec: number;
  scrollX: number;
  activeWorkspace: WorkspaceId;
  theme: ThemeMode;
  uiScale: number;
  agentDockOpen: boolean;
  statusMsg: string;
  proxyBusyAssetId: string | null;
  ariaAnnouncement: string;

  // Source Monitor state
  sourceAssetId: string | null;
  sourceTimeUs: number;
  sourceInUs: number | null;
  sourceOutUs: number | null;

  // Modals & Overlays
  commandPaletteOpen: boolean;
  connectAgentOpen: boolean;
  exportModalOpen: boolean;
  shareModalOpen: boolean;
  firstRunOpen: boolean;

  // Collaboration: Presence, Proposals, Locks, Comments, Transcript, Agent Dock
  collaborators: Collaborator[];
  activeAgentId: string;
  proposals: AgentProposal[];
  compareMode: "after" | "before";
  locks: AgentLock[];
  comments: TimelineComment[];
  transcript: TranscriptSegment[];
  agentMessages: AgentMessage[];
  promptChips: PromptMentionChip[];
  agentRunning: boolean;
  recentlyAgentTouched: Record<string, number>;
  toasts: ToastItem[];
  exportJobs: ExportJob[];
  shortcuts: ShortcutBinding[];

  // Lifecycle & Command Bus
  init: () => Promise<void>;
  setProjectFromEvent: (proj: Project) => void;
  applyTick: (tick: PlaybackTick) => void;
  dispatch: (command: Record<string, unknown>, meta?: DispatchMeta) => Promise<Project | null>;
  refreshHistoryAndActivity: () => Promise<void>;
  refreshRenderBar: () => Promise<void>;
  importMedia: () => Promise<void>;
  importDroppedFiles: (files: FileList | File[]) => void;
  relinkAsset: (assetId: string) => void;
  openProject: () => Promise<void>;
  saveProject: () => Promise<void>;
  exportTimeline: () => Promise<void>;
  enqueueExport: (preset: string, filename: string, resolution: string, fps: number, estSizeMb: number) => void;
  generateProxy: (assetId: string) => Promise<void>;
  undo: () => Promise<void>;
  redo: () => Promise<void>;
  jumpToHistory: (index: number) => Promise<void>;

  // Playback actions
  play: () => Promise<void>;
  pause: () => Promise<void>;
  togglePlay: () => Promise<void>;
  shuttle: (rate: number) => Promise<void>;
  seek: (timeUs: number) => Promise<void>;
  stepFrames: (delta: number) => Promise<void>;
  setQuality: (divisor: number) => Promise<void>;
  setLoop: (enabled: boolean) => Promise<void>;
  setMasterGain: (gain: number) => Promise<void>;

  // Media intelligence
  ensureWaveform: (assetId: string) => void;
  ensureThumbnails: (assetId: string) => void;

  // UI setters
  setTool: (tool: ToolId) => void;
  setSnapping: (snapping: boolean) => void;
  setEditMode: (mode: EditInsertMode) => void;
  setPxPerSec: (px: number) => void;
  setScrollX: (x: number) => void;
  setWorkspace: (ws: WorkspaceId) => void;
  setTheme: (theme: ThemeMode) => void;
  setUiScale: (scale: number) => void;
  setAgentDockOpen: (open: boolean) => void;
  setStatusMsg: (msg: string) => void;
  announce: (msg: string) => void;
  setCommandPaletteOpen: (open: boolean) => void;
  setConnectAgentOpen: (open: boolean) => void;
  setExportModalOpen: (open: boolean) => void;
  setShareModalOpen: (open: boolean) => void;
  setFirstRunOpen: (open: boolean) => void;
  rebindShortcut: (id: string, keys: string) => void;

  // Source Monitor actions
  openInSource: (assetId: string) => void;
  setSourceTime: (us: number) => void;
  setSourceIn: (us: number | null) => void;
  setSourceOut: (us: number | null) => void;
  insertFromSource: (ripple: boolean) => Promise<void>;

  // Collaboration & Agent actions
  setActiveAgentId: (id: string) => void;
  setAgentPermission: (agentId: string, perm: AgentPermission) => void;
  toggleAgentConnected: (agentId: string) => void;
  addPromptChip: (chip: PromptMentionChip) => void;
  removePromptChip: (chipId: string) => void;
  sendAgentPrompt: (prompt: string) => Promise<void>;
  stopAgent: () => void;
  setCompareMode: (mode: "after" | "before") => void;
  acceptProposalHunk: (proposalId: string, hunkId: string) => Promise<void>;
  rejectProposalHunk: (proposalId: string, hunkId: string) => void;
  acceptAllProposalHunks: (proposalId: string) => Promise<void>;
  rejectProposal: (proposalId: string) => void;
  addLock: (lock: Omit<AgentLock, "id">) => void;
  removeLock: (lockId: string) => void;
  addComment: (timeUs: number, text: string, authorKind?: "human" | "agent", authorName?: string, endUs?: number) => void;
  replyComment: (commentId: string, text: string) => void;
  toggleResolveComment: (commentId: string) => void;
  deleteTranscriptSegment: (segmentId: string) => Promise<void>;
  editTranscriptSegment: (segmentId: string, text: string) => void;
  pushToast: (toast: Omit<ToastItem, "id">) => void;
  dismissToast: (id: string) => void;
}

function buildHistoryFromSnapshots(snaps: LocalSnapshot[], currentIdx: number): HistoryEntry[] {
  return snaps.map((s, idx) => ({
    index: idx,
    revision: s.project.revision,
    label: s.label,
    current: idx === currentIdx,
    actor_kind: s.actorKind,
    actor_name: s.actorName,
    timestamp_ms: s.timestampMs,
  }));
}

export const useStudioStore = create<StudioState>((set, get) => ({
  project: null,
  engineInfo: null,
  activity: [],
  history: [],
  undoStack: [],
  undoIndex: -1,
  cachedRanges: [[0, 18_000_000]],
  waveforms: {},
  thumbnails: {},

  playheadUs: 6_400_000,
  playing: false,
  rate: 0,
  qualityDivisor: 2,
  loopEnabled: false,
  fps: 30,
  droppedFrames: 0,
  renderMs: 2.1,
  frameSeq: 0,
  levels: { master_left_db: -48, master_right_db: -48, track_peaks_db: {} },
  masterGain: 1.0,

  tool: "select",
  snapping: true,
  editMode: "overwrite",
  pxPerSec: 46,
  scrollX: 0,
  activeWorkspace: "edit",
  theme: "dark",
  uiScale: 1,
  agentDockOpen: true,
  statusMsg: "",
  proxyBusyAssetId: null,
  ariaAnnouncement: "",

  sourceAssetId: "asset-intro",
  sourceTimeUs: 1_500_000,
  sourceInUs: 500_000,
  sourceOutUs: 8_000_000,

  commandPaletteOpen: false,
  connectAgentOpen: false,
  exportModalOpen: false,
  shareModalOpen: false,
  firstRunOpen: false,

  collaborators: createDemoCollaborators(),
  activeAgentId: "agent-antigravity",
  proposals: [],
  compareMode: "after",
  locks: createDemoLocks(),
  comments: createDemoComments(),
  transcript: createDemoTranscript(),
  agentMessages: [
    {
      id: "msg-welcome",
      role: "agent",
      agent_id: "agent-antigravity",
      author_name: "Antigravity",
      text: "Connected over MCP in Proposal mode. I can see your 5 tracks, transcript, and the intro lock (00:00–00:05). Drag clips into the prompt or ask me to tighten pauses, build a rough cut, or draft captions.",
      timestamp_ms: Date.now() - 120_000,
    },
  ],
  promptChips: [],
  agentRunning: false,
  recentlyAgentTouched: {},
  toasts: [],
  exportJobs: [],
  shortcuts: DEFAULT_SHORTCUTS,

  init: async () => {
    if (isTauriRuntime()) {
      try {
        const [proj, info] = await Promise.all([
          invoke<Project>("get_project"),
          invoke<EngineInfo>("get_engine_info"),
        ]);
        const snap: LocalSnapshot = {
          project: proj,
          label: "Initial Project State",
          actorKind: "human",
          actorName: "You",
          timestampMs: Date.now(),
        };
        set({
          project: proj,
          playheadUs: proj.playhead_us,
          engineInfo: { ...info, runtime_mode: "tauri" },
          undoStack: [snap],
          undoIndex: 0,
          history: buildHistoryFromSnapshots([snap], 0),
        });
        get().refreshHistoryAndActivity();
        get().refreshRenderBar();
        return;
      } catch {
        // fall through to browser demo mode if Tauri backend unavailable
      }
    }

    const demo = createDemoProject();
    const waves: Record<string, number[]> = {};
    for (const a of demo.assets) {
      if (a.has_audio) waves[a.id] = generateSyntheticWaveform(a.id, 280);
    }
    const snap: LocalSnapshot = {
      project: demo,
      label: "Opened Launch_Film_v04_Cut",
      actorKind: "human",
      actorName: "You",
      timestampMs: Date.now() - 600_000,
    };
    set({
      project: demo,
      playheadUs: demo.playhead_us,
      waveforms: waves,
      engineInfo: {
        gpu: true,
        gpu_adapter: "WebGL2 Hardware Compositor",
        audio_device_active: true,
        ipc_socket: "ws://127.0.0.1:4891/mcp",
        runtime_mode: "browser",
      },
      undoStack: [snap],
      undoIndex: 0,
      history: buildHistoryFromSnapshots([snap], 0),
      activity: [
        {
          revision: 1,
          origin: "gui",
          actor_name: "You",
          timestamp_ms: Date.now() - 600_000,
          summary: "Loaded sequence Launch_Film_v04_Cut (30fps · 1920×1080)",
        },
        {
          revision: 1,
          origin: "ai_agent",
          actor_name: "Claude Code",
          timestamp_ms: Date.now() - 180_000,
          summary: "Indexed 7 transcript segments & flagged -2.4 dB peak at 00:00:14:18",
        },
      ],
    });
  },

  setProjectFromEvent: (proj) => {
    const { playing } = get();
    set((s) => ({
      project: proj,
      playheadUs: playing ? s.playheadUs : proj.playhead_us,
    }));
    get().refreshHistoryAndActivity();
  },

  applyTick: (tick) => {
    set({
      playheadUs: tick.time_us,
      playing: tick.playing,
      rate: tick.rate,
      qualityDivisor: tick.quality_divisor,
      loopEnabled: tick.loop_enabled,
      fps: tick.fps,
      droppedFrames: tick.dropped_frames,
      renderMs: tick.render_ms,
      frameSeq: tick.frame_seq,
      levels: tick.levels,
    });
  },

  dispatch: async (command, meta) => {
    const state = get();
    if (!state.project) return null;
    const actorKind = meta?.actorKind ?? "human";
    const actorName = meta?.actorName ?? (actorKind === "agent" ? "Antigravity" : "You");

    const res = await executeCommandBus(state.project, command, state.locks, actorKind);
    if (!res.ok || !res.project) {
      const msg = res.error?.message ?? res.summary;
      set({ statusMsg: msg });
      if (res.error?.code === "LOCKED_TARGET") {
        get().pushToast({
          kind: "warn",
          title: "Protected by Lock",
          detail: msg,
        });
      } else if (!meta?.silent) {
        get().pushToast({ kind: "error", title: "Edit Failed", detail: msg });
      }
      return null;
    }

    const updated = res.project;
    const isSelectionOnly = command.type === "select_clips";
    const now = Date.now();
    const label = meta?.label ?? res.summary;

    set((s) => {
      let undoStack = s.undoStack;
      let undoIndex = s.undoIndex;
      let history = s.history;
      let activity = s.activity;

      if (!isSelectionOnly) {
        const truncated = s.undoStack.slice(0, s.undoIndex + 1);
        truncated.push({
          project: updated,
          label,
          actorKind,
          actorName,
          timestampMs: now,
        });
        undoStack = truncated.slice(-60);
        undoIndex = undoStack.length - 1;
        history = buildHistoryFromSnapshots(undoStack, undoIndex);
        activity = [
          {
            revision: updated.revision,
            origin: actorKind === "agent" ? ("ai_agent" as const) : ("gui" as const),
            actor_name: actorName,
            timestamp_ms: now,
            summary: label,
            clip_ids: res.touchedClipIds,
          },
          ...s.activity,
        ].slice(0, 80);
      }

      const recentlyAgentTouched = { ...s.recentlyAgentTouched };
      if (actorKind === "agent") {
        for (const cid of res.touchedClipIds) {
          recentlyAgentTouched[cid] = now + 5000;
        }
      }

      return {
        project: updated,
        playheadUs: s.playing ? s.playheadUs : updated.playhead_us,
        undoStack,
        undoIndex,
        history,
        activity,
        recentlyAgentTouched,
        ariaAnnouncement: isSelectionOnly
          ? `Selected ${updated.selected_clip_ids.length} clip(s)`
          : label,
      };
    });

    return updated;
  },

  refreshHistoryAndActivity: async () => {
    if (!isTauriRuntime()) return;
    try {
      const [activity, history] = await Promise.all([
        invoke<ActivityEntry[]>("get_activity"),
        invoke<HistoryEntry[]>("get_history"),
      ]);
      set({ activity, history });
    } catch {
      // ignore
    }
  },

  refreshRenderBar: async () => {
    if (!isTauriRuntime()) return;
    try {
      const cachedRanges = await invoke<[number, number][]>("get_render_bar_cached_ranges");
      set({ cachedRanges });
    } catch {
      // ignore
    }
  },

  importMedia: async () => {
    if (isTauriRuntime()) {
      const picked = await open({
        multiple: true,
        filters: [
          {
            name: "Media",
            extensions: ["mp4", "mov", "mkv", "webm", "avi", "mp3", "wav", "flac", "aac", "png", "jpg", "jpeg", "webp"],
          },
        ],
      });
      if (!picked) return;
      const paths = Array.isArray(picked) ? picked : [picked];
      set({ statusMsg: `Importing ${paths.length} file(s)...` });
      for (const p of paths) {
        try {
          const updated = await invoke<Project>("import_media_file", { path: p });
          set({ project: updated });
          const newest = updated.assets[updated.assets.length - 1];
          if (newest) {
            if (newest.has_audio) get().ensureWaveform(newest.id);
            if (newest.kind === "video") get().ensureThumbnails(newest.id);
          }
        } catch (e) {
          set({ statusMsg: `Import failed: ${e}` });
        }
      }
      get().pushToast({ kind: "success", title: `Imported ${paths.length} media item(s)` });
      return;
    }

    // Browser mode: trigger hidden file input or open First-Run ingest sheet
    set({ firstRunOpen: true });
  },

  importDroppedFiles: (files) => {
    const arr = Array.from(files);
    if (arr.length === 0) return;
    const state = get();
    if (!state.project) return;
    const nextAssets = [...state.project.assets];
    const nextWaves = { ...state.waveforms };
    for (const f of arr) {
      const isAudio = f.type.startsWith("audio/") || /\.(wav|mp3|aac|flac)$/i.test(f.name);
      const isImage = f.type.startsWith("image/") || /\.(png|jpg|jpeg|webp)$/i.test(f.name);
      const id = `asset-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 5)}`;
      nextAssets.push({
        id,
        name: f.name,
        path: f.name,
        kind: isAudio ? "audio" : isImage ? "image" : "video",
        duration_us: isImage ? 5_000_000 : 12_000_000,
        width: isAudio ? 0 : 1920,
        height: isAudio ? 0 : 1080,
        fps: isAudio ? 0 : 30,
        has_audio: !isImage,
        sample_rate: 48000,
        ai_tags: isAudio ? [] : ["transcribed", "scene_split"],
        tags: ["Imported"],
        proxy_status: "ready",
        swatch_color: isAudio ? "#3A7A6A" : "#4A6994",
      });
      if (!isImage) nextWaves[id] = generateSyntheticWaveform(id, 240);
    }
    set({
      project: { ...state.project, assets: nextAssets, revision: state.project.revision + 1 },
      waveforms: nextWaves,
    });
    get().pushToast({
      kind: "success",
      title: `Ingested ${arr.length} file(s)`,
      detail: "Auto-tagged with transcript & scene splits",
    });
  },

  relinkAsset: (assetId) => {
    set((s) => {
      if (!s.project) return s;
      return {
        project: {
          ...s.project,
          assets: s.project.assets.map((a) =>
            a.id === assetId ? { ...a, missing: false, proxy_status: "ready" as const } : a
          ),
        },
      };
    });
    get().pushToast({ kind: "success", title: "Media Relinked", detail: "Offline asset restored online." });
  },

  openProject: async () => {
    if (!isTauriRuntime()) {
      get().pushToast({ kind: "info", title: "Project Loaded", detail: "Running live browser project workspace." });
      return;
    }
    const picked = await open({ filters: [{ name: "ReFilm Project", extensions: ["refilm"] }] });
    if (!picked || Array.isArray(picked)) return;
    const loaded = await invoke<Project>("load_project_file", { path: picked });
    set({ project: loaded, playheadUs: loaded.playhead_us, statusMsg: `Opened ${picked}` });
  },

  saveProject: async () => {
    if (!isTauriRuntime()) {
      get().pushToast({ kind: "success", title: "Project Saved", detail: `${get().project?.name}.refilm saved locally.` });
      return;
    }
    const out = await save({ filters: [{ name: "ReFilm Project", extensions: ["refilm"] }] });
    if (!out) return;
    await invoke("save_project_file", { path: out });
    get().pushToast({ kind: "success", title: "Project Saved", detail: out });
  },

  exportTimeline: async () => {
    set({ exportModalOpen: true });
  },

  enqueueExport: (preset, filename, resolution, fps, estSizeMb) => {
    const id = `exp-${Date.now().toString(36)}`;
    const job: ExportJob = {
      id,
      preset,
      filename,
      resolution,
      fps,
      est_size_mb: estSizeMb,
      progress: 0,
      status: "rendering",
    };
    set((s) => ({ exportJobs: [job, ...s.exportJobs] }));
    get().pushToast({ kind: "info", title: `Rendering ${filename}`, detail: `${preset} · ${resolution} @ ${fps}fps` });

    // Simulate progressive render queue updates
    const timer = window.setInterval(() => {
      set((s) => {
        const next = s.exportJobs.map((j) => {
          if (j.id !== id) return j;
          const p = Math.min(100, j.progress + 18);
          return { ...j, progress: p, status: p >= 100 ? ("done" as const) : ("rendering" as const) };
        });
        const done = next.find((j) => j.id === id)?.status === "done";
        if (done) {
          window.clearInterval(timer);
          get().pushToast({ kind: "success", title: `Export Complete`, detail: `${filename} ready (${estSizeMb} MB)` });
        }
        return { exportJobs: next };
      });
    }, 450);
  },

  generateProxy: async (assetId) => {
    set({ proxyBusyAssetId: assetId, statusMsg: "Generating 720p intra-frame proxy..." });
    if (isTauriRuntime()) {
      try {
        const updated = await invoke<Project>("generate_asset_proxy", { assetId });
        set({ project: updated, proxyBusyAssetId: null, statusMsg: "Proxy ready" });
        get().pushToast({ kind: "success", title: "Proxy Generated", detail: "720p intra-frame proxy ready." });
        return;
      } catch (err) {
        set({ proxyBusyAssetId: null, statusMsg: `Proxy failed: ${err}` });
        return;
      }
    }
    window.setTimeout(() => {
      set((s) => ({
        proxyBusyAssetId: null,
        project: s.project
          ? {
              ...s.project,
              assets: s.project.assets.map((a) =>
                a.id === assetId ? { ...a, proxy_path: `/proxies/${a.id}_720p.mov`, proxy_status: "ready" as const } : a
              ),
            }
          : null,
      }));
      get().pushToast({ kind: "success", title: "Proxy Ready", detail: "720p ProRes Proxy attached." });
    }, 900);
  },

  undo: async () => {
    if (isTauriRuntime()) {
      try {
        const updated = await invoke<Project>("undo_edit");
        set({ project: updated });
        get().pushToast({ kind: "info", title: "Undid last edit" });
        return;
      } catch {
        // fall through to local stack
      }
    }
    const { undoStack, undoIndex } = get();
    if (undoIndex <= 0) return;
    const prevIdx = undoIndex - 1;
    const target = undoStack[prevIdx];
    set({
      project: target.project,
      undoIndex: prevIdx,
      history: buildHistoryFromSnapshots(undoStack, prevIdx),
    });
    get().pushToast({ kind: "info", title: "Undo", detail: `Reverted: ${undoStack[undoIndex].label}` });
  },

  redo: async () => {
    if (isTauriRuntime()) {
      try {
        const updated = await invoke<Project>("redo_edit");
        set({ project: updated });
        get().pushToast({ kind: "info", title: "Redid edit" });
        return;
      } catch {
        // fall through
      }
    }
    const { undoStack, undoIndex } = get();
    if (undoIndex >= undoStack.length - 1) return;
    const nextIdx = undoIndex + 1;
    const target = undoStack[nextIdx];
    set({
      project: target.project,
      undoIndex: nextIdx,
      history: buildHistoryFromSnapshots(undoStack, nextIdx),
    });
    get().pushToast({ kind: "info", title: "Redo", detail: target.label });
  },

  jumpToHistory: async (index) => {
    if (isTauriRuntime()) {
      try {
        const updated = await invoke<Project>("jump_to_history", { index });
        set({ project: updated });
        return;
      } catch {
        // fallback
      }
    }
    const { undoStack } = get();
    if (index < 0 || index >= undoStack.length) return;
    set({
      project: undoStack[index].project,
      undoIndex: index,
      history: buildHistoryFromSnapshots(undoStack, index),
    });
  },

  play: async () => {
    if (isTauriRuntime()) {
      await invoke("playback_play");
      return;
    }
    get().shuttle(1);
  },

  pause: async () => {
    if (isTauriRuntime()) {
      const t = await invoke<number>("playback_pause");
      set({ playing: false, rate: 0, playheadUs: t });
      return;
    }
    if (browserPlaybackRaf !== null) {
      cancelAnimationFrame(browserPlaybackRaf);
      browserPlaybackRaf = null;
    }
    set({
      playing: false,
      rate: 0,
      levels: { master_left_db: -60, master_right_db: -60, track_peaks_db: {} },
    });
  },

  togglePlay: async () => {
    if (isTauriRuntime()) {
      const nowPlaying = await invoke<boolean>("playback_toggle");
      set({ playing: nowPlaying });
      return;
    }
    if (get().playing) await get().pause();
    else await get().play();
  },

  shuttle: async (rate) => {
    if (isTauriRuntime()) {
      await invoke("playback_shuttle", { rate });
      set({ playing: Math.abs(rate) > 0.01, rate });
      return;
    }
    if (Math.abs(rate) < 0.01) {
      await get().pause();
      return;
    }
    set({ playing: true, rate });
    if (browserPlaybackRaf !== null) return;
    browserLastTs = performance.now();
    const step = (ts: number) => {
      const dtMs = Math.min(100, ts - browserLastTs);
      browserLastTs = ts;
      const st = get();
      if (!st.playing) {
        browserPlaybackRaf = null;
        return;
      }
      const maxDur = Math.max(
        32_000_000,
        st.project?.tracks.reduce(
          (m, t) => Math.max(m, ...t.clips.map((c) => c.timeline_start_us + c.duration_us), 0),
          0
        ) ?? 32_000_000
      );
      let nextUs = st.playheadUs + dtMs * 1000 * st.rate;
      if (nextUs < 0) nextUs = 0;
      if (nextUs > maxDur) {
        if (st.loopEnabled) nextUs = st.project?.in_point_us ?? 0;
        else {
          nextUs = maxDur;
          set({ playing: false, rate: 0, playheadUs: nextUs });
          browserPlaybackRaf = null;
          return;
        }
      }
      const phase = (nextUs / 1_000_000) * 6;
      const dbL = -16 + Math.sin(phase) * 7 + Math.cos(phase * 2.3) * 3;
      const dbR = -16 + Math.cos(phase * 1.1) * 7 + Math.sin(phase * 1.9) * 3;
      set({
        playheadUs: Math.round(nextUs),
        frameSeq: st.frameSeq + 1,
        fps: 60,
        renderMs: 1.6 + Math.abs(Math.sin(phase)) * 0.8,
        levels: {
          master_left_db: Math.min(-1, dbL),
          master_right_db: Math.min(-1, dbR),
          track_peaks_db: { "t-a1": dbL + 2, "t-a2": dbR - 8 },
        },
      });
      browserPlaybackRaf = requestAnimationFrame(step);
    };
    browserPlaybackRaf = requestAnimationFrame(step);
  },

  seek: async (timeUs) => {
    const clamped = Math.max(0, Math.round(timeUs));
    const fps = get().project?.settings.fps ?? 30;
    set((s) => ({
      playheadUs: clamped,
      frameSeq: s.frameSeq + 1,
      ariaAnnouncement: `Playhead ${formatSmpteTimecode(clamped, fps)}`,
    }));
    if (isTauriRuntime()) {
      await invoke("playback_seek", { timeUs: clamped });
    }
  },

  stepFrames: async (delta) => {
    if (isTauriRuntime()) {
      const next = await invoke<number>("playback_step_frames", { delta });
      set({ playheadUs: next, playing: false, rate: 0 });
      return;
    }
    const fps = get().project?.settings.fps ?? 30;
    const frameUs = Math.round(1_000_000 / Math.max(1, fps));
    await get().pause();
    await get().seek(get().playheadUs + delta * frameUs);
  },

  setQuality: async (divisor) => {
    set({ qualityDivisor: divisor });
    if (isTauriRuntime()) await invoke("playback_set_quality", { divisor });
  },

  setLoop: async (enabled) => {
    set({ loopEnabled: enabled });
    if (isTauriRuntime()) await invoke("playback_set_loop", { enabled });
  },

  setMasterGain: async (gain) => {
    set({ masterGain: gain });
    if (isTauriRuntime()) await invoke("playback_set_master_gain", { gain });
  },

  ensureWaveform: (assetId) => {
    if (get().waveforms[assetId] || pendingWaveforms.has(assetId)) return;
    if (!isTauriRuntime()) {
      set((s) => ({ waveforms: { ...s.waveforms, [assetId]: generateSyntheticWaveform(assetId, 240) } }));
      return;
    }
    pendingWaveforms.add(assetId);
    invoke<number[]>("get_waveform_peaks", { assetId, buckets: 320 })
      .then((peaks) => set((s) => ({ waveforms: { ...s.waveforms, [assetId]: peaks } })))
      .catch(() => {})
      .finally(() => pendingWaveforms.delete(assetId));
  },

  ensureThumbnails: (assetId) => {
    if (!isTauriRuntime()) return;
    if (get().thumbnails[assetId] || pendingThumbs.has(assetId)) return;
    pendingThumbs.add(assetId);
    invoke<string[]>("get_asset_thumbnails", { assetId, count: 4 })
      .then((frames) => set((s) => ({ thumbnails: { ...s.thumbnails, [assetId]: frames } })))
      .catch(() => {})
      .finally(() => pendingThumbs.delete(assetId));
  },

  setTool: (tool) => set({ tool, ariaAnnouncement: `Tool: ${tool}` }),
  setSnapping: (snapping) => set({ snapping }),
  setEditMode: (editMode) => set({ editMode }),
  setPxPerSec: (pxPerSec) => set({ pxPerSec: Math.max(10, Math.min(480, pxPerSec)) }),
  setScrollX: (scrollX) => set({ scrollX: Math.max(0, scrollX) }),
  setWorkspace: (activeWorkspace) =>
    set((s) => ({
      activeWorkspace,
      agentDockOpen: activeWorkspace === "agent" ? true : s.agentDockOpen,
    })),
  setTheme: (theme) => {
    document.documentElement.setAttribute("data-theme", theme);
    set({ theme });
  },
  setUiScale: (uiScale) => {
    document.documentElement.style.setProperty("--ui-scale", String(uiScale));
    set({ uiScale });
  },
  setAgentDockOpen: (agentDockOpen) => set({ agentDockOpen }),
  setStatusMsg: (statusMsg) => set({ statusMsg }),
  announce: (ariaAnnouncement) => set({ ariaAnnouncement }),
  setCommandPaletteOpen: (commandPaletteOpen) => set({ commandPaletteOpen }),
  setConnectAgentOpen: (connectAgentOpen) => set({ connectAgentOpen }),
  setExportModalOpen: (exportModalOpen) => set({ exportModalOpen }),
  setShareModalOpen: (shareModalOpen) => set({ shareModalOpen }),
  setFirstRunOpen: (firstRunOpen) => set({ firstRunOpen }),
  rebindShortcut: (id, keys) =>
    set((s) => ({
      shortcuts: s.shortcuts.map((sc) => (sc.id === id ? { ...sc, keys } : sc)),
    })),

  openInSource: (assetId) => set({ sourceAssetId: assetId, sourceTimeUs: 0, sourceInUs: null, sourceOutUs: null }),
  setSourceTime: (sourceTimeUs) => set({ sourceTimeUs: Math.max(0, Math.round(sourceTimeUs)) }),
  setSourceIn: (sourceInUs) => set({ sourceInUs }),
  setSourceOut: (sourceOutUs) => set({ sourceOutUs }),

  insertFromSource: async (ripple) => {
    const { project, sourceAssetId, sourceInUs, sourceOutUs, playheadUs, dispatch } = get();
    if (!project || !sourceAssetId) return;
    const asset = project.assets.find((a) => a.id === sourceAssetId);
    if (!asset) return;
    const desiredKind = asset.kind === "audio" ? "audio" : "video";
    const track =
      project.tracks.find((t) => t.kind === desiredKind && t.targeted && !t.locked) ??
      project.tracks.find((t) => t.kind === desiredKind && !t.locked) ??
      project.tracks[0];
    if (!track) return;
    const srcIn = sourceInUs ?? 0;
    const srcOut = sourceOutUs ?? asset.duration_us;
    const dur = Math.max(100_000, srcOut - srcIn);
    await dispatch({
      type: "insert_clip",
      track_id: track.id,
      asset_id: asset.id,
      timeline_start_us: playheadUs,
      source_in_us: srcIn,
      duration_us: dur,
      ripple,
    });
    await get().seek(playheadUs + dur);
  },

  setActiveAgentId: (activeAgentId) => set({ activeAgentId }),
  setAgentPermission: (agentId, perm) =>
    set((s) => ({
      collaborators: s.collaborators.map((c) =>
        c.id === agentId
          ? {
              ...c,
              permission: perm,
              status_detail: `MCP connected · ${perm === "direct" ? "Direct mode" : perm === "propose" ? "Proposal mode" : "Read-only"}`,
            }
          : c
      ),
    })),

  toggleAgentConnected: (agentId) =>
    set((s) => ({
      collaborators: s.collaborators.map((c) =>
        c.id === agentId
          ? { ...c, connected: !c.connected, status: !c.connected ? "idle" : "error", status_detail: !c.connected ? "MCP reconnected" : "Disconnected" }
          : c
      ),
    })),

  addPromptChip: (chip) =>
    set((s) => ({
      promptChips: s.promptChips.some((c) => c.id === chip.id) ? s.promptChips : [...s.promptChips, chip],
      agentDockOpen: true,
    })),

  removePromptChip: (chipId) =>
    set((s) => ({ promptChips: s.promptChips.filter((c) => c.id !== chipId) })),

  sendAgentPrompt: async (prompt) => {
    const clean = prompt.trim();
    const state = get();
    if (!clean || !state.project || state.agentRunning) return;
    const agent = state.collaborators.find((c) => c.id === state.activeAgentId) ?? state.collaborators[1];
    if (!agent || !agent.connected) {
      get().pushToast({ kind: "error", title: "Agent Disconnected", detail: "Reconnect in Connect Agent to run commands." });
      return;
    }
    if (agent.permission === "read_only") {
      get().pushToast({
        kind: "warn",
        title: "Permission Denied",
        detail: `${agent.name} is Read-Only. Switch to Propose or Direct mode.`,
      });
      return;
    }

    const userMsg: AgentMessage = {
      id: `msg-u-${Date.now()}`,
      role: "user",
      author_name: "You",
      text: clean,
      timestamp_ms: Date.now(),
      chips: state.promptChips.length > 0 ? [...state.promptChips] : undefined,
    };
    const agentMsgId = `msg-a-${Date.now() + 1}`;
    const agentMsg: AgentMessage = {
      id: agentMsgId,
      role: "agent",
      agent_id: agent.id,
      author_name: agent.name,
      text: "Analyzing timeline and preparing edit plan...",
      timestamp_ms: Date.now(),
    };

    agentCancelFlag = false;
    set((s) => ({
      agentMessages: [...s.agentMessages, userMsg, agentMsg],
      promptChips: [],
      agentRunning: true,
    }));

    await runMockAgentTurn(
      clean,
      state.project,
      agent.id,
      agent.name,
      agent.permission === "direct" ? "direct" : "propose",
      agentMsgId,
      {
        onStatus: (status, detail, playheadUs) => {
          set((s) => ({
            collaborators: s.collaborators.map((c) =>
              c.id === agent.id
                ? { ...c, status, status_detail: detail, playhead_us: playheadUs ?? c.playhead_us }
                : c
            ),
          }));
        },
        onUpdateMessage: (id, updater) => {
          set((s) => ({
            agentMessages: s.agentMessages.map((m) => (m.id === id ? updater(m) : m)),
          }));
        },
        onCreateProposal: (proposal) => {
          set((s) => ({
            proposals: [proposal, ...s.proposals],
            compareMode: "after",
          }));
          get().pushToast({
            kind: "agent",
            title: `${agent.name} staged a proposal`,
            detail: `${proposal.title} (${proposal.hunks.length} hunks)`,
          });
        },
        onApplyDirect: async (label, commands) => {
          await get().dispatch(
            { type: "batch", label, commands },
            { actorKind: "agent", actorName: agent.name, label }
          );
          get().pushToast({
            kind: "agent",
            title: label,
            detail: "Applied directly as a single undoable step.",
            action_label: "Undo",
            on_action: () => get().undo(),
          });
        },
        onAddComment: (timeUs, text) => {
          get().addComment(timeUs, text, "agent", agent.name);
        },
        isCancelled: () => agentCancelFlag,
      }
    );

    set({ agentRunning: false });
  },

  stopAgent: () => {
    agentCancelFlag = true;
    set({ agentRunning: false });
    get().pushToast({ kind: "warn", title: "Agent Stopped", detail: "In-flight plan cancelled safely." });
  },

  setCompareMode: (compareMode) => set({ compareMode }),

  acceptProposalHunk: async (proposalId, hunkId) => {
    const prop = get().proposals.find((p) => p.id === proposalId);
    const hunk = prop?.hunks.find((h) => h.id === hunkId);
    if (!prop || !hunk || hunk.status !== "pending") return;

    const updated = await get().dispatch(hunk.command, {
      actorKind: "agent",
      actorName: prop.agent_name,
      label: `${prop.agent_name}: ${hunk.title}`,
    });
    if (!updated) return;

    set((s) => {
      const nextProps = s.proposals
        .map((p) =>
          p.id !== proposalId
            ? p
            : { ...p, hunks: p.hunks.map((h) => (h.id === hunkId ? { ...h, status: "accepted" as const } : h)) }
        )
        .filter((p) => p.hunks.some((h) => h.status === "pending"));

      const hasPending = nextProps.length > 0;
      return {
        proposals: nextProps,
        collaborators: s.collaborators.map((c) =>
          c.id === prop.agent_id && !hasPending ? { ...c, status: "idle", status_detail: "Proposal accepted" } : c
        ),
      };
    });
    get().pushToast({ kind: "success", title: "Accepted Hunk", detail: hunk.title });
  },

  rejectProposalHunk: (proposalId, hunkId) => {
    set((s) => {
      const nextProps = s.proposals
        .map((p) =>
          p.id !== proposalId
            ? p
            : { ...p, hunks: p.hunks.map((h) => (h.id === hunkId ? { ...h, status: "rejected" as const } : h)) }
        )
        .filter((p) => p.hunks.some((h) => h.status === "pending"));
      return { proposals: nextProps };
    });
  },

  acceptAllProposalHunks: async (proposalId) => {
    const prop = get().proposals.find((p) => p.id === proposalId);
    if (!prop) return;
    const pending = prop.hunks.filter((h) => h.status === "pending");
    if (pending.length === 0) return;

    await get().dispatch(
      {
        type: "batch",
        label: `${prop.agent_name}: ${prop.title}`,
        commands: pending.map((h) => h.command),
      },
      {
        actorKind: "agent",
        actorName: prop.agent_name,
        label: `${prop.agent_name}: ${prop.title} (${pending.length} edits)`,
      }
    );

    set((s) => ({
      proposals: s.proposals.filter((p) => p.id !== proposalId),
      collaborators: s.collaborators.map((c) =>
        c.id === prop.agent_id ? { ...c, status: "idle", status_detail: "Proposal accepted" } : c
      ),
    }));
    get().pushToast({
      kind: "success",
      title: `Accepted "${prop.title}"`,
      detail: `${pending.length} edits applied as 1 undo step.`,
      action_label: "Undo",
      on_action: () => get().undo(),
    });
  },

  rejectProposal: (proposalId) => {
    const prop = get().proposals.find((p) => p.id === proposalId);
    set((s) => ({
      proposals: s.proposals.filter((p) => p.id !== proposalId),
      collaborators: s.collaborators.map((c) =>
        prop && c.id === prop.agent_id ? { ...c, status: "idle", status_detail: "Proposal dismissed" } : c
      ),
    }));
    get().pushToast({ kind: "info", title: "Proposal Rejected" });
  },

  addLock: (lock) => {
    const id = `lock-${Date.now().toString(36)}`;
    set((s) => ({ locks: [...s.locks, { ...lock, id }] }));
    get().pushToast({ kind: "info", title: "Agent Lock Added", detail: lock.reason });
  },

  removeLock: (lockId) => {
    set((s) => ({ locks: s.locks.filter((l) => l.id !== lockId) }));
  },

  addComment: (timeUs, text, authorKind = "human", authorName = "You", endUs) => {
    const clean = text.trim();
    if (!clean) return;
    const c: TimelineComment = {
      id: `cmt-${Date.now().toString(36)}`,
      time_us: Math.max(0, Math.round(timeUs)),
      end_us: endUs,
      author_name: authorName,
      author_kind: authorKind,
      text: clean,
      severity: authorKind === "agent" ? "flag" : "note",
      resolved: false,
      timestamp_ms: Date.now(),
      replies: [],
    };
    set((s) => ({ comments: [c, ...s.comments] }));
  },

  replyComment: (commentId, text) => {
    const clean = text.trim();
    if (!clean) return;
    set((s) => ({
      comments: s.comments.map((c) =>
        c.id !== commentId
          ? c
          : {
              ...c,
              replies: [
                ...c.replies,
                {
                  id: `rep-${Date.now().toString(36)}`,
                  author_name: "You",
                  author_kind: "human",
                  text: clean,
                  timestamp_ms: Date.now(),
                },
              ],
            }
      ),
    }));
  },

  toggleResolveComment: (commentId) => {
    set((s) => ({
      comments: s.comments.map((c) => (c.id === commentId ? { ...c, resolved: !c.resolved } : c)),
    }));
  },

  deleteTranscriptSegment: async (segmentId) => {
    const seg = get().transcript.find((t) => t.id === segmentId);
    if (!seg || seg.deleted) return;
    const proj = get().project;
    if (proj) {
      for (const track of proj.tracks) {
        const clip = track.clips.find((c) => c.id === seg.clip_id);
        if (clip && clip.duration_us > 1_200_000) {
          const cutDur = Math.min(clip.duration_us - 600_000, Math.max(300_000, seg.end_us - seg.start_us));
          await get().dispatch(
            {
              type: "trim_clip",
              clip_id: clip.id,
              new_start_us: clip.timeline_start_us,
              new_duration_us: clip.duration_us - cutDur,
              ripple: true,
            },
            { label: `Text-edit ripple cut (${(cutDur / 1e6).toFixed(1)}s)` }
          );
          break;
        }
      }
    }
    set((s) => ({
      transcript: s.transcript.map((t) => (t.id === segmentId ? { ...t, deleted: true } : t)),
    }));
    get().pushToast({ kind: "success", title: "Ripple Cut from Transcript", detail: "Video & audio tightened to match text edit." });
  },

  editTranscriptSegment: (segmentId, text) => {
    set((s) => ({
      transcript: s.transcript.map((t) => (t.id === segmentId ? { ...t, text } : t)),
    }));
  },

  pushToast: (toast) => {
    const id = `toast-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 5)}`;
    set((s) => ({ toasts: [...s.toasts.slice(-3), { ...toast, id }] }));
    window.setTimeout(() => {
      set((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) }));
    }, 4200);
  },

  dismissToast: (id) => set((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) })),
}));

import { invoke } from "@tauri-apps/api/core";
import { open, save } from "@tauri-apps/plugin-dialog";
import { create } from "zustand";
import { applyLocalCommand, executeCommandBus, isTauriRuntime, toRustCommand } from "../engine/commandBus";
import { clamp, createDemoProject, duration, id, sampleName, SECOND, trackEnd } from "../engine/demoProject";
import {
  browserPeaks,
  browserThumbs,
  chooseFiles,
  download,
  importFile,
  MEDIA_TYPES,
  releaseExcept,
  restoreSources,
  validateProject,
} from "../engine/media";
import peaks from "../engine/peaks.json";
import { archive } from "../engine/recent";
import { share } from "../engine/share";
import type {
  ActivityEntry,
  AudioLevels,
  Clip,
  EditInsertMode,
  EngineInfo,
  ExportJob,
  ExportOptions,
  ExportProgress,
  HardwareDriversReport,
  HistoryEntry,
  IngestProgressEvent,
  MediaAsset,
  PlaybackTick,
  Project,
  ToastItem,
  ToolId,
  TrackKind,
} from "../types";

export type Edit = Record<string, unknown>;
export type LibraryTab = "Media" | "Audio" | "Text" | "Captions" | "Transitions" | "Effects" | "Filters";
export type InspectorTab = "Video" | "Audio" | "Speed" | "Color" | "Text";
/** Panels that share the upper left group. */
export type UpperPanel = "source" | "controls" | "mixer" | "scopes";
export type Workspace = "editing" | "color" | "audio" | "effects" | "captions";
export interface HeldSource {
  assetId: string;
  inUs: number | null;
  outUs: number | null;
  timeUs: number;
}
/** One MCP tool call, reported by the editor after it finishes. */
export interface AgentCall {
  client: string;
  tool: string;
  time_ms: number;
  took_ms: number;
  ok: boolean;
}
export interface AgentView {
  workspace?: Workspace | null;
  select_clip_ids?: string[] | null;
  source_asset_id?: string | null;
  fit_timeline?: boolean;
}
export interface QueuedExport {
  job: {
    id: string;
    label: string;
    preset: string;
    output_path: string;
    encoder: string;
    status: ExportJob["status"];
    percent: number;
  };
  resolution: string;
  fps: number;
}
export type DialogName =
  | "new"
  | "export"
  | "assistant"
  | "agents"
  | "history"
  | "shortcuts"
  | "guide"
  | "settings"
  | "commands"
  | "sequence"
  | "multicam"
  | "deleteMedia"
  | "marker"
  | "review"
  | "open"
  | "confirm"
  | null;
export interface PendingEdit {
  id: string;
  client: string;
  summary: string;
  changes: string[];
  base_revision: number;
  preview: Project;
}
export interface AssistantInfo {
  automatic: boolean;
  pending: PendingEdit | null;
  last_request?: { client: string; time_ms: number };
  calls?: AgentCall[];
  mcp_path?: string;
  listening?: boolean;
  codex?: boolean;
  t3?: boolean;
  t3_choices?: { instance: string; model: string }[];
  generation?: boolean;
}
interface Snapshot {
  project: Project;
  label: string;
  actor: string;
}
export function findSelectedClip(project?: Project | null): Clip | null {
  const selected = project?.selected_clip_ids[0];
  if (!selected) return null;
  for (const track of project!.tracks) {
    const clip = track.clips.find((c) => c.id === selected);
    if (clip) return clip;
  }
  return null;
}
export interface StudioState {
  project: Project | null;
  liveClip: Clip | null;
  engineInfo: EngineInfo | null;
  hardwareDrivers: HardwareDriversReport | null;
  activity: ActivityEntry[];
  history: HistoryEntry[];
  snapshots: Snapshot[];
  undoIndex: number;
  toasts: ToastItem[];
  startupError: string;
  diskState: "saved" | "saving" | "failed";
  projectPath: string | null;
  exportJobs: ExportJob[];
  playheadUs: number;
  playing: boolean;
  rate: number;
  qualityDivisor: number;
  loopEnabled: boolean;
  frameSeq: number;
  levels: AudioLevels;
  masterGain: number;
  tool: ToolId;
  snapping: boolean;
  editMode: EditInsertMode;
  pxPerSec: number;
  scrollX: number;
  fit: boolean;
  tab: LibraryTab;
  inspector: InspectorTab;
  dialog: DialogName;
  focusedPanel: "library" | "inspector" | null;
  workspace: Workspace;
  upper: UpperPanel;
  /** Clip controls get their own column when the upper left group is busy. */
  controlsDocked: boolean;
  stats: { fps: number; dropped: number };
  agentCalls: AgentCall[];
  inspectorOpen: boolean;
  libraryOpen: boolean;
  /** The clip driving the Source monitor. Null while the sequence has the transport. */
  sourceAssetId: string | null;
  /** The last source, kept with its range so it can be picked up again. */
  heldSource: HeldSource | null;
  sourceInUs: number | null;
  sourceOutUs: number | null;
  sourceTimeUs: number;
  sourcePlaying: boolean;
  sourceControl: (time: number, play?: boolean) => void;
  waveforms: Record<string, number[]>;
  thumbnails: Record<string, string[]>;
  assistant: AssistantInfo;
  planning: string | null;
  comparisonOrigin: { time: number; fit: boolean; scrollX: number; pxPerSec: number } | null;
  compare: "after" | "before";
  audition: (mode: "after" | "before", fromStart?: boolean) => Promise<void>;
  inspectingPreview: boolean;
  ingestEvents: Record<string, IngestProgressEvent>;
  importing: boolean;
  editingMarker: string | null;
  removingAsset: string | null;
  busyAsset: string | null;
  hardwareModalOpen: boolean;
  clipboard: { clip: Clip; trackId: string; trackKind: TrackKind }[];
  init: () => Promise<void>;
  load: (p: Project, projectPath?: string | null, keepSession?: boolean) => Promise<void>;
  setProjectFromEvent: (p: Project) => void;
  refreshHistory: () => Promise<void>;
  refreshAssistant: () => Promise<void>;
  applyTick: (tick: PlaybackTick) => void;
  applyExportProgress: (progress: ExportProgress) => void;
  applyIngestProgress: (event: IngestProgressEvent) => void;
  select: (ids: string[]) => Promise<void>;
  dispatch: (command: Edit, meta?: { label?: string; actor?: string }) => Promise<Project | null>;
  undo: () => Promise<void>;
  redo: () => Promise<void>;
  jumpToHistory: (index: number) => Promise<void>;
  submit: (command: Edit, client: string, revision: number) => Promise<void>;
  resolve: (accept: boolean) => Promise<void>;
  setAutomatic: (value: boolean) => Promise<void>;
  importMedia: () => Promise<void>;
  importFolder: () => Promise<void>;
  importMediaPaths: (paths: string[]) => Promise<void>;
  importDroppedFiles: (files: FileList | File[]) => Promise<MediaAsset[]>;
  insert: (
    asset: MediaAsset,
    opts?: { track?: string; at?: number; start?: number; length?: number; ripple?: boolean },
  ) => Promise<void>;
  openInSource: (assetId: string | null) => void;
  relinkAsset: (assetId: string) => Promise<void>;
  saveProject: (as?: boolean) => Promise<void>;
  openProject: () => Promise<void>;
  generateProxy: (assetId: string) => Promise<void>;
  transcribeAsset: (assetId: string) => Promise<void>;
  prepareAssets: () => void;
  seek: (time: number) => Promise<void>;
  stepFrames: (delta: number) => Promise<void>;
  play: () => Promise<void>;
  pause: () => Promise<void>;
  togglePlay: () => Promise<void>;
  shuttle: (rate: number) => Promise<void>;
  setLoop: (enabled: boolean) => Promise<void>;
  setQuality: (divisor: number) => Promise<void>;
  setMasterGain: (value: number) => Promise<void>;
  setTool: (tool: ToolId) => void;
  setTab: (tab: LibraryTab) => void;
  setWorkspace: (workspace: Workspace) => void;
  showPanel: (upper: UpperPanel) => void;
  recordAgentCall: (call: AgentCall) => void;
  applyAgentView: (view: AgentView) => void;
  adoptExport: (queued: QueuedExport) => void;
  yieldSource: () => void;
  setDialog: (name: DialogName) => void;
  setHardwareModalOpen: (open: boolean) => void;
  refreshHardwareDrivers: () => Promise<void>;
  applyGpuDriver: (name: string | null, hwDecoder: string) => Promise<void>;
  applyAudioDriver: (name: string | null, sampleRate: number, bufferFrames: number) => Promise<void>;
  exportShotcutMlt: () => Promise<void>;
  enqueueExport: (
    preset: string,
    filename: string,
    resolution: string,
    fps: number,
    estSizeMb: number,
    options?: ExportOptions,
    outputPath?: string,
  ) => Promise<void>;
  cancelExport: (jobId: string) => Promise<void>;
  pushToast: (toast: Omit<ToastItem, "id">) => void;
  dismissToast: (id: string) => void;
  error: (title: string, reason: unknown) => void;
}

const desktop = isTauriRuntime();
const initialWaves = Object.fromEntries(
  Object.entries(peaks).map(([key, list]) => [key, list.map((n) => n / 100)]),
);
const activeLoads = new Set<string>();
const cancellation = new Map<string, AbortController>();
let animation = 0;
let boot: Promise<void> | undefined;
let saveTimer = 0;
let queue = Promise.resolve();
let latestSelection: string[] = [];
const recoveryKey = "refilm.workspace.2";
export const workspaces: Record<Workspace, Partial<StudioState>> = {
  editing: { upper: "controls", controlsDocked: false, tab: "Media" },
  color: { upper: "scopes", controlsDocked: true, tab: "Filters", inspector: "Color" },
  audio: { upper: "mixer", controlsDocked: true, tab: "Audio", inspector: "Audio" },
  effects: { upper: "controls", controlsDocked: false, tab: "Effects", inspector: "Video" },
  captions: { upper: "controls", controlsDocked: false, tab: "Captions", inspector: "Text" },
};
/** Give the transport back to the sequence and remember where the source was. */
const release = (s: StudioState) => ({
  sourceAssetId: null,
  sourceInUs: null,
  sourceOutUs: null,
  sourceTimeUs: 0,
  sourcePlaying: false,
  heldSource: s.sourceAssetId
    ? { assetId: s.sourceAssetId, inUs: s.sourceInUs, outUs: s.sourceOutUs, timeUs: s.sourceTimeUs }
    : s.heldSource,
});
const historyList = (snapshots: Snapshot[], current: number) =>
  snapshots.map((s, i) => ({
    index: i,
    label: s.label,
    revision: s.project.revision,
    current: i === current,
    actor_name: s.actor,
  }));
export function flushRecovery() {
  if (!saveTimer) return;
  window.clearTimeout(saveTimer);
  saveTimer = 0;
  const { project, projectPath, playheadUs, comparisonOrigin } = useStudioStore.getState();
  if (!project) return;
  try {
    localStorage.setItem(
      recoveryKey,
      JSON.stringify({
        project: { ...project, playhead_us: comparisonOrigin?.time ?? playheadUs },
        projectPath,
      }),
    );
    useStudioStore.setState({ diskState: "saved" });
  } catch {
    useStudioStore.setState({ diskState: "failed" });
  }
}

function remember(projectPath: string | null) {
  window.clearTimeout(saveTimer);
  useStudioStore.setState({ diskState: "saving", projectPath });
  saveTimer = window.setTimeout(flushRecovery, desktop ? 1500 : 180);
}
export const useStudioStore = create<StudioState>((set, get) => ({
  liveClip: null,
  project: null,
  engineInfo: null,
  hardwareDrivers: null,
  activity: [],
  history: [],
  snapshots: [],
  undoIndex: 0,
  toasts: [],
  projectPath: null,
  diskState: "saved",
  startupError: "",
  exportJobs: [],
  playheadUs: 0,
  playing: false,
  rate: 0,
  qualityDivisor: 2,
  loopEnabled: false,
  frameSeq: 0,
  levels: { master_left_db: -60, master_right_db: -60, track_peaks_db: {} },
  masterGain: 1,
  tool: "select",
  snapping: true,
  editMode: "insert",
  pxPerSec: 42,
  scrollX: 0,
  fit: true,
  tab: "Media",
  inspector: "Video",
  dialog: null,
  focusedPanel: null,
  workspace: "editing",
  upper: "controls",
  controlsDocked: false,
  stats: { fps: 0, dropped: 0 },
  agentCalls: [],
  inspectorOpen: true,
  libraryOpen: true,
  sourceAssetId: null,
  heldSource: null,
  sourceInUs: null,
  sourceOutUs: null,
  sourceTimeUs: 0,
  sourcePlaying: false,
  waveforms: initialWaves,
  thumbnails: {},
  planning: null,
  comparisonOrigin: null,
  assistant: { automatic: false, pending: null },
  compare: "after",
  inspectingPreview: false,
  ingestEvents: {},
  importing: false,
  editingMarker: null,
  removingAsset: null,
  busyAsset: null,
  hardwareModalOpen: false,
  clipboard: [],
  init: async () => {
    return (boot ??= (async () => {
      try {
        let recovered: { project: Project; projectPath: string | null } | undefined;
        try {
          const cached = localStorage.getItem(recoveryKey);
          if (cached) {
            const value = JSON.parse(cached);
            recovered = { project: validateProject(value.project), projectPath: value.projectPath };
          }
        } catch {
          get().pushToast({ kind: "warn", title: "The last session could not be restored." });
        }
        let keepSession = false;
        if (desktop) {
          const current = await invoke<Project>("get_project");
          keepSession = !!(current.revision || current.assets.length || current.id === recovered?.project.id);
          if (keepSession)
            recovered = {
              project: current,
              projectPath: recovered?.project.id === current.id ? recovered.projectPath : null,
            };
          void invoke<EngineInfo>("get_engine_info")
            .then((engineInfo) => set({ engineInfo }))
            .catch(() => {});
        }
        await get().load(recovered?.project ?? createDemoProject(), recovered?.projectPath, keepSession);
      } catch (e) {
        set({ startupError: String(e) });
        boot = undefined;
      }
    })());
  },
  load: async (p, projectPath = null, keepSession = false) => {
    await queue;
    const current = get();
    if (current.project) {
      try {
        await archive({ ...current.project, playhead_us: current.playheadUs }, current.projectPath);
      } catch {
        if (!window.confirm("There is no space for a recovery copy. Continue and close the current project?"))
          return;
      }
    }
    cancelAnimationFrame(animation);
    if (desktop) {
      if (!keepSession) p = await invoke<Project>("replace_project", { project: p });
    } else {
      await restoreSources(p);
      releaseExcept(p);
    }
    const snapshots = [{ project: p, label: "Opened " + p.name, actor: "You" }];
    set({
      project: p,
      projectPath,
      playheadUs: p.playhead_us,
      playing: false,
      rate: 0,
      snapshots,
      undoIndex: 0,
      history: historyList(snapshots, 0),
      activity: [],
      fit: true,
      scrollX: 0,
      tab: "Media",
      tool: "select",
      inspector: "Video",
      upper: current.upper === "source" ? "controls" : current.upper,
      focusedPanel: null,
      dialog: null,
      sourceAssetId: null,
      heldSource: null,
      sourcePlaying: false,
      waveforms: initialWaves,
      thumbnails: {},
      ingestEvents: {},
      inspectingPreview: false,
      comparisonOrigin: null,
      assistant: { automatic: false, pending: null },
      startupError: "",
    });
    get().prepareAssets();
    remember(projectPath);
    void get().refreshAssistant();
    void get().refreshHistory();
  },
  setProjectFromEvent: (p) => {
    const st = get();
    if (st.project?.id === p.id && p.revision < st.project.revision) return;
    if (st.inspectingPreview && st.assistant.pending?.base_revision !== p.revision)
      set({ inspectingPreview: false, comparisonOrigin: null });
    const selectionOnly = st.project?.id === p.id && st.project.revision === p.revision;
    if (st.sourceAssetId && !selectionOnly) set(release(st));
    set({
      project: st.project?.id === p.id ? share(st.project, p) : p,
      playheadUs: st.playing ? st.playheadUs : p.playhead_us,
    });
    if (!selectionOnly) {
      remember(st.project?.id === p.id ? st.projectPath : null);
      get().prepareAssets();
      void get().refreshHistory();
    }
  },
  applyTick: (tick) => {
    const sourceId = get().sourceAssetId;
    if (tick.project_id !== (sourceId ? "source:" + sourceId : get().project?.id)) return;
    if (sourceId)
      set({
        sourceTimeUs: tick.time_us,
        sourcePlaying: tick.playing,
        frameSeq: tick.frame_seq,
        levels: tick.levels,
      });
    else {
      const { stats } = get();
      const fps = Math.round(tick.fps);
      set({
        playheadUs: tick.time_us,
        playing: tick.playing,
        rate: tick.rate,
        qualityDivisor: tick.quality_divisor,
        loopEnabled: tick.loop_enabled,
        frameSeq: tick.frame_seq,
        levels: tick.levels,
        stats:
          stats.fps === fps && stats.dropped === tick.dropped_frames
            ? stats
            : { fps, dropped: tick.dropped_frames },
      });
    }
  },
  applyIngestProgress: (ev) =>
    set((s) => ({ ingestEvents: { ...s.ingestEvents, [ev.asset_id + ev.stage]: ev } })),
  refreshHistory: async () => {
    if (!desktop) return;
    const history = await invoke<HistoryEntry[]>("get_history");
    set({ history, undoIndex: history.findIndex((h) => h.current) });
  },
  refreshAssistant: async () => {
    if (!desktop) return;
    const assistant = await invoke<AssistantInfo>("get_assistant").catch(() => null);
    if (assistant) {
      if (
        assistant.pending &&
        assistant.pending.id !== get().assistant.pending?.id &&
        get().dialog !== "assistant" &&
        get().dialog !== "review"
      ) {
        get().pushToast({
          kind: "agent",
          title: "A cut is ready for review",
          detail: assistant.pending.summary,
          action_label: "Review",
          on_action: () => get().setDialog("review"),
        });
      }
      set({ assistant, agentCalls: assistant.calls ?? get().agentCalls });
    }
  },
  select: async (ids) => {
    get().openInSource(null);
    const before = get().project;
    const same = before?.selected_clip_ids;
    if (same?.length === ids.length && ids.every((id, i) => id === same[i])) return;
    if (desktop && before) {
      // The engine only needs to hear about a selection. Drawing it can start now.
      set({ project: { ...before, selected_clip_ids: ids } });
      latestSelection = ids;
      queue = queue
        .then(() => invoke<void>("select_clips", { clipIds: ids }))
        .then(() => {
          // An edit that was already running returns with the older selection.
          const p = get().project;
          if (p && latestSelection === ids && p.selected_clip_ids !== ids)
            set({ project: { ...p, selected_clip_ids: ids } });
        })
        .catch((e) => get().error("Could not select", e));
    } else await get().dispatch({ type: "select_clips", clip_ids: ids });
    const p = get().project,
      clip = findSelectedClip(p);
    if (clip) {
      const track = p?.tracks.find((t) => t.clips.includes(clip));
      set({
        inspector:
          clip.text != null
            ? "Text"
            : track?.kind === "audio"
              ? "Audio"
              : get().inspector === "Text"
                ? "Video"
                : get().inspector,
      });
    }
  },
  dispatch: (command, meta = {}) => {
    // Read from the latest snapshot once previous commands have settled.
    // This also serializes an input change followed immediately by a split.
    const task = queue
      .then(async () => {
        const s = get();
        if (!s.project) return null;
        if (s.inspectingPreview) {
          s.error("Finish comparing first", "Apply or dismiss the proposed edit to resume editing.");
          return null;
        }
        const current = { ...s.project, playhead_us: s.playheadUs };
        const result = await executeCommandBus(current, command, [], meta.actor ? "agent" : "human");
        if (!result.ok || !result.project) {
          s.error("Could not edit", result.error?.message ?? result.summary);
          return null;
        }
        if (desktop) {
          get().setProjectFromEvent(result.project);
          return get().project;
        }
        const project = share(current, result.project);
        if (project.revision === current.revision) {
          set({ project });
          return project;
        }
        const snapshots = s.snapshots.slice(0, s.undoIndex + 1);
        snapshots[s.undoIndex] = { ...snapshots[s.undoIndex], project: current };
        snapshots.push({ project, label: meta.label ?? result.summary, actor: meta.actor ?? "You" });
        if (snapshots.length > 100) snapshots.shift();
        const undoIndex = snapshots.length - 1;
        set({
          project,
          undoIndex,
          snapshots,
          history: historyList(snapshots, undoIndex),
          playheadUs: Math.min(get().playheadUs, duration(project) || get().playheadUs),
        });
        remember(s.projectPath);
        if (project.assets.length !== current.assets.length) get().prepareAssets();
        return project;
      })
      .catch((e) => {
        get().error("Edit failed", e);
        return null;
      });
    queue = task.then(() => {
      if (get().liveClip) set({ liveClip: null });
    });
    return task;
  },
  undo: async () => {
    await queue;
    await get().jumpToHistory(get().undoIndex - 1);
  },
  redo: async () => {
    await queue;
    await get().jumpToHistory(get().undoIndex + 1);
  },
  jumpToHistory: async (index) => {
    const s = get();
    if (s.inspectingPreview || index < 0 || index >= s.history.length || index === s.undoIndex) return;
    await s.pause();
    if (desktop) {
      try {
        get().setProjectFromEvent(await invoke<Project>("jump_to_history", { index }));
      } catch (e) {
        s.error("History unavailable", e);
      }
      return;
    }
    const project = { ...s.snapshots[index].project, revision: (s.project?.revision ?? 0) + 1 };
    set({
      project,
      undoIndex: index,
      playheadUs: project.playhead_us,
      history: historyList(s.snapshots, index),
      ...release(s),
    });
    remember(s.projectPath);
    get().prepareAssets();
  },
  submit: async (command, client, revision) => {
    await queue;
    const s = get(),
      p = s.project;
    if (!p || p.revision !== revision) throw new Error("The cut changed. Request a fresh edit.");
    if (s.assistant.pending) throw new Error("Review the pending edit first.");
    if (desktop) {
      const translated = toRustCommand(p, command);
      if (!translated) throw new Error("Cannot translate this edit.");
      await invoke("submit_edit", { command: translated, client, revision, projectId: p.id });
      await get().refreshAssistant();
    } else if (s.assistant.automatic) {
      if (!(await s.dispatch(command, { actor: client }))) return;
    } else {
      const draft = applyLocalCommand(p, command, [], "agent");
      if (!draft.project) throw new Error(draft.error?.message ?? draft.summary);
      const changes = (Array.isArray(command.commands) ? command.commands : [command]).map((c) =>
        String(c.type).replaceAll("_", " "),
      );
      set({
        assistant: {
          ...s.assistant,
          pending: {
            id: id("draft"),
            client,
            summary: draft.summary,
            changes,
            base_revision: revision,
            preview: draft.project,
          },
        },
      });
    }
    if (get().assistant.pending) {
      if (get().dialog === "assistant") get().setDialog("review");
    } else {
      if (get().dialog === "assistant") get().setDialog(null);
      s.pushToast({
        kind: "success",
        title: "Applied " + String(command.label ?? "edit"),
        action_label: "Undo",
        on_action: () => s.undo(),
      });
    }
  },
  audition: async (mode, fromStart = false) => {
    const s = get(),
      draft = s.assistant.pending;
    if (!draft || !s.project) return;
    if (s.playing || s.sourcePlaying) await s.pause();
    const comparisonOrigin = s.comparisonOrigin ?? {
      time: get().playheadUs,
      fit: s.fit,
      scrollX: s.scrollX,
      pxPerSec: s.pxPerSec,
    };
    const project = mode === "after" ? draft.preview : s.project;
    const time = fromStart ? 0 : Math.min(get().playheadUs, duration(project));
    try {
      const extra =
        mode === "after"
          ? draft.preview.assets.find((a) => !s.project!.assets.some((b) => a.id === b.id))
          : undefined;
      const watch = extra && !draft.preview.tracks.some((t) => t.clips.some((c) => c.asset_id === extra.id));
      if (desktop && !watch)
        await invoke("audition_edit", { id: mode === "after" ? draft.id : null, timeUs: time });
      set({
        playheadUs: time,
        comparisonOrigin,
        inspectingPreview: true,
        compare: mode,
        dialog: null,
        fit: true,
        scrollX: 0,
        ...release(get()),
      });
      if (watch) s.openInSource(extra.id);
    } catch (e) {
      s.error("Cannot preview edit", e);
    }
  },
  resolve: async (accept) => {
    const s = get(),
      draft = s.assistant.pending;
    if (!draft || !s.project) return;
    if (accept && draft.base_revision !== s.project.revision) {
      s.error("Preview out of date", "Dismiss this edit and request a new one.");
      return;
    }
    await s.pause();
    const original = s.comparisonOrigin?.time ?? get().playheadUs;
    if (desktop) {
      try {
        get().setProjectFromEvent(await invoke<Project>("resolve_edit", { id: draft.id, accept }));
        await get().refreshAssistant();
      } catch (e) {
        s.error("Cannot resolve this edit", e);
        return;
      }
    } else if (accept) {
      const remaining = new Set(draft.preview.tracks.flatMap((t) => t.clips.map((c) => c.id)));
      const project = {
        ...draft.preview,
        selected_clip_ids: s.project.selected_clip_ids.filter((id) => remaining.has(id)),
        playhead_us: Math.min(original, duration(draft.preview)),
      };
      const snapshots = s.snapshots.slice(Math.max(0, s.undoIndex - 98), s.undoIndex + 1);
      snapshots[snapshots.length - 1] = {
        ...snapshots[snapshots.length - 1],
        project: { ...s.project, playhead_us: original },
      };
      snapshots.push({ project, label: draft.summary, actor: draft.client });
      const undoIndex = snapshots.length - 1;
      set({
        project,
        playheadUs: project.playhead_us,
        snapshots,
        history: historyList(snapshots, undoIndex),
        undoIndex,
      });
      remember(s.projectPath);
      get().prepareAssets();
    } else set({ playheadUs: Math.min(original, duration(s.project)) });
    const view = s.comparisonOrigin;
    if (!accept && view) set({ fit: view.fit, pxPerSec: view.pxPerSec, scrollX: view.scrollX });
    set({
      comparisonOrigin: null,
      assistant: { ...get().assistant, pending: null },
      dialog: null,
      inspectingPreview: false,
      ...release(get()),
    });
    if (accept)
      s.pushToast({
        kind: "success",
        title: "Applied " + draft.summary,
        action_label: "Undo",
        on_action: () => s.undo(),
      });
  },
  setAutomatic: async (automatic) => {
    if (get().planning) throw new Error("Wait for your current request to finish.");
    if (get().assistant.pending) throw new Error("Review the pending edit first.");
    if (desktop) await invoke("set_automatic", { automatic });
    set((s) => ({ assistant: { ...s.assistant, automatic } }));
  },
  importMedia: async () => {
    if (desktop) {
      const paths = await open({
        multiple: true,
        filters: [
          {
            name: "Media",
            extensions: [
              "mp4",
              "mov",
              "mkv",
              "webm",
              "avi",
              "m4v",
              "mxf",
              "mts",
              "mp3",
              "wav",
              "flac",
              "aac",
              "ogg",
              "m4a",
              "png",
              "jpg",
              "jpeg",
              "webp",
              "bmp",
              "tiff",
            ],
          },
        ],
      });
      if (paths) await get().importMediaPaths(Array.isArray(paths) ? paths : [paths]);
    } else await get().importDroppedFiles(await chooseFiles(MEDIA_TYPES, true));
  },
  importFolder: async () => {
    if (desktop) {
      const dir = await open({ directory: true });
      if (typeof dir === "string") await get().importMediaPaths([dir]);
    } else await get().importDroppedFiles(await chooseFiles(MEDIA_TYPES, true, true));
  },
  importMediaPaths: async (paths) => {
    if (!desktop || !paths.length) return;
    set({ importing: true, tab: "Media" });
    try {
      const p = await invoke<Project>("import_media_paths", {
        paths,
        autoProxies: true,
        autoScenes: false,
        autoTranscribe: false,
      });
      get().setProjectFromEvent(p);
      get().pushToast({ kind: "success", title: "Media imported" });
    } catch (e) {
      get().error("Import failed", e);
    } finally {
      set({ importing: false });
    }
  },
  importDroppedFiles: async (files) => {
    if (!files.length || desktop) return [];
    const projectId = get().project?.id;
    const assets: MediaAsset[] = [];
    set({ importing: true, tab: "Media" });
    let stored = true;
    try {
      for (const f of Array.from(files)) {
        try {
          assets.push(
            await importFile(f, () => {
              stored = false;
            }),
          );
        } catch (e) {
          get().error("Could not import " + f.name, e);
        }
      }
      if (projectId !== get().project?.id) return [];
      if (assets.length) {
        const label = "Imported " + assets.length + (assets.length === 1 ? " file" : " files");
        await get().dispatch({
          type: "batch",
          label,
          commands: assets.map((asset) => ({ type: "import_media", asset })),
        });
        get().pushToast({
          kind: stored ? "success" : "warn",
          title: label,
          detail: stored
            ? "Drag to the timeline or use the + button."
            : "Storage full. Relink these files when you reopen.",
        });
      }
      return assets;
    } finally {
      set({ importing: false });
    }
  },
  insert: async (a, opts = {}) => {
    const s = get(),
      p = s.project;
    if (!p) return;
    const kind = a.kind === "audio" ? "audio" : "video";
    const open = p.tracks.filter((t) => t.kind === kind && !t.locked);
    const t = opts.track
      ? p.tracks.find((t) => t.id === opts.track)
      : (open.find((t) => t.targeted) ?? open[0]);
    if (
      !t ||
      t.kind === "subtitle" ||
      (t.kind === "video" && a.kind === "audio") ||
      (t.kind === "audio" && !a.has_audio)
    ) {
      s.error(
        "No compatible track",
        "Choose an unlocked " + (a.kind === "audio" ? "audio" : "video") + " track.",
      );
      return;
    }
    const at = opts.at ?? trackEnd(t);
    const start = opts.start ?? 0;
    const out = await s.dispatch({
      type: "insert_clip",
      asset_id: a.id,
      track_id: t.id,
      timeline_start_us: at,
      source_in_us: start,
      duration_us: opts.length ?? a.duration_us - start,
      ripple: opts.ripple ?? s.editMode !== "overwrite",
    });
    const added = out?.tracks
      .find((tr) => tr.id === t.id)
      ?.clips.find((c) => c.timeline_start_us === at && c.asset_id === a.id);
    if (added) {
      await s.select([added.id]);
      await s.seek(at);
    }
  },
  openInSource: (sourceAssetId) => {
    const s = get();
    if (sourceAssetId)
      set({
        upper: "source",
        inspectorOpen: true,
        focusedPanel: s.focusedPanel ? "inspector" : null,
      });
    if (sourceAssetId === s.sourceAssetId) return;
    if (sourceAssetId && s.playing) void s.pause();
    const held = release(s);
    const back = held.heldSource?.assetId === sourceAssetId ? held.heldSource : null;
    set({
      ...held,
      sourceAssetId,
      sourceInUs: back?.inUs ?? null,
      sourceOutUs: back?.outUs ?? null,
      sourceTimeUs: back?.timeUs ?? 0,
    });
    if (desktop) {
      const change = sourceAssetId
        ? invoke("monitor_source", { assetId: sourceAssetId }).then(() =>
            back?.timeUs ? invoke("playback_seek", { timeUs: back.timeUs, previewOnly: true }) : undefined,
          )
        : invoke("audition_edit", {
            id: s.inspectingPreview && s.compare === "after" ? (s.assistant.pending?.id ?? null) : null,
            timeUs: s.playheadUs,
          });
      void change.catch((e) => {
        if (get().sourceAssetId === sourceAssetId) set({ sourceAssetId: null });
        s.error("Source unavailable", e);
      });
    }
  },
  sourceControl: (time, play = get().sourcePlaying) => {
    const s = get();
    const a = toolProject(s)?.assets.find((a) => a.id === s.sourceAssetId);
    if (!a) return;
    const sourceTimeUs = clamp(Math.round(time), 0, a.duration_us);
    set({ sourceTimeUs, sourcePlaying: play });
    if (desktop) {
      if (!play && s.sourcePlaying) void invoke("playback_pause", { previewOnly: true });
      if (sourceTimeUs !== s.sourceTimeUs)
        void invoke("playback_seek", { timeUs: sourceTimeUs, previewOnly: true });
      if (play && !s.sourcePlaying) void invoke("playback_shuttle", { rate: 1 });
    }
  },
  prepareAssets: () => {
    const s = get(),
      p = s.project;
    if (!p) return;
    for (const a of p.assets) {
      if (sampleName(a) || a.offline || activeLoads.has(a.id)) continue;
      if (activeLoads.size >= 2) break;
      let type: "waveforms" | "thumbnails";
      if (a.kind !== "audio" && !s.thumbnails[a.id]) type = "thumbnails";
      else if (a.has_audio && !s.waveforms[a.id]) type = "waveforms";
      else continue;
      activeLoads.add(a.id);
      const work =
        type === "thumbnails"
          ? desktop
            ? invoke<string[]>("get_asset_thumbnails", { assetId: a.id, count: a.kind === "image" ? 1 : 8 })
            : browserThumbs(a)
          : desktop
            ? invoke<number[]>("get_waveform_peaks", { assetId: a.id, buckets: 2000 })
            : browserPeaks(a);
      work
        .catch(() => [])
        .then((data) => {
          if (get().project?.assets.some((item) => item.id === a.id && item.path === a.path)) {
            set((state) => ({ [type]: { ...state[type], [a.id]: data } }));
          }
        })
        .finally(() => {
          activeLoads.delete(a.id);
          get().prepareAssets();
        });
    }
  },
  relinkAsset: async (assetId) => {
    try {
      if (desktop) {
        const path = await open();
        if (typeof path !== "string") return;
        await get().dispatch({ type: "relink_media", asset_id: assetId, new_path: path });
      } else {
        const file = (await chooseFiles(MEDIA_TYPES))[0];
        if (!file) return;
        const asset = await importFile(file, () =>
          get().error("Storage full", "Relink this file next session."),
        );
        const old = get().project?.assets.find((a) => a.id === assetId);
        if (old && old.kind !== asset.kind) throw new Error("Choose a file of the same media type.");
        await get().dispatch({ type: "import_media", asset: { ...asset, id: assetId } });
      }
      const thumbnails = { ...get().thumbnails },
        waveforms = { ...get().waveforms };
      delete thumbnails[assetId];
      delete waveforms[assetId];
      set({ thumbnails, waveforms });
      get().prepareAssets();
    } catch (e) {
      get().error("Could not relink media", e);
    }
  },
  transcribeAsset: async (assetId) => {
    set({ busyAsset: assetId });
    try {
      const updated = await invoke<Project>("transcribe_asset", { assetId, modelPath: null });
      get().setProjectFromEvent(updated);
      get().pushToast({ kind: "success", title: "Transcript ready" });
    } catch (e) {
      get().error("Transcription unavailable", e);
    } finally {
      set({ busyAsset: null });
    }
  },
  generateProxy: async (assetId) => {
    set({ busyAsset: assetId });
    try {
      const p = await invoke<Project>("generate_asset_proxy", { assetId });
      get().setProjectFromEvent(p);
      get().pushToast({ kind: "success", title: "Proxy ready" });
    } catch (e) {
      get().error("Proxy creation failed", e);
    } finally {
      set({ busyAsset: null });
    }
  },
  saveProject: async (as = false) => {
    await queue;
    const s = get(),
      p = s.project;
    if (!p) return;
    try {
      const name = p.name + ".refilm";
      if (desktop) {
        const path =
          (!as && s.projectPath) ||
          (await save({ defaultPath: name, filters: [{ name: "ReFilm project", extensions: ["refilm"] }] }));
        if (!path) return;
        await invoke("save_project_file", { path });
        set({ projectPath: path });
        remember(path);
      } else
        download(
          new Blob([JSON.stringify({ ...p, playhead_us: s.playheadUs })], { type: "application/json" }),
          name,
        );
      get().pushToast({
        kind: "success",
        title: desktop ? "Project saved" : "Project downloaded",
        detail: desktop ? undefined : "Media stays on this device.",
      });
    } catch (e) {
      get().error("Save failed", e);
    }
  },
  openProject: async () => {
    try {
      if (desktop) {
        const path = await open({ filters: [{ name: "ReFilm project", extensions: ["refilm", "json"] }] });
        if (typeof path !== "string") return;
        const project = await invoke<Project>("read_project_file", { path });
        await get().load(project, path);
      } else {
        const file = (await chooseFiles(".refilm,.json"))[0];
        if (!file) return;
        await get().load(validateProject(JSON.parse(await file.text())));
      }
    } catch (e) {
      get().error("Open failed", e);
    }
  },
  seek: async (time) => {
    const s = get();
    if (s.sourceAssetId) s.openInSource(null);
    const playheadUs = clamp(Math.round(time), 0, duration(toolProject(s)));
    set({ playheadUs });
    if (desktop) await invoke("playback_seek", { timeUs: playheadUs, previewOnly: s.inspectingPreview });
  },
  stepFrames: async (delta) => {
    const s = get(),
      fps = toolProject(s)?.settings.fps ?? 24;
    await s.pause();
    await s.seek(
      clamp(
        ((Math.round((get().playheadUs * fps) / SECOND) + delta) * SECOND) / fps,
        0,
        duration(toolProject(get())),
      ),
    );
  },
  play: async () => get().shuttle(1),
  togglePlay: async () => (get().playing ? get().pause() : get().play()),
  pause: async () => {
    cancelAnimationFrame(animation);
    set({ playing: false, rate: 0 });
    if (desktop) {
      const previewOnly = get().inspectingPreview || !!get().sourceAssetId;
      const playheadUs = await invoke<number>("playback_pause", { previewOnly });
      if (!get().sourceAssetId) set({ playheadUs });
      else set({ sourcePlaying: false });
    }
  },
  shuttle: async (rate) => {
    const s = get(),
      d = duration(toolProject(s));
    if (!d || !rate) return s.pause();
    s.openInSource(null);
    if (rate > 0 && s.playheadUs >= d - 1) await s.seek(s.loopEnabled ? (s.project?.in_point_us ?? 0) : 0);
    if (rate < 0 && s.playheadUs <= 0) await s.seek(d);
    set({ playing: true, rate });
    if (desktop) {
      await invoke("playback_shuttle", { rate });
      return;
    }
    cancelAnimationFrame(animation);
    let before = performance.now();
    const tick = (now: number) => {
      const state = get();
      if (!state.playing) return;
      const p = toolProject(state)!,
        max = duration(p);
      const to = state.loopEnabled ? Math.min(max, p.out_point_us ?? max) : max;
      const from = state.loopEnabled ? (p.in_point_us ?? 0) : 0;
      let time = state.playheadUs + Math.round((now - before) * 1000 * state.rate);
      before = now;
      if ((rate > 0 && time >= to) || (rate < 0 && time <= from)) {
        if (state.loopEnabled && to > from) time = rate > 0 ? from : to - 1;
        else {
          set({ playheadUs: rate > 0 ? max : 0, playing: false, rate: 0 });
          return;
        }
      }
      set({ playheadUs: time, frameSeq: state.frameSeq + 1 });
      animation = requestAnimationFrame(tick);
    };
    animation = requestAnimationFrame(tick);
  },
  setTool: (tool) => set({ tool }),
  setTab: (tab) => set({ tab, libraryOpen: true, focusedPanel: "library" }),
  setWorkspace: (workspace) => {
    get().openInSource(null);
    set({ ...workspaces[workspace], workspace, libraryOpen: true, inspectorOpen: true, focusedPanel: null });
  },
  showPanel: (upper) => {
    const s = get();
    if (upper === "source" && s.heldSource) s.openInSource(s.heldSource.assetId);
    else if (upper !== "source") s.openInSource(null);
    set({ upper, inspectorOpen: true, focusedPanel: "inspector" });
  },
  recordAgentCall: (call) =>
    set((s) => ({
      agentCalls: [...s.agentCalls.slice(-59), call],
      assistant: { ...s.assistant, last_request: { client: call.client, time_ms: call.time_ms } },
    })),
  applyAgentView: (view) => {
    const s = get();
    if (view.workspace) s.setWorkspace(view.workspace);
    if (view.source_asset_id) s.openInSource(view.source_asset_id);
    if (view.select_clip_ids)
      // The engine already holds this selection. Mirror it here.
      set((s) => ({
        project: s.project && { ...s.project, selected_clip_ids: view.select_clip_ids! },
      }));
    if (view.fit_timeline) set({ fit: true, scrollX: 0 });
  },
  yieldSource: () => {
    if (get().sourceAssetId) set(release(get()));
  },
  adoptExport: ({ job, resolution, fps }) => {
    set((s) => {
      const known = s.exportJobs.find((j) => j.id === job.id);
      const entry: ExportJob = {
        id: job.id,
        preset: job.preset,
        filename: job.label,
        output_path: job.output_path,
        resolution,
        fps,
        encoder: job.encoder,
        est_size_mb: 0,
        progress: known?.progress ?? Math.round(job.percent),
        status: known?.status ?? job.status,
      };
      return { exportJobs: [entry, ...s.exportJobs.filter((j) => j.id !== job.id)] };
    });
    get().pushToast({ kind: "agent", title: "A connected app started an export", detail: job.output_path });
  },
  setDialog: (dialog) => {
    if (dialog && (get().playing || get().sourcePlaying)) void get().pause();
    set({ dialog, sourcePlaying: false });
  },
  setHardwareModalOpen: (hardwareModalOpen) => {
    set({ hardwareModalOpen });
    if (hardwareModalOpen) void get().refreshHardwareDrivers();
  },
  refreshHardwareDrivers: async () => {
    if (!desktop) return;
    try {
      const [report, info] = await Promise.all([
        invoke<HardwareDriversReport>("get_hardware_drivers"),
        invoke<EngineInfo>("get_engine_info"),
      ]);
      set({ hardwareDrivers: report, engineInfo: { ...info, runtime_mode: "tauri" } });
    } catch {
      // ignore
    }
  },

  applyGpuDriver: async (adapterName, hwDecoder) => {
    if (!isTauriRuntime()) {
      get().pushToast({
        kind: "info",
        title: "Desktop Mode Required",
        detail: "GPU adapter switching runs in the native Tauri desktop app.",
      });
      return;
    }
    try {
      await invoke("set_gpu_driver", { adapterName, hwDecoder });
      await get().refreshHardwareDrivers();
      get().pushToast({
        kind: "success",
        title: "Graphics Driver Updated",
        detail: `${adapterName ?? "Auto GPU"} · HW Decode: ${hwDecoder.toUpperCase()}`,
      });
    } catch (e) {
      get().pushToast({ kind: "error", title: "GPU Switch Failed", detail: String(e) });
    }
  },

  applyAudioDriver: async (deviceName, sampleRate, bufferFrames) => {
    if (!isTauriRuntime()) {
      get().pushToast({
        kind: "info",
        title: "Desktop Mode Required",
        detail: "PipeWire/ALSA audio device switching runs in native desktop mode.",
      });
      return;
    }
    try {
      await invoke("set_audio_driver", { deviceName, sampleRate, bufferFrames });
      await get().refreshHardwareDrivers();
      get().pushToast({
        kind: "success",
        title: "Audio Driver Updated",
        detail: `${deviceName ?? "Default"} · ${sampleRate} Hz · ${bufferFrames || "Auto"} smp`,
      });
    } catch (e) {
      get().pushToast({ kind: "error", title: "Audio Switch Failed", detail: String(e) });
    }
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
  applyExportProgress: (prog) => {
    const update = {
      progress: Math.round(prog.percent),
      status: prog.status,
      render_fps: prog.fps,
      eta_secs: prog.eta_secs,
      encoder: prog.encoder,
      error: prog.error,
    };
    set((s) => ({
      // A fast encoder can report before the queued job reaches this window.
      exportJobs: s.exportJobs.some((j) => j.id === prog.job_id)
        ? s.exportJobs.map((j) => (j.id === prog.job_id ? { ...j, ...update } : j))
        : [
            {
              id: prog.job_id,
              preset: "",
              filename: prog.output_path.split(/[\\/]/).pop() ?? "Export",
              output_path: prog.output_path,
              resolution: "",
              fps: 0,
              est_size_mb: 0,
              ...update,
            },
            ...s.exportJobs,
          ],
    }));
    if (prog.status === "done") {
      get().pushToast({
        kind: "success",
        title: "Export Complete",
        detail: `${prog.output_path} (${prog.encoder} · ${prog.fps.toFixed(1)} fps)`,
      });
    } else if (prog.status === "error") {
      get().pushToast({
        kind: "error",
        title: "Export Failed",
        detail: prog.error ?? "Unknown encoder error",
      });
    } else if (prog.status === "cancelled") {
      get().pushToast({ kind: "warn", title: "Export Cancelled" });
    }
  },
  exportShotcutMlt: async () => {
    if (!isTauriRuntime()) {
      get().pushToast({
        kind: "info",
        title: "Shotcut MLT Export",
        detail: "Available in desktop Tauri app.",
      });
      return;
    }
    const proj = get().project;
    const out = await save({
      defaultPath: `${proj?.name ?? "sequence"}.mlt`,
      filters: [{ name: "Shotcut MLT Project", extensions: ["mlt"] }],
    });
    if (!out) return;
    try {
      await invoke("export_shotcut_mlt", { outputPath: out });
      get().pushToast({
        kind: "success",
        title: "Exported Shotcut .mlt",
        detail: `Open directly in Shotcut: ${out}`,
      });
    } catch (e) {
      get().pushToast({ kind: "error", title: "MLT Export Failed", detail: String(e) });
    }
  },

  enqueueExport: async (preset, filename, resolution, fps, estSizeMb, options, outputPath) => {
    if (isTauriRuntime()) {
      let targetPath = outputPath;
      if (!targetPath) {
        const ext = filename.endsWith(".mov") ? "mov" : filename.endsWith(".mkv") ? "mkv" : "mp4";
        const picked = await save({
          defaultPath: filename,
          filters: [{ name: "Video", extensions: [ext, "mp4", "mov", "mkv"] }],
        });
        if (!picked) return;
        targetPath = picked;
      }
      try {
        const snap = await invoke<{
          id: string;
          label: string;
          preset: string;
          output_path: string;
          encoder: string;
          status: ExportJob["status"];
          percent: number;
        }>("enqueue_export_job", {
          label: filename,
          preset,
          outputPath: targetPath,
          options: options ?? null,
        });
        const job: ExportJob = {
          id: snap.id,
          preset: snap.preset,
          filename,
          output_path: snap.output_path,
          resolution,
          fps,
          encoder: snap.encoder,
          est_size_mb: estSizeMb,
          progress: Math.round(snap.percent),
          status: snap.status,
        };
        set((s) => {
          const known = s.exportJobs.find((j) => j.id === job.id);
          const current = known ? { ...job, progress: known.progress, status: known.status } : job;
          return { exportJobs: [current, ...s.exportJobs.filter((j) => j.id !== job.id)] };
        });
        get().pushToast({
          kind: "info",
          title: `Export Queued (${snap.encoder})`,
          detail: `${filename} · ${resolution} @ ${fps}fps`,
        });
      } catch (e) {
        get().pushToast({ kind: "error", title: "Export Queue Failed", detail: String(e) });
      }
      return;
    }
    const project = get().project;
    if (!project) return;
    const jobId = id("export");
    const abort = new AbortController();
    cancellation.set(jobId, abort);
    const job: ExportJob = {
      id: jobId,
      preset,
      filename,
      resolution,
      fps,
      est_size_mb: estSizeMb,
      status: "rendering",
      progress: 0,
    };
    set((s) => ({ exportJobs: [job, ...s.exportJobs] }));
    const update = (patch: Partial<ExportJob>) =>
      set((s) => ({ exportJobs: s.exportJobs.map((j) => (j.id === jobId ? { ...j, ...patch } : j)) }));
    try {
      const { renderMovie } = await import("../engine/export");
      const blob = await renderMovie(project, options ?? {}, abort.signal, (progress) =>
        update({ progress }),
      );
      abort.signal.throwIfAborted();
      download(blob, filename);
      update({ progress: 100, status: "done" });
      get().pushToast({ kind: "success", title: "Export complete", detail: filename });
    } catch (e) {
      update({
        status: abort.signal.aborted ? "cancelled" : "error",
        error: abort.signal.aborted ? null : String(e),
      });
      if (!abort.signal.aborted) get().error("Export failed", e);
    } finally {
      cancellation.delete(jobId);
    }
  },
  cancelExport: async (jobId) => {
    cancellation.get(jobId)?.abort();
    if (desktop) await invoke("cancel_export_job", { jobId });
    set((s) => ({
      exportJobs: s.exportJobs.map((j) => (j.id === jobId ? { ...j, status: "cancelled" } : j)),
    }));
  },
  error: (title, reason) =>
    get().pushToast({
      kind: "error",
      title,
      detail: reason instanceof Error ? reason.message : String(reason),
    }),
  pushToast: (toast) => {
    const id = `toast-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 5)}`;
    set((s) => ({ toasts: [...s.toasts.slice(-3), { ...toast, id }] }));
    // Problems need reading, and often a second look while fixing them.
    const stay = toast.kind === "error" || toast.kind === "warn" ? 10_000 : 4200;
    window.setTimeout(() => {
      set((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) }));
    }, stay);
  },

  dismissToast: (id) => set((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) })),
}));

export const studio = useStudioStore.getState;
export const patch = useStudioStore.setState;
export const toolProject = (s: StudioState) =>
  s.inspectingPreview && s.compare === "after" && s.assistant.pending
    ? s.assistant.pending.preview
    : s.project;

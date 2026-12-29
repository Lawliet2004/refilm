import {
  MarkIn,
  MarkOut,
  NextCut,
  NextFrame,
  PreviousCut,
  PreviousFrame,
  SafeArea,
  ScreenRatio,
} from "../ui/StudioIcons";
import { invoke } from "@tauri-apps/api/core";
import {
  ChevronDown,
  FileWarning,
  Film,
  Maximize,
  Minimize,
  Monitor,
  MoreHorizontal,
  Pause,
  Play,
  Repeat,
  Scaling,
  Volume1,
  Volume2,
  VolumeX,
} from "lucide-react";
import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type PointerEvent,
  type ReactNode,
} from "react";
import { markPoint } from "../../engine/actions";
import { BrowserPlayer } from "../../engine/browserPlayer";
import { isTauriRuntime } from "../../engine/commandBus";
import { createDefaultClip, duration, emptyProject, endOf, SECOND } from "../../engine/demoProject";
import { property } from "../../engine/frame";
import { propertyEdit } from "../../engine/properties";
import { monitorChanged, monitorClosed } from "../../engine/scopes";
import {
  findSelectedClip,
  patch,
  studio,
  toolProject,
  useStudioStore as useStudio,
} from "../../store/useStudioStore";
import { formatSmpteTimecode as timecode, type MediaAsset, type Project } from "../../types";
import { CameraView } from "../CameraView";
import { MaskOverlay } from "../MaskOverlay";
import { WebGLMonitorCanvas } from "../WebGLMonitorCanvas";
import { IconButton } from "../ui/Button";
import { Menu, Range } from "../ui/Controls";
import { Wave } from "../ui/Media";
import { ScrubBar, Timecode } from "../ui/Transport";

const desktop = isTauriRuntime();
export const qualities: [number, string, string][] = [
  [1, "Full", "Full resolution"],
  [2, "1/2", "Half resolution"],
  [4, "1/4", "Quarter resolution"],
];
const gcd = (a: number, b: number): number => (b ? gcd(b, a % b) : a);
export function aspect(p: Project) {
  const { width: w, height: h } = p.settings,
    d = gcd(w, h);
  return w / d + ":" + h / d;
}
function sourceProject(asset: MediaAsset) {
  const p = emptyProject();
  p.assets = [asset];
  p.tracks[0].clips = [
    createDefaultClip({
      asset_id: asset.id,
      id: "source-" + asset.id,
      name: asset.name,
      duration_us: asset.duration_us,
    }),
  ];
  return p;
}

function BrowserFrame({ source }: { source?: MediaAsset }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [cover, showCover] = useState(() => {
    const s = studio();
    return !source && s.project?.id === "alpine-escape" && !s.project.revision && s.playheadUs === 10916667;
  });
  useLayoutEffect(() => {
    if (!canvas.current) return;
    const player = new BrowserPlayer(
      canvas.current,
      (levels) => patch({ levels }),
      () => showCover(false),
      !source,
    );
    const sourceP = source ? sourceProject(source) : null;
    let prev = "";
    let lastLive = studio().liveClip;
    function paint(state: ReturnType<typeof studio>) {
      const p = sourceP ?? toolProject(state);
      if (!p || !canvas.current) return;
      const w = source?.width || p.settings.width,
        h = source?.height || p.settings.height;
      const scale = Math.min(1, 1920 / w, 1080 / h, 1 / state.qualityDivisor);
      const width = Math.round(w * scale),
        height = Math.round(h * scale);
      if (canvas.current.width !== width || canvas.current.height !== height) {
        canvas.current.width = width;
        canvas.current.height = height;
      }
      const time = source ? sourceTime(state) : state.playheadUs;
      const rate = source ? (state.sourcePlaying ? 1 : 0) : state.playing ? state.rate : 0;
      const key = [
        p.id,
        p.revision,
        time,
        rate,
        state.masterGain,
        width,
        height,
        state.compare,
        state.inspectingPreview,
      ].join("/");
      if (key === prev && lastLive === state.liveClip) return;
      lastLive = state.liveClip;
      prev = key;
      const project = lastLive
        ? {
            ...p,
            tracks: p.tracks.map((t) => ({
              ...t,
              clips: t.clips.map((c) => (c.id === lastLive?.id ? lastLive : c)),
            })),
          }
        : p;
      player.render(project, time, rate, state.masterGain);
    }
    paint(studio());
    const stop = useStudio.subscribe(paint);
    return () => {
      stop();
      player.dispose();
    };
  }, [source?.id, source?.path]);
  return (
    <>
      <canvas aria-label="Video frame" className="browser-frame" ref={canvas} />
      {cover && <img className="preview-cover" alt="" src="/reel/cover.webp" />}
    </>
  );
}

function NativeFrame({ source }: { source?: MediaAsset }) {
  const [frame, setFrame] = useState<ArrayBuffer | null>(null);
  useEffect(() => {
    let disposed = false,
      fetching = false,
      again = false;
    let latest: ArrayBuffer | undefined;
    // Both monitors share one engine. The idle one keeps its last picture.
    const current = () => (studio().sourceAssetId ?? undefined) === source?.id;
    async function update() {
      if (!current()) return;
      if (fetching) {
        again = true;
        return;
      }
      fetching = true;
      try {
        const s = studio();
        const p = s.project!;
        const w = source?.width || p.settings.width,
          h = source?.height || p.settings.height;
        const scale = Math.min(1, 1280 / w, 720 / h);
        const size = {
          width: Math.max(2, Math.round((w * scale) / 2) * 2),
          height: Math.max(2, Math.round((h * scale) / 2) * 2),
        };
        const data =
          !source && s.liveClip && !s.playing
            ? await invoke<ArrayBuffer>("render_adjustment", {
                clip: s.liveClip,
                timeUs: s.playheadUs,
                ...size,
              })
            : await invoke<ArrayBuffer>("get_latest_viewport_raw");
        if (!disposed && current()) {
          if (!source) {
            latest = data;
            monitorChanged(data);
          }
          setFrame(data);
        }
      } catch (e) {
        if (!disposed) studio().error("Preview failed", e);
      } finally {
        fetching = false;
        if (again && !disposed) {
          again = false;
          void update();
        }
      }
    }
    void update();
    const stop = useStudio.subscribe((s, old) => {
      if (
        s.frameSeq !== old.frameSeq ||
        s.liveClip !== old.liveClip ||
        s.inspectingPreview !== old.inspectingPreview ||
        s.compare !== old.compare ||
        s.sourceAssetId !== old.sourceAssetId
      )
        void update();
    });
    return () => {
      disposed = true;
      stop();
      if (latest) monitorClosed(latest);
    };
  }, [source?.id]);
  return <WebGLMonitorCanvas zoomMode="fit" frameBuffer={frame} />;
}

const sourceTime = (s: ReturnType<typeof studio>) =>
  s.sourceAssetId ? s.sourceTimeUs : (s.heldSource?.timeUs ?? 0);
const programTime = (s: ReturnType<typeof studio>) => s.playheadUs;

function PlayButtons({
  source,
  total,
  children,
}: {
  source?: MediaAsset;
  total: number;
  children?: ReactNode;
}) {
  const playing = useStudio((s) => (source ? s.sourcePlaying : s.playing));
  const p = useStudio(toolProject)!;
  const name = (label: string) => (source ? label + " in source" : label);
  const edges = useMemo(
    () =>
      Array.from(
        new Set([
          0,
          ...p.tracks
            .filter((t) => t.kind === "video")
            .flatMap((t) => t.clips.map((c) => c.timeline_start_us)),
          total,
        ]),
      ).sort((a, b) => a - b),
    [p.tracks, total],
  );
  const now = () => (source ? sourceTime : programTime)(studio());
  const seek = (n: number) => (source ? studio().sourceControl(n, false) : void studio().seek(n));
  const step = (n: number) =>
    source ? seek(now() + (n * SECOND) / (source.fps || p.settings.fps)) : void studio().stepFrames(n);
  function toggle() {
    if (!source) return void studio().togglePlay();
    studio().openInSource(source.id);
    studio().sourceControl(now() >= total ? 0 : now(), !playing);
  }
  return (
    <div className="playback">
      <IconButton
        label={source ? "Go to source start" : "Previous cut"}
        className="cut-jump"
        onClick={() => seek(source ? 0 : (edges.filter((t) => t < now() - 1000).pop() ?? 0))}
      >
        <PreviousCut size={14} />
      </IconButton>
      <IconButton label={name("Previous frame")} shortcut="←" onClick={() => step(-1)}>
        <PreviousFrame size={16} />
      </IconButton>
      <IconButton
        label={name(playing ? "Pause" : "Play")}
        shortcut="Space"
        disabled={!total}
        className="play-btn"
        onClick={toggle}
      >
        {playing ? <Pause size={18} fill="currentColor" /> : <Play size={18} fill="currentColor" />}
      </IconButton>
      <IconButton label={name("Next frame")} shortcut="→" onClick={() => step(1)}>
        <NextFrame size={16} />
      </IconButton>
      <IconButton
        label={source ? "Go to source end" : "Next cut"}
        className="cut-jump"
        onClick={() => seek(source ? total : (edges.find((t) => t > now() + 1000) ?? total))}
      >
        <NextCut size={14} />
      </IconButton>
      {children}
    </div>
  );
}
function MarkButtons({ source }: { source: boolean }) {
  const mark = (out: boolean) => () => {
    if (source) {
      const { heldSource, sourceAssetId } = studio();
      if (!sourceAssetId && heldSource) studio().openInSource(heldSource.assetId);
    } else studio().openInSource(null);
    markPoint(out);
  };
  const where = source ? " in source" : "";
  return (
    <div className="mark-buttons">
      <IconButton label={"Mark in" + where} shortcut="I" onClick={mark(false)}>
        <MarkIn size={14} />
      </IconButton>
      <IconButton label={"Mark out" + where} shortcut="O" onClick={mark(true)}>
        <MarkOut size={14} />
      </IconButton>
    </div>
  );
}
function Volume() {
  const gain = useStudio((s) => s.masterGain);
  const last = useRef(1);
  return (
    <>
      <IconButton
        label={gain ? "Mute preview" : "Unmute preview"}
        onClick={() => {
          if (gain) last.current = gain;
          void studio().setMasterGain(gain ? 0 : last.current);
        }}
      >
        {gain === 0 ? <VolumeX size={16} /> : gain < 0.45 ? <Volume1 size={16} /> : <Volume2 size={16} />}
      </IconButton>
      <Range label="Preview volume" value={gain} max={1} step={0.01} onChange={studio().setMasterGain} />
    </>
  );
}

export function SourceMonitorPanel() {
  const id = useStudio((s) => s.sourceAssetId ?? s.heldSource?.assetId);
  const a = useStudio((s) => toolProject(s)?.assets.find((a) => a.id === id));
  const live = useStudio((s) => !!s.sourceAssetId);
  const playing = useStudio((s) => s.sourcePlaying);
  const start = useStudio((s) => (s.sourceAssetId ? s.sourceInUs : s.heldSource?.inUs) ?? 0);
  const out = useStudio((s) => (s.sourceAssetId ? s.sourceOutUs : s.heldSource?.outUs) ?? null);
  const preview = useStudio((s) => s.inspectingPreview);
  const mode = useStudio((s) => s.editMode);
  useEffect(() => {
    if (desktop || !playing || !a) return;
    let prev = performance.now(),
      frame = 0;
    const tick = (now: number) => {
      const s = studio();
      if (s.sourcePlaying) {
        const t = s.sourceTimeUs + Math.round((now - prev) * 1000);
        patch({ sourceTimeUs: Math.min(t, a.duration_us), sourcePlaying: t < a.duration_us });
      }
      prev = now;
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [a, playing]);
  if (!a)
    return (
      <div className="empty source-empty">
        <Film />
        <b>No source loaded</b>
        <p>Click a clip in the Project panel to set in and out points before you insert it.</p>
      </div>
    );
  const end = out ?? a.duration_us;
  const ratio = (a.width || 16) / (a.height || 9);
  const wake = () => studio().openInSource(a.id);
  const seek = (us: number) => {
    wake();
    studio().sourceControl(us, false);
  };
  const place = (ripple?: boolean) =>
    void studio().insert(a, { at: studio().playheadUs, start, length: end - start, ripple });
  return (
    <div className="source-monitor" onPointerDownCapture={() => !live && wake()}>
      <div className="viewer">
        <div className="viewport">
          <div className="picture" style={{ aspectRatio: ratio, width: `min(100cqw, ${ratio * 100}cqh)` }}>
            {a.kind === "audio" && (
              <div className="source-wave">
                <Wave asset={a} />
              </div>
            )}
            <div className="media-plane" key={a.id}>
              {desktop ? <NativeFrame source={a} /> : <BrowserFrame source={a} />}
            </div>
          </div>
        </div>
      </div>
      <div className="monitor-info">
        <Timecode
          label="Go to source time"
          clock={sourceTime}
          fps={a.fps || 24}
          total={a.duration_us}
          onSeek={seek}
        />
        <span className="source-name" title={a.name}>
          {a.name}
        </span>
        <span className="total">{timecode(end - start, a.fps || 24)}</span>
      </div>
      <ScrubBar
        label="Source position"
        clock={sourceTime}
        total={a.duration_us}
        range={start || out != null ? [start, end] : null}
        onSeek={seek}
      />
      <div className="transport source-bar">
        <MarkButtons source />
        <PlayButtons source={a} total={a.duration_us} />
        <div className="screen-controls">
          {!preview && (
            <>
              <button className="secondary" onClick={() => place(false)} title="Overwrite at the playhead">
                Overwrite
              </button>
              <button
                className="primary"
                onClick={() => place(mode === "overwrite" ? true : undefined)}
                title="Insert at the playhead"
              >
                Insert {((end - start) / SECOND).toFixed(1)}s
              </button>
            </>
          )}
        </div>
      </div>
    </div>
  );
}

export function ProgramMonitorPanel() {
  const p = useStudio(toolProject)!;
  const [zoom, scale] = useState("Fit");
  const [guides, showGuides] = useState(false);
  const [full, setFull] = useState(false);
  const host = useRef<HTMLElement>(null);
  const quality = useStudio((s) => s.qualityDivisor);
  const loop = useStudio((s) => s.loopEnabled);
  const instant = useStudio((s) => s.inspectingPreview);
  const aspectRatio = p.settings.width / p.settings.height;
  const total = useMemo(() => duration(p), [p.tracks]);
  const range: [number, number] | null =
    p.in_point_us != null || p.out_point_us != null
      ? [p.in_point_us ?? 0, Math.min(p.out_point_us ?? total, total)]
      : null;
  const wake = () => studio().sourceAssetId && studio().openInSource(null);
  const missing = useStudio((s) =>
    s.project?.assets.some(
      (a) =>
        a.offline &&
        s.project?.tracks.some((t) =>
          t.clips.some(
            (c) => c.asset_id === a.id && c.timeline_start_us <= s.playheadUs && endOf(c) > s.playheadUs,
          ),
        ),
    ),
  );
  async function toggleFull() {
    if (document.fullscreenElement) await document.exitFullscreen();
    else if (full) setFull(false);
    else {
      try {
        await host.current?.requestFullscreen();
      } catch {
        setFull(true);
      }
    }
  }
  useEffect(() => {
    function update() {
      setFull(document.fullscreenElement === host.current);
    }
    function toggle() {
      void toggleFull();
    }
    document.addEventListener("fullscreenchange", update);
    window.addEventListener("refilm-fullscreen", toggle);
    return () => {
      document.removeEventListener("fullscreenchange", update);
      window.removeEventListener("refilm-fullscreen", toggle);
    };
  }, [full]);
  function move(e: PointerEvent<HTMLDivElement>) {
    const clip = findSelectedClip(p);
    if (!clip || instant || !p.tracks.some((t) => t.clips.includes(clip) && !t.locked && t.kind !== "audio"))
      return;
    const current = studio().playheadUs;
    if (clip.timeline_start_us > current || endOf(clip) <= current) return;
    const el = e.currentTarget,
      box = el.getBoundingClientRect();
    const start = { x: e.clientX, y: e.clientY };
    const local = current - clip.timeline_start_us;
    const posX = property(clip, "transform.x", local, clip.transform.x);
    const posY = property(clip, "transform.y", local, clip.transform.y);
    const edit = (ev: globalThis.PointerEvent) =>
      propertyEdit(
        clip,
        "transform",
        {
          x: posX + (ev.clientX - start.x) / box.width,
          y: posY + (ev.clientY - start.y) / box.height,
        },
        current,
      );
    if (studio().playing) void studio().pause();
    function drag(ev: globalThis.PointerEvent) {
      patch({ liveClip: edit(ev).preview });
    }
    function stop(ev: globalThis.PointerEvent) {
      window.removeEventListener("pointermove", drag);
      window.removeEventListener("pointerup", stop);
      window.removeEventListener("pointercancel", stop);
      const x = ev.clientX - start.x,
        y = ev.clientY - start.y;
      if (ev.type === "pointercancel" || Math.abs(x) + Math.abs(y) < 3) {
        patch({ liveClip: null });
        return;
      }
      void studio().dispatch(edit(ev).command);
    }
    window.addEventListener("pointermove", drag);
    window.addEventListener("pointerup", stop);
    window.addEventListener("pointercancel", stop);
  }
  return (
    <section
      ref={host}
      aria-label="Program"
      className={"monitor panel" + (full ? " full" : "")}
      onPointerDownCapture={wake}
    >
      <div className="panel-tabs monitor-tools">
        <h2>
          Program<span>: {p.name}</span>
        </h2>
        <div className="spacer" />
        <Menu
          label="Aspect ratio"
          className="aspect"
          align="end"
          items={["16:9", "9:16", "1:1", "4:5", "4:3", "21:9"].map((name, i) => ({
            label: name,
            active: aspect(p) === name,
            run: () =>
              studio().dispatch({
                type: "update_project_settings",
                settings: {
                  ...p.settings,
                  width: [1920, 1080, 1080, 1080, 1440, 2520][i],
                  height: [1080, 1920, 1080, 1350, 1080, 1080][i],
                },
              }),
          }))}
        >
          <ScreenRatio size={14} />
          {aspect(p)}
        </Menu>
        <IconButton label="Safe margins" active={guides} onClick={() => showGuides(!guides)}>
          <SafeArea size={14} />
        </IconButton>
        <Menu
          label="Playback options"
          align="end"
          className="icon"
          items={[
            { label: "Loop playback", active: loop, icon: Repeat, run: () => studio().setLoop(!loop) },
            { label: "Sequence settings", icon: Scaling, run: () => studio().setDialog("sequence") },
          ]}
        >
          <MoreHorizontal size={16} />
        </Menu>
      </div>
      <div className="viewer">
        <div className="viewport">
          <div
            className="picture"
            onPointerDown={move}
            style={{
              aspectRatio,
              width: `min(100cqw, ${aspectRatio * 100}cqh)`,
              transform: zoom === "Fit" ? "" : `scale(${parseInt(zoom) / 100})`,
            }}
          >
            <div className="media-plane">{desktop ? <NativeFrame /> : <BrowserFrame />}</div>
            <MaskOverlay />
            {!total && (
              <div className="empty monitor-empty">
                <Monitor size={28} />
                <b>Your preview starts here</b>
                <p>Drag a clip to the timeline.</p>
              </div>
            )}
            {missing && (
              <div className="empty monitor-empty">
                <FileWarning />
                Media offline
              </div>
            )}
            {guides && (
              <div className="guides">
                <i />
              </div>
            )}
          </div>
        </div>
      </div>
      <CameraView />
      <div className="monitor-info counter">
        <Timecode
          label="Go to time"
          clock={programTime}
          fps={p.settings.fps}
          total={total}
          onSeek={(us) => void studio().seek(us)}
        />
        <Menu
          label="Preview zoom"
          className="fit"
          items={["Fit", "50%", "75%", "100%", "150%", "200%"].map((z) => ({
            label: z,
            active: z === zoom,
            run: () => scale(z),
          }))}
        >
          {zoom}
          <ChevronDown size={12} />
        </Menu>
        <div className="spacer" />
        <Menu
          label="Playback resolution"
          className="fit"
          align="end"
          items={qualities.map(([q, short, label]) => ({
            label: label + (short === "Full" ? "" : " (" + short + ")"),
            active: q === quality,
            run: () => studio().setQuality(q),
          }))}
        >
          {qualities.find(([q]) => q === quality)?.[1] ?? "1/" + quality}
          <ChevronDown size={12} />
        </Menu>
        <span className="total">{timecode(total, p.settings.fps)}</span>
      </div>
      <ScrubBar
        label="Sequence position"
        clock={programTime}
        total={total}
        range={range}
        onSeek={(us) => void studio().seek(us)}
      />
      <div className="transport">
        <MarkButtons source={false} />
        <PlayButtons total={total} />
        <div className="screen-controls">
          <Volume />
          <IconButton label={full ? "Exit fullscreen" : "Fullscreen"} shortcut="F" onClick={toggleFull}>
            {full ? <Minimize size={15} /> : <Maximize size={15} />}
          </IconButton>
        </div>
      </div>
    </section>
  );
}

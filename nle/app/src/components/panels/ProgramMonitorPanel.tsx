import { NextCut, NextFrame, PreviousCut, PreviousFrame, SafeArea, ScreenRatio } from "../ui/StudioIcons";
import { invoke } from "@tauri-apps/api/core";
import {
  ChevronDown,
  FileWarning,
  Maximize,
  Minimize,
  Monitor,
  MoreHorizontal,
  Pause,
  Play,
  Plus,
  Repeat,
  Scaling,
  Volume1,
  Volume2,
  VolumeX,
  X,
} from "lucide-react";
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type PointerEvent } from "react";
import { BrowserPlayer } from "../../engine/browserPlayer";
import { isTauriRuntime } from "../../engine/commandBus";
import { clamp, createDefaultClip, duration, emptyProject, endOf, SECOND } from "../../engine/demoProject";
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
import {
  parseSmpteTimecode,
  formatSmpteTimecode as timecode,
  type MediaAsset,
  type Project,
} from "../../types";
import { WebGLMonitorCanvas } from "../WebGLMonitorCanvas";
import { IconButton } from "../ui/Button";
import { Menu, Range } from "../ui/Controls";
import { Wave } from "../ui/Media";

const desktop = isTauriRuntime();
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
      const time = source ? state.sourceTimeUs : state.playheadUs;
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
    async function update() {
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
        if (!disposed) {
          latest = data;
          monitorChanged(data);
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
        s.compare !== old.compare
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

function Transport({
  source,
  full,
  toggleFull,
}: {
  source?: MediaAsset;
  full: boolean;
  toggleFull: () => void;
}) {
  const p = useStudio(toolProject)!;
  const playing = useStudio((s) => (source ? s.sourcePlaying : s.playing));
  const us = useStudio((s) => (source ? s.sourceTimeUs : s.playheadUs));
  const gain = useStudio((s) => s.masterGain);
  const [edit, draft] = useState<string | null>(null);
  const last = useRef(1);
  const projectDuration = useMemo(() => duration(p), [p]);
  const fps = source?.fps || p.settings.fps,
    total = source?.duration_us ?? projectDuration;
  const seek = (n: number) => (source ? studio().sourceControl(n, false) : studio().seek(n));
  const step = (n: number) => (source ? seek(us + (n * SECOND) / fps) : studio().stepFrames(n));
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
    [p, total],
  );
  function toggle() {
    if (source) {
      studio().sourceControl(us >= total ? 0 : us, !playing);
    } else void studio().togglePlay();
  }
  return (
    <div className="transport">
      <div className="counter">
        {edit === null ? (
          <button className="play-time" aria-label="Go to time" onClick={() => draft(timecode(us, fps))}>
            {timecode(us, fps)}
          </button>
        ) : (
          <input
            autoFocus
            aria-label="Timecode"
            onFocus={(e) => e.target.select()}
            value={edit}
            onChange={(e) => draft(e.target.value)}
            onBlur={() => draft(null)}
            onKeyDown={(e) => {
              if (e.key === "Escape") draft(null);
              if (e.key === "Enter") {
                const time = parseSmpteTimecode(edit, fps);
                if (time != null) seek(clamp(time, 0, total));
                draft(null);
              }
            }}
          />
        )}
        <span>/</span>
        <span>{timecode(total, fps)}</span>
      </div>
      <div className="playback">
        <IconButton
          label="Previous cut"
          className="cut-jump"
          onClick={() => seek(source ? 0 : (edges.filter((t) => t < us - 1000).pop() ?? 0))}
        >
          <PreviousCut size={15} />
        </IconButton>
        <IconButton label="Previous frame" shortcut="←" onClick={() => step(-1)}>
          <PreviousFrame size={17} />
        </IconButton>
        <IconButton
          label={playing ? "Pause" : "Play"}
          shortcut="Space"
          disabled={!total}
          className="play-btn"
          onClick={toggle}
        >
          {playing ? <Pause size={21} fill="currentColor" /> : <Play size={21} fill="currentColor" />}
        </IconButton>
        <IconButton label="Next frame" shortcut="→" onClick={() => step(1)}>
          <NextFrame size={17} />
        </IconButton>
        <IconButton
          label="Next cut"
          className="cut-jump"
          onClick={() => seek(source ? total : (edges.find((t) => t > us + 1000) ?? total))}
        >
          <NextCut size={15} />
        </IconButton>
      </div>
      <div className="screen-controls">
        <IconButton
          label={gain ? "Mute preview" : "Unmute preview"}
          onClick={() => {
            if (gain) last.current = gain;
            studio().setMasterGain(gain ? 0 : last.current);
          }}
        >
          {gain === 0 ? <VolumeX size={17} /> : gain < 0.45 ? <Volume1 size={17} /> : <Volume2 size={17} />}
        </IconButton>
        <Range label="Preview volume" value={gain} max={1} step={0.01} onChange={studio().setMasterGain} />
        <IconButton label={full ? "Exit fullscreen" : "Fullscreen"} shortcut="F" onClick={toggleFull}>
          {full ? <Minimize size={16} /> : <Maximize size={16} />}
        </IconButton>
      </div>
    </div>
  );
}
function SourceBar({ source: a }: { source: MediaAsset }) {
  const start = useStudio((s) => s.sourceInUs ?? 0),
    end = useStudio((s) => s.sourceOutUs ?? a.duration_us),
    cursor = useStudio((s) => s.sourceTimeUs);
  const preview = useStudio((s) => s.inspectingPreview);
  const playing = useStudio((s) => s.sourcePlaying);
  useEffect(() => {
    if (desktop || !playing) return;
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
  return (
    <div className="source-bar">
      <button title="Mark in (I)" onClick={() => patch({ sourceInUs: cursor < end ? cursor : null })}>
        In
      </button>
      <button title="Mark out (O)" onClick={() => patch({ sourceOutUs: cursor > start ? cursor : null })}>
        Out
      </button>
      <Range
        label="Source position"
        max={a.duration_us}
        value={cursor}
        onChange={(time) => studio().sourceControl(time, false)}
      />
      <button className="secondary" onClick={() => patch({ sourceInUs: null, sourceOutUs: null })}>
        Reset
      </button>
      {!preview && (
        <button
          className="primary"
          onClick={() => studio().insert(a, { at: studio().playheadUs, start, length: end - start })}
        >
          <Plus size={14} />
          Insert {((end - start) / SECOND).toFixed(1)}s
        </button>
      )}
    </div>
  );
}

export function ProgramMonitorPanel() {
  const p = useStudio(toolProject)!;
  const source = useStudio((s) => toolProject(s)?.assets.find((a) => a.id === s.sourceAssetId));
  const [zoom, scale] = useState("Fit");
  const [guides, showGuides] = useState(false);
  const [full, setFull] = useState(false);
  const host = useRef<HTMLElement>(null);
  const quality = useStudio((s) => s.qualityDivisor);
  const loop = useStudio((s) => s.loopEnabled);
  const instant = useStudio((s) => s.inspectingPreview);
  const aspectRatio = (source?.width || p.settings.width) / (source?.height || p.settings.height);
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
    if (
      !clip ||
      source ||
      instant ||
      !p.tracks.some((t) => t.clips.includes(clip) && !t.locked && t.kind !== "audio")
    )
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
    <section ref={host} aria-label="Preview" className={"monitor panel" + (full ? " full" : "")}>
      <div className="monitor-tools">
        {source ? (
          <>
            <button className="source-close" onClick={() => studio().openInSource(null)}>
              <X size={15} />
              Source
            </button>
            <h2>{source.name}</h2>
          </>
        ) : (
          <>
            <h2>Preview</h2>
            <Menu
              label="Aspect ratio"
              className="aspect"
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
              <ScreenRatio size={15} />
              {aspect(p)}
              <ChevronDown size={13} />
            </Menu>
          </>
        )}
        <div className="spacer" />
        <Menu
          label="Preview zoom"
          className="fit"
          align="end"
          items={["Fit", "50%", "75%", "100%", "150%", "200%"].map((z) => ({
            label: z,
            active: z === zoom,
            run: () => scale(z),
          }))}
        >
          {zoom}
          <ChevronDown size={14} />
        </Menu>
        <IconButton label="Safe margins" active={guides} onClick={() => showGuides(!guides)}>
          <SafeArea size={16} />
        </IconButton>
        <Menu
          label="Playback options"
          align="end"
          className="icon"
          items={[
            { label: "Loop playback", active: loop, icon: Repeat, run: () => studio().setLoop(!loop) },
            null,
            ...[1, 2, 4].map((q, i) => ({
              label: ["Full quality", "Half quality", "Quarter quality"][i],
              active: q === quality,
              run: () => studio().setQuality(q),
            })),
            null,
            { label: "Sequence settings", icon: Scaling, run: () => studio().setDialog("sequence") },
          ]}
        >
          <MoreHorizontal size={18} />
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
            {source?.kind === "audio" && (
              <div className="source-wave">
                <Wave asset={source} />
              </div>
            )}
            <div className="media-plane">
              {desktop ? <NativeFrame source={source} /> : <BrowserFrame source={source} />}
            </div>
            {!source && !duration(p) && (
              <div className="empty monitor-empty">
                <Monitor size={28} />
                <b>Your preview starts here</b>
                <p>Drag a clip to the timeline.</p>
              </div>
            )}
            {missing && !source && (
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
      {source && <SourceBar source={source} />}
      <Transport source={source} full={full} toggleFull={toggleFull} />
    </section>
  );
}

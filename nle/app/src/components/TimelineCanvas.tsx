import { headRoom, longest } from "../engine/edits";
import { isSteady, rampOf, sourceAt } from "../engine/timing";
import * as Context from "@radix-ui/react-context-menu";
import {
  ArrowDown,
  ArrowUp,
  Bookmark,
  ClipboardPaste,
  Copy,
  Diamond,
  Eye,
  EyeOff,
  Film,
  Link2,
  LockKeyhole,
  LockKeyholeOpen,
  Music2,
  Pencil,
  Scissors,
  SlidersHorizontal,
  Rewind,
  Snowflake,
  Trash2,
  Unlink2,
} from "lucide-react";
import {
  memo,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type DragEvent,
  type PointerEvent,
} from "react";
import {
  copySelection,
  cutSelection,
  detachAudio,
  duplicate,
  freezeFrame,
  linkSelection,
  mark,
  moveTrack,
  pasteAttributes,
  pasteClips,
  remove,
  removeTrack,
  renameClip,
  renameTrack,
  split,
  toggleReverse,
  toggleTrack,
  unlinkClip,
  zoom,
  zoomSoon,
} from "../engine/actions";
import { clamp, duration, endOf, SECOND } from "../engine/demoProject";
import { patch, studio, toolProject, useStudioStore as useStudio } from "../store/useStudioStore";
import type { Clip, MediaAsset, Project, Track } from "../types";
import { formatSmpteTimecode } from "../types";
import { addText } from "./panels/CaptionsPanel";
import { applyDropped, effectDragType } from "./panels/EffectsPanel";
import { mediaDragType } from "./panels/ProjectBinPanel";
import { TimelineHead, trackActions } from "./panels/TimelinePanel";
import { IconButton } from "./ui/Button";
import { ContextItems, type MenuItem } from "./ui/Controls";
import { Thumb, Wave } from "./ui/Media";
import { Letter, SplitCut } from "./ui/StudioIcons";

const RULER = 46,
  GAP = 2,
  LABEL = 17;
const icons = { video: Film, audio: Music2, subtitle: Letter };
type TrackRow = { track: Track; y: number; height: number };
type Ghost = {
  trackId: string;
  clipId?: string;
  start: number;
  length: number;
  guide: number | null;
  label: string;
};
type ToolDrag = "stretch" | "start" | "end" | "move" | "hand" | "seek" | "slip" | "slide" | "roll";
const usable = (p: Project) =>
  p.tracks
    .filter((t) => t.kind === "subtitle")
    .reverse()
    .concat(
      p.tracks.filter((t) => t.kind === "video").reverse(),
      p.tracks.filter((t) => t.kind === "audio"),
    );
const ticks = [1, 2, 3, 4, 5, 10, 15, 20, 30, 60, 120, 300, 600, 900, 1800, 3600, 7200];
function Ruler({ p, px, scroll, width }: { p: Project; px: number; scroll: number; width: number }) {
  const fps = p.settings.fps;
  const step = [1 / fps, 2 / fps, 5 / fps, 10 / fps, ...ticks].find((t) => px * t >= 92) ?? 7200;
  const span = px * step;
  const first = Math.floor(scroll / span);
  const start = p.in_point_us ?? 0,
    end = p.out_point_us ?? duration(p);
  return (
    <div className="ruler">
      {(p.in_point_us != null || p.out_point_us != null) && (
        <i
          className="work-area"
          style={{ left: (start / SECOND) * px - scroll, width: ((end - start) / SECOND) * px }}
        />
      )}
      {/* Ticks are one repeating background, not hundreds of elements. */}
      <div
        className="ruler-ticks"
        style={{ backgroundSize: `${span}px 9px, ${span / 10}px 4px`, backgroundPositionX: -scroll }}
      />
      {Array.from({ length: Math.ceil(width / span) + 1 }, (_, i) => {
        const x = (first + i) * span - scroll;
        return x > -90 && x < width ? (
          <span key={first + i} style={{ left: x }}>
            {formatSmpteTimecode(Math.round((first + i) * step * SECOND), fps)}
          </span>
        ) : null;
      })}
      {p.markers.map((m) => {
        const x = (m.time_us / SECOND) * px - scroll;
        return x < -10 || x > width + 10 ? null : (
          <button
            key={m.id}
            aria-label={"Marker " + m.label}
            className="marker"
            title={m.label + " · Double-click to edit"}
            style={{ left: x, color: m.color }}
            onPointerDown={(e) => e.stopPropagation()}
            onClick={() => studio().seek(m.time_us)}
            onDoubleClick={() => patch({ editingMarker: m.id, dialog: "marker" })}
          >
            <Bookmark size={13} fill="currentColor" />
          </button>
        );
      })}
    </div>
  );
}

function Playhead({ px, scroll, width }: { px: number; scroll: number; width: number }) {
  const el = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    function place() {
      const s = studio();
      const x = (s.playheadUs / SECOND) * px - scroll;
      if (el.current) {
        el.current.style.transform = `translate3d(${Math.round(x)}px,0,0)`;
        el.current.hidden = x < 0 || x > width;
      }
      if (s.playing && !s.fit && width && (x > width || x < 0))
        patch({ scrollX: Math.max(0, (s.playheadUs / SECOND) * px - width * (x < 0 ? 0.85 : 0.1)) });
    }
    place();
    return useStudio.subscribe((s, b) => {
      if (s.playheadUs !== b.playheadUs) place();
    });
  }, [px, scroll, width]);
  return (
    <div className="playhead" ref={el}>
      <svg width="12" height="14" viewBox="0 0 12 14" fill="currentColor">
        <path d="M0 1.5Q0 0 1.5 0H10.5Q12 0 12 1.5V8L6 14L0 8Z" />
      </svg>
    </div>
  );
}

function trackMenu(t: Track): MenuItem[] {
  const s = studio();
  const off = s.inspectingPreview;
  return [
    { label: "Rename track", icon: Pencil, disabled: off, run: () => renameTrack(t) },
    { label: "Move track up", icon: ArrowUp, disabled: off, run: () => moveTrack(t, -1) },
    { label: "Move track down", icon: ArrowDown, disabled: off, run: () => moveTrack(t, 1) },
    null,
    { label: "Solo track", active: t.solo, disabled: off, run: () => toggleTrack(t, "solo") },
    { label: "Target track", active: t.targeted, disabled: off, run: () => toggleTrack(t, "targeted") },
    { label: "Sync lock", active: t.sync_lock, disabled: off, run: () => toggleTrack(t, "sync_lock") },
    { label: "Lock track", active: t.locked, disabled: off, run: () => toggleTrack(t, "locked") },
    null,
    ...trackActions(),
    null,
    {
      label: "Delete track",
      icon: Trash2,
      danger: true,
      disabled: off || t.locked || (s.project?.tracks.length ?? 0) <= 1,
      run: () => removeTrack(t),
    },
  ];
}
const TrackHeader = memo(function TrackHeader({ track: t, height }: { track: Track; height: number }) {
  const audio = t.kind === "audio";
  const View = t.visible ? Eye : EyeOff;
  const Lock = t.locked ? LockKeyhole : LockKeyholeOpen;
  return (
    <div className={"track-info " + t.kind} style={{ height }} data-track={t.id}>
      <IconButton
        label={(t.locked ? "Unlock " : "Lock ") + t.name}
        size="xs"
        active={t.locked}
        onClick={() => toggleTrack(t, "locked")}
      >
        <Lock size={13} />
      </IconButton>
      <button
        className={"track-tag" + (t.targeted ? " targeted" : "")}
        aria-label={(t.targeted ? "Untarget " : "Target ") + t.name}
        aria-pressed={t.targeted}
        title={"New clips go to targeted tracks · Right-click for options"}
        onClick={() => toggleTrack(t, "targeted")}
      >
        {t.name}
      </button>
      <div className="track-controls">
        <IconButton
          className="track-delete"
          label={"Delete " + t.name}
          size="xs"
          disabled={t.locked}
          onClick={() => removeTrack(t)}
        >
          <Trash2 size={13} />
        </IconButton>
        <IconButton
          className="sync-lock"
          label={(t.sync_lock ? "Disable" : "Enable") + " sync lock on " + t.name}
          size="xs"
          active={t.sync_lock}
          onClick={() => toggleTrack(t, "sync_lock")}
        >
          <Link2 size={13} />
        </IconButton>
        {audio ? (
          <>
            <IconButton
              className="mute"
              label={(t.muted ? "Unmute " : "Mute ") + t.name}
              size="xs"
              active={t.muted}
              onClick={() => toggleTrack(t, "muted")}
            >
              M
            </IconButton>
            <IconButton
              className="solo"
              label={(t.solo ? "Stop solo " : "Solo ") + t.name}
              size="xs"
              active={t.solo}
              onClick={() => toggleTrack(t, "solo")}
            >
              S
            </IconButton>
          </>
        ) : (
          <IconButton
            label={(t.visible ? "Hide " : "Show ") + t.name}
            size="xs"
            className={t.visible ? "" : "off"}
            onClick={() => toggleTrack(t, "visible")}
          >
            <View size={14} />
          </IconButton>
        )}
      </div>
    </div>
  );
});

const Strip = memo(function Strip({
  asset: a,
  clip: c,
  width,
  height,
  offset,
  view,
}: {
  asset: MediaAsset;
  clip: Clip;
  width: number;
  height: number;
  offset: number;
  view: number;
}) {
  const count = Math.max(1, Math.round(width / Math.max(42, ((height - LABEL) * 16) / 9)));
  const tile = width / count;
  const first = Math.max(0, Math.floor(offset / tile));
  const visible = Math.min(count - first, Math.ceil(view / tile) + 1);
  return (
    <span className="filmstrip">
      {Array.from({ length: visible }, (_, j) => {
        const i = first + j;
        const at = sourceAt(c, (c.duration_us * (i + 0.5)) / count);
        return (
          <span className="cell" key={i} style={{ left: i * tile - offset, width: tile + 0.4 }}>
            <Thumb
              asset={a}
              position={at / Math.max(1, a.duration_us)}
              cover={{ width: tile + 0.4, height: Math.max(1, height - LABEL) }}
            />
          </span>
        );
      })}
    </span>
  );
});

const labels: [string, string][] = [
  ["Violet", "#7a5fb0"],
  ["Iris", "#5a6fc0"],
  ["Cerulean", "#2f86a8"],
  ["Forest", "#3f8a55"],
  ["Mango", "#b9742c"],
  ["Rose", "#b3527a"],
];
function clipMenu(c: Clip, t: Track, asset?: MediaAsset): MenuItem[] {
  const s = studio();
  const blocked = t.locked || s.inspectingPreview;
  const selected = s.project?.selected_clip_ids ?? [];
  const ids = selected.includes(c.id) ? selected : [c.id];
  return [
    { label: "Cut", icon: Scissors, hint: "Ctrl X", disabled: blocked, run: () => cutSelection(ids) },
    { label: "Copy", icon: Copy, hint: "Ctrl C", run: () => copySelection(ids) },
    {
      label: "Paste attributes",
      icon: ClipboardPaste,
      hint: "Ctrl Shift V",
      disabled: blocked || !s.clipboard.length,
      run: () => pasteAttributes(ids),
    },
    {
      label: "Delete",
      icon: Trash2,
      hint: "Del",
      disabled: blocked,
      danger: true,
      run: () => remove(false, ids),
    },
    { label: "Ripple delete", hint: "Shift Del", disabled: blocked, run: () => remove(true, ids) },
    null,
    {
      label: "Split at playhead",
      icon: SplitCut,
      hint: "Ctrl K",
      disabled: blocked,
      run: () => split(studio().playheadUs, [c.id]),
    },
    ...(asset?.kind === "video" && t.kind === "video" && !c.freeze
      ? [
          {
            label: "Freeze frame at playhead",
            icon: Snowflake,
            hint: "Shift F",
            disabled: blocked,
            run: () => freezeFrame(c),
          },
        ]
      : []),
    ...(asset && asset.kind !== "image" && !c.freeze
      ? [
          {
            label: "Play backwards",
            icon: Rewind,
            active: !!c.reverse,
            disabled: blocked,
            run: () => void toggleReverse(c),
          },
        ]
      : []),
    { label: "Duplicate", hint: "Ctrl D", disabled: blocked, run: () => duplicate(c) },
    { label: "Rename clip", icon: Pencil, disabled: blocked, run: () => renameClip(c) },
    {
      label: "Enable",
      active: c.enabled,
      disabled: blocked,
      run: () => s.dispatch({ type: "set_clip_enabled", clip_id: c.id, enabled: !c.enabled }),
    },
    null,
    ...(t.kind === "video" && asset?.has_audio && !c.audio.muted
      ? [{ label: "Detach audio", icon: Music2, disabled: blocked, run: () => detachAudio(c) }]
      : []),
    ...(ids.length === 2
      ? [{ label: "Link selected clips", icon: Link2, disabled: blocked, run: () => linkSelection(ids) }]
      : []),
    ...(c.linked_clip_id
      ? [{ label: "Unlink clip", icon: Unlink2, disabled: blocked, run: () => unlinkClip(c) }]
      : []),
    ...(asset
      ? [{ label: "Open in Source monitor", icon: Film, run: () => studio().openInSource(asset.id) }]
      : []),
    { label: "Clip controls", icon: SlidersHorizontal, run: () => showControls(c, t) },
  ];
}
function laneMenu(): MenuItem[] {
  const s = studio();
  const off = s.inspectingPreview;
  return [
    {
      label: "Paste at playhead",
      icon: ClipboardPaste,
      hint: "Ctrl V",
      disabled: off || !s.clipboard.length,
      run: () => pasteClips(),
    },
    { label: "Add marker", icon: Bookmark, hint: "M", disabled: off, run: mark },
    null,
    ...trackActions(),
    null,
    { label: "Fit timeline", hint: "\\", run: () => patch({ fit: true, scrollX: 0 }) },
  ];
}
function showControls(c: Clip, t: Track) {
  studio().openInSource(null);
  patch({
    ...(studio().controlsDocked ? {} : { upper: "controls" as const }),
    inspectorOpen: true,
    focusedPanel: "inspector",
    inspector: c.text != null ? "Text" : t.kind === "audio" ? "Audio" : "Video",
  });
}
/** Anything that changes the picture or sound from the original media. */
const adjusted = (c: Clip) =>
  c.effects.length > 0 ||
  !!c.mask ||
  Object.keys(c.keyframes).length > 0 ||
  c.blend_mode !== "normal" ||
  c.color.saturation !== 1 ||
  c.color.contrast !== 1 ||
  c.color.exposure !== 0 ||
  c.color.temperature !== 0 ||
  c.color.vignette !== 0 ||
  c.transform.scale_x !== 1 ||
  c.transform.x !== 0 ||
  c.transform.y !== 0 ||
  c.transform.opacity !== 1;

/** Geometry is in lane pixels, so scrolling moves the lane and leaves its clips alone. */
const ClipView = memo(function ClipView({
  c,
  asset,
  kind: trackKind,
  trackName,
  trackGain,
  off,
  locked,
  selected,
  moving,
  height,
  px,
  left,
  width,
  offset,
}: {
  c: Clip;
  asset?: MediaAsset;
  kind: Track["kind"];
  trackName: string;
  trackGain: number;
  off: boolean;
  locked: boolean;
  selected: boolean;
  moving: boolean;
  height: number;
  px: number;
  left: number;
  width: number;
  offset: number;
}) {
  const length = (c.duration_us / SECOND) * px;
  const text = c.text != null || trackKind === "subtitle";
  const kind = text ? "title" : trackKind;
  const label = text ? (c.text ?? c.name) : c.name;
  // Tiny clips are a few pixels wide in a long sequence. Their edges matter, their contents do not.
  const detail = width >= 26;
  const atStart = offset === 0;
  const atEnd = offset + width >= length - 0.5;
  const warp = useMemo(
    () =>
      asset && !isSteady(c)
        ? (along: number) => sourceAt(c, ((offset + along * width) / px) * SECOND) / asset.duration_us
        : undefined,
    [asset, c, offset, width, px],
  );
  const Icon = icons[text ? "subtitle" : trackKind];
  const keys = detail
    ? Array.from(
        new Set(
          Object.values(c.keyframes).flatMap((ks) =>
            // Keys past a trimmed edge still shape the curve, but have no place on the clip.
            ks.map((k) => k.time_us).filter((t) => t >= 0 && t <= c.duration_us),
          ),
        ),
      )
    : [];
  return (
    <div
      role="button"
      aria-label={label + " on " + trackName}
      aria-pressed={selected}
      tabIndex={0}
      className={`clip ${kind}${selected ? " chosen" : ""}${off ? " off" : ""}${moving ? " moving" : ""}${locked ? " locked" : ""}`}
      style={{
        left,
        width: Math.max(1, width - 1),
        ...(c.label_color ? ({ "--clip": c.label_color } as CSSProperties) : {}),
      }}
      data-id={c.id}
    >
      {detail && (
        <>
          <span className="clip-label">
            {width > 60 && (adjusted(c) ? <b className="fx">fx</b> : <Icon size={11} />)}
            <span>{label}</span>
            {c.freeze && <small>[Frozen]</small>}
            {c.multicam_id && <small>[Multicam]</small>}
            {c.reverse && <small>[Reversed]</small>}
            {rampOf(c) ? (
              <small>[Speed ramp]</small>
            ) : (
              c.speed !== 1 && <small>[{Math.round(c.speed * 100)}%]</small>
            )}
          </span>
          {asset && kind === "video" && (
            <Strip asset={asset} clip={c} width={length} height={height} view={width} offset={offset} />
          )}
          {asset && kind === "audio" && (
            <Wave
              asset={asset}
              start={(c.source_in_us + (offset / px) * SECOND * c.speed) / asset.duration_us}
              length={((width / length) * c.duration_us * c.speed) / asset.duration_us}
              warp={warp}
              gain={c.audio.muted ? 0 : Math.max(0.3, Math.pow(c.audio.gain * trackGain, 0.45)) * 1.14}
              fadeIn={atStart ? c.audio.fade_in_us / c.duration_us : 0}
              fadeOut={atEnd ? c.audio.fade_out_us / c.duration_us : 0}
            />
          )}
        </>
      )}
      {keys.map((time) => (
        <Diamond
          key={time}
          size={9}
          className="keyframe"
          fill="currentColor"
          style={{ left: (time / SECOND) * px - offset }}
        />
      ))}
      {c.transition_in && atStart && (
        <i className="fade in" style={{ width: (c.transition_in.duration_us / SECOND) * px }} />
      )}
      {c.transition_out && atEnd && (
        <i className="fade out" style={{ width: (c.transition_out.duration_us / SECOND) * px }} />
      )}
      {length > 18 && atStart && <span className="handle start" data-edge="start" aria-label="Trim start" />}
      {length > 18 && atEnd && <span className="handle end" data-edge="end" aria-label="Trim end" />}
    </div>
  );
});
function measure(tracks: Track[], height: number, compact: boolean) {
  const min = (t: Track) =>
    t.kind === "video" ? (compact ? 44 : 58) : t.kind === "audio" ? (compact ? 34 : 46) : compact ? 24 : 28;
  const weight = (t: Track) => (t.kind === "video" ? 1.55 : t.kind === "audio" ? 1 : 0.51);
  const flex = clamp(
    (height - RULER - 10 - GAP - tracks.reduce((n, t) => n + min(t) + GAP, 0)) /
      Math.max(
        1,
        tracks.reduce((n, t) => n + weight(t), 0),
      ),
    0,
    35,
  );
  let y = GAP;
  const rows: TrackRow[] = tracks.map((track) => {
    const h = Math.floor(min(track) + flex * weight(track));
    const item = { track, y, height: h };
    y += h + GAP;
    return item;
  });
  return { rows, total: y };
}

export function TimelineCanvas() {
  const p = useStudio(toolProject)!;
  const px = useStudio((s) => s.pxPerSec);
  const fit = useStudio((s) => s.fit);
  const scroll = useStudio((s) => s.scrollX);
  const tool = useStudio((s) => s.tool);
  const preview = useStudio((s) => s.inspectingPreview);
  const ref = useRef<HTMLDivElement>(null),
    body = useRef<HTMLDivElement>(null),
    bar = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ w: 0, h: 0 });
  const [sy, down] = useState(0);
  const [ghost, setGhost] = useState<Ghost | null>(null);
  const [drop, target] = useState<string | null>(null);
  const time = duration(p);
  const tracks = usable(p);
  const { rows, total } = measure(tracks, size.h, size.h < 265);
  const assets = useMemo(() => new Map(p.assets.map((a) => [a.id, a])), [p.assets]);
  const chosen = useMemo(() => new Set(p.selected_clip_ids), [p.selected_clip_ids]);
  const [menu, setMenu] = useState<{ track?: string; clip?: string }>({});
  // Coordinates restart every few thousand pixels, which keeps them exact at high zoom.
  const origin = Math.floor(scroll / 4096) * 4096;
  const fitPx = Math.max(0.025, Math.min(180, (size.w - 22) / Math.max(6, time / SECOND)));
  const length = Math.max(size.w, (time / SECOND) * px + (fit ? 0 : size.w * 0.4));
  useLayoutEffect(() => {
    const el = ref.current!;
    const update = () => setSize({ w: el.clientWidth, h: el.clientHeight });
    const ro = new ResizeObserver(update);
    ro.observe(el);
    update();
    return () => ro.disconnect();
  }, []);
  useLayoutEffect(() => {
    if (!size.w) return;
    if (fit && (px !== fitPx || scroll)) patch({ pxPerSec: fitPx, scrollX: 0 });
    if (bar.current && Math.abs(bar.current.scrollLeft - scroll) > 0.5) bar.current.scrollLeft = scroll;
  }, [fit, fitPx, px, scroll, size.w]);
  useEffect(() => {
    const el = ref.current!;
    function wheel(e: WheelEvent) {
      e.preventDefault();
      if (e.ctrlKey || e.metaKey)
        zoomSoon(Math.exp(-e.deltaY * 0.008), e.clientX - el.getBoundingClientRect().left);
      else if (
        e.shiftKey ||
        Math.abs(e.deltaX) > Math.abs(e.deltaY) ||
        body.current!.scrollHeight <= body.current!.clientHeight
      ) {
        if (bar.current) bar.current.scrollLeft += e.deltaX || e.deltaY;
      } else body.current!.scrollTop += e.deltaY;
    }
    el.addEventListener("wheel", wheel, { passive: false });
    return () => el.removeEventListener("wheel", wheel);
  }, []);
  const find = (id?: string) => {
    for (const t of p.tracks) {
      const c = t.clips.find((c) => c.id === id);
      if (c) return { c, t };
    }
  };
  const under = (target: EventTarget) =>
    find((target as Element).closest<HTMLElement>("[data-id]")?.dataset.id);
  const frame = (us: number) =>
    Math.max(0, Math.round((Math.round((us * p.settings.fps) / SECOND) * SECOND) / p.settings.fps));
  const cursor = (x: number) =>
    frame(((x - ref.current!.getBoundingClientRect().left + studio().scrollX) * SECOND) / px);
  const rowAt = (y: number) => {
    const top = y - body.current!.getBoundingClientRect().top + body.current!.scrollTop;
    return rows.find((r) => top >= r.y - GAP / 2 && top < r.y + r.height + GAP / 2)?.track;
  };
  // Gather the edges once per gesture instead of on every pointer move.
  const snapPoints = (except?: Clip) => [
    0,
    studio().playheadUs,
    ...p.markers.map((m) => m.time_us),
    ...p.tracks.flatMap((t) =>
      t.clips.flatMap((c) => (c.id === except?.id ? [] : [c.timeline_start_us, endOf(c)])),
    ),
  ];
  function snap(us: number, points: number[], span = 0) {
    let result = frame(us),
      guide: number | null = null,
      near = (8 * SECOND) / px;
    if (studio().snapping) {
      for (const point of points)
        for (const candidate of [point, point - span]) {
          if (candidate < 0) continue;
          const distance = Math.abs(candidate - us);
          if (distance < near) {
            result = candidate;
            near = distance;
            guide = point;
          }
        }
    }
    return { value: result, guide };
  }

  function pointer(e: PointerEvent) {
    if (e.button !== 0 && e.button !== 1) return;
    const hit = under(e.target),
      c = hit?.c,
      t = hit?.t;
    const edge = ((e.target as Element).closest<HTMLElement>("[data-edge]")?.dataset.edge ??
      "move") as ToolDrag;
    e.stopPropagation();
    e.preventDefault();
    const s = studio(),
      x = e.clientX,
      y = e.clientY,
      initial = cursor(x);
    if (s.playing) void s.pause();
    if (s.sourceAssetId) s.openInSource(null);
    const isRuler = y < body.current!.getBoundingClientRect().top;
    if (preview) {
      void s.seek(clamp(initial, 0, duration(p)));
      return;
    }
    if (tool === "zoom") {
      zoom(e.altKey ? 0.67 : 1.5, x - ref.current!.getBoundingClientRect().left);
      return;
    }
    if (c && tool === "razor" && !t?.locked) {
      void split(initial, [c.id]);
      return;
    }
    if (tool === "text" && !isRuler) {
      void s.seek(initial).then(() => addText("Your title"));
      return;
    }
    if (c && t && tool === "stretch" && !isRuler && !t.locked && (c.text != null || c.freeze)) {
      s.error("This clip has no speed", "Drag its edge with the Selection tool to change its length.");
      return;
    }
    const mode: ToolDrag =
      e.button === 1 || tool === "hand"
        ? "hand"
        : isRuler || !c
          ? "seek"
          : tool === "roll"
            ? "roll"
            : tool === "slip"
              ? "slip"
              : tool === "slide"
                ? "slide"
                : tool === "stretch"
                  ? "stretch"
                  : edge;
    if (c && t && mode !== "hand") {
      const mult = e.shiftKey || e.ctrlKey || e.metaKey;
      const ids = p.selected_clip_ids;
      const next = mult
        ? ids.includes(c.id)
          ? ids.filter((i) => i !== c.id)
          : [c.id, ...ids]
        : ids.includes(c.id)
          ? ids
          : [c.id];
      void s.select(next);
      if (studio().upper === "source") patch({ upper: "controls" });
      if (!mult && mode === "move" && (s.playheadUs < c.timeline_start_us || s.playheadUs >= endOf(c)))
        void s.seek(clamp(initial, c.timeline_start_us, endOf(c) - 1));
      if (t.locked || mult) return;
      if (c.text != null) patch({ inspector: "Text" });
    }
    if (mode === "seek") {
      if (!isRuler) void s.select([]);
      void s.seek(initial);
    }
    let last: Ghost | null = null;
    const points = c ? snapPoints(c) : [];
    const capture = ref.current!;
    capture.setPointerCapture?.(e.pointerId);
    function move(ev: globalThis.PointerEvent) {
      const dx = ev.clientX - x;
      if (mode === "hand") {
        patch({ scrollX: clamp(scroll - dx, 0, Math.max(0, length - size.w)) });
        body.current!.scrollTop = sy + y - ev.clientY;
        return;
      }
      if (mode === "seek") {
        void s.seek(cursor(ev.clientX));
        return;
      }
      if (!c || !t || (Math.abs(dx) + Math.abs(y - ev.clientY) < 3 && !last)) return;
      const delta = (dx / px) * SECOND;
      const min = Math.round(SECOND / p.settings.fps);
      let start = c.timeline_start_us,
        len = c.duration_us;
      const linked = rowAt(ev.clientY);
      const to = mode === "move" && linked && !linked.locked && linked.kind === t.kind ? linked : t;
      const { value, guide } = snap(
        (["end", "roll", "stretch"].includes(mode) ? endOf(c) : start) + delta,
        points,
        mode === "move" ? len : 0,
      );
      if (mode === "start") {
        start = clamp(value, Math.max(0, Math.ceil(c.timeline_start_us - headRoom(p, c))), endOf(c) - min);
        len = endOf(c) - start;
      } else if (mode === "stretch") {
        const span = c.duration_us * c.speed;
        len = clamp(value - start, Math.max(min, span / 16), span / 0.05);
      } else if (mode === "end" || mode === "roll") {
        len = clamp(value - start, min, longest(p, c));
      } else start = value;
      last = {
        trackId: to.id,
        clipId: c.id,
        start,
        length: len,
        guide,
        label:
          mode === "stretch"
            ? Math.round(((c.duration_us * c.speed) / len) * 100) + "% speed"
            : formatSmpteTimecode(mode === "move" ? start : len, p.settings.fps),
      };
      setGhost(last);
    }
    function stop(ev: globalThis.PointerEvent) {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", stop);
      window.removeEventListener("pointercancel", stop);
      if (capture.hasPointerCapture(ev.pointerId)) capture.releasePointerCapture(ev.pointerId);
      setGhost(null);
      if (!c || !t || !last || ev.type === "pointercancel") return;
      const { start, length: len, trackId } = last;
      const delta = start - c.timeline_start_us;
      if (mode === "start" || mode === "end") {
        void s.dispatch({
          type: "trim_clip",
          clip_id: c.id,
          new_start_us: start,
          new_duration_us: len,
          ripple: tool === "ripple" || s.editMode === "ripple",
        });
      } else if (mode === "stretch") {
        void s.dispatch(
          { type: "rate_stretch_clip", clip_id: c.id, new_duration_us: Math.round(len) },
          { label: "Change speed" },
        );
      } else if (mode === "slip") {
        void s.dispatch({
          type: "slip_clip",
          clip_id: c.id,
          delta_source_in_us: Math.round((((ev.clientX - x) * SECOND) / px) * c.speed * (c.reverse ? -1 : 1)),
        });
      } else if (mode === "slide") {
        void s.dispatch({ type: "slide_clip", clip_id: c.id, delta_us: delta });
      } else if (mode === "roll") {
        const next = t.clips[t.clips.indexOf(c) + 1];
        if (next)
          void s.dispatch({
            type: "roll_edit",
            left_clip_id: c.id,
            right_clip_id: next.id,
            delta_us: len - c.duration_us,
          });
        else s.error("Rolling edit", "Choose a cut between two clips.");
      } else if (mode === "move") {
        const selected = studio().project!.selected_clip_ids;
        if (selected.length > 1 && selected.includes(c.id)) {
          const group = p.tracks.flatMap((t) => t.clips).filter((c) => selected.includes(c.id));
          const offset = Math.max(delta, -Math.min(...group.map((c) => c.timeline_start_us)));
          void s.dispatch({
            type: "batch",
            label: "Move selection",
            commands: group.map((c) => ({
              type: "move_clip",
              clip_id: c.id,
              new_timeline_start_us: c.timeline_start_us + offset,
            })),
          });
        } else
          void s.dispatch({
            type: "move_clip",
            clip_id: c.id,
            target_track_id: trackId,
            new_timeline_start_us: start,
          });
      }
    }
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", stop);
    window.addEventListener("pointercancel", stop);
  }
  async function dropMedia(e: DragEvent) {
    e.preventDefault();
    e.stopPropagation();
    target(null);
    if (preview) return;
    const effect = e.dataTransfer.getData(effectDragType);
    if (effect) {
      const hit = under(e.target);
      if (hit) void applyDropped(JSON.parse(effect), hit.c, hit.t, cursor(e.clientX));
      else studio().error("Drop the effect on a clip", "Drag it onto the clip you want to change.");
      return;
    }
    const t = rowAt(e.clientY),
      at = snap(cursor(e.clientX), snapPoints()).value;
    const asset = p.assets.find((a) => a.id === e.dataTransfer.getData(mediaDragType));
    const assets = asset ? [asset] : await studio().importDroppedFiles(e.dataTransfer.files);
    let start = at;
    for (const a of assets) {
      await studio().insert(a, { track: t?.id, at: start });
      start += a.duration_us;
    }
  }
  const menuTrack = p.tracks.find((t) => t.id === menu.track);
  const menuClip = find(menu.clip);
  return (
    <div className="timeline-grid">
      <Context.Root>
        <Context.Trigger asChild>
          <div
            className="headers"
            onContextMenu={(e) =>
              setMenu({ track: (e.target as Element).closest<HTMLElement>("[data-track]")?.dataset.track })
            }
          >
            <TimelineHead />
            <div
              className="track-scroll"
              onWheel={(e) => {
                if (body.current) body.current.scrollTop += e.deltaY;
              }}
            >
              <div style={{ transform: `translateY(${-sy}px)`, paddingTop: GAP }}>
                {rows.map(({ track, height }) => (
                  <TrackHeader key={track.id} track={track} height={height} />
                ))}
              </div>
            </div>
          </div>
        </Context.Trigger>
        <Context.Portal>
          <Context.Content className="rf-menu" collisionPadding={8}>
            <ContextItems items={menuTrack ? trackMenu(menuTrack) : trackActions()} />
          </Context.Content>
        </Context.Portal>
      </Context.Root>
      <Context.Root>
        <Context.Trigger asChild>
          <div
            className={"lanes tool-" + tool}
            ref={ref}
            onContextMenu={(e) => {
              const hit = under(e.target);
              if (hit && !chosen.has(hit.c.id)) void studio().select([hit.c.id]);
              setMenu({ clip: hit?.c.id });
            }}
            onPointerDown={pointer}
            onDoubleClick={(e) => {
              const hit = under(e.target);
              if (hit) showControls(hit.c, hit.t);
            }}
            onKeyDown={(e) => {
              const hit = e.key === "Enter" && under(e.target);
              if (hit) void studio().select([hit.c.id]);
            }}
            onDragOver={(e) => {
              e.preventDefault();
              e.stopPropagation();
              target(rowAt(e.clientY)?.id ?? null);
              e.dataTransfer.dropEffect = "copy";
            }}
            onDragLeave={(e) => {
              if (!e.currentTarget.contains(e.relatedTarget as Node | null)) target(null);
            }}
            onDrop={dropMedia}
          >
            <Ruler p={p} px={px} scroll={scroll} width={size.w} />
            <div className="lane-body" ref={body} onScroll={(e) => down(e.currentTarget.scrollTop)}>
              <div style={{ height: total, position: "relative" }}>
                {rows.map(({ track: t, y, height }) => {
                  if (y > sy + size.h || y + height < sy) return null;
                  const quiet = !t.visible || (t.muted && t.kind === "audio");
                  return (
                    <div
                      key={t.id}
                      className={`lane ${t.kind} ${t.locked ? "locked" : ""} ${drop === t.id ? "drop" : ""}`}
                      style={{ height, top: y }}
                    >
                      <div className="lane-clips" style={{ transform: `translateX(${origin - scroll}px)` }}>
                        {t.clips.map((c) => {
                          const start = (c.timeline_start_us / SECOND) * px,
                            end = (endOf(c) / SECOND) * px;
                          if (end <= scroll || start >= scroll + size.w) return null;
                          // Crop to the view, so the label stays readable on a long clip.
                          const from = Math.max(start, scroll);
                          return (
                            <ClipView
                              key={c.id}
                              c={c}
                              asset={assets.get(c.asset_id)}
                              kind={t.kind}
                              trackName={t.name}
                              trackGain={t.gain}
                              off={quiet || !c.enabled}
                              locked={t.locked}
                              selected={chosen.has(c.id)}
                              moving={ghost?.clipId === c.id}
                              height={height}
                              px={px}
                              left={from - origin}
                              width={Math.min(end, scroll + size.w) - from}
                              offset={from - start}
                            />
                          );
                        })}
                      </div>
                      {ghost?.trackId === t.id && (
                        <div
                          className="ghost"
                          style={{
                            left: (ghost.start / SECOND) * px - scroll,
                            width: (ghost.length / SECOND) * px,
                          }}
                        >
                          {ghost.label}
                        </div>
                      )}
                      {!time && t.kind === "video" && t === p.tracks.find((row) => row.kind === "video") && (
                        <span className="lane-hint">Drop media here to start editing</span>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
            {p.in_point_us != null && (
              <i className="range-mark" style={{ left: (p.in_point_us / SECOND) * px - scroll }} />
            )}
            {p.out_point_us != null && (
              <i className="range-mark out" style={{ left: (p.out_point_us / SECOND) * px - scroll }} />
            )}
            {ghost?.guide != null && (
              <i className="snap-guide" style={{ left: (ghost.guide / SECOND) * px - scroll }} />
            )}
            <Playhead px={px} scroll={scroll} width={size.w} />
            <div
              ref={bar}
              className="time-scroll"
              onPointerDown={(e) => e.stopPropagation()}
              onScroll={(e) => {
                if (Math.abs(e.currentTarget.scrollLeft - studio().scrollX) > 0.5)
                  patch({ scrollX: e.currentTarget.scrollLeft });
              }}
            >
              <div style={{ width: length }} />
            </div>
          </div>
        </Context.Trigger>
        <Context.Portal>
          <Context.Content className="rf-menu" collisionPadding={8}>
            {menuClip ? (
              <>
                <ContextItems items={clipMenu(menuClip.c, menuClip.t, assets.get(menuClip.c.asset_id))} />
                <Context.Separator className="rf-menu-sep" />
                <div className="label-swatches" role="group" aria-label="Label color">
                  {[["Default", ""], ...labels].map(([name, color]) => (
                    <Context.Item
                      key={name}
                      className="swatch"
                      aria-label={name + " label"}
                      title={name}
                      disabled={menuClip.t.locked || preview}
                      style={{ background: color || "transparent" }}
                      onSelect={() =>
                        void studio().dispatch({
                          type: "set_clip_label",
                          clip_id: menuClip.c.id,
                          label_color: color || null,
                        })
                      }
                    />
                  ))}
                </div>
              </>
            ) : (
              <ContextItems items={laneMenu()} />
            )}
          </Context.Content>
        </Context.Portal>
      </Context.Root>
    </div>
  );
}

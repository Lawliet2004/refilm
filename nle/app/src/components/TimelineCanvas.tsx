import { AudioWave, Letter, SplitCut, VideoTrack } from "./ui/StudioIcons";
import * as Context from "@radix-ui/react-context-menu";
import {
  ArrowDown,
  ArrowUp,
  Bookmark,
  ChevronDown,
  ClipboardPaste,
  Copy,
  Diamond,
  Eye,
  EyeOff,
  Film,
  Headphones,
  Link2,
  LockKeyhole,
  LockKeyholeOpen,
  Music2,
  Pencil,
  Plus,
  Scissors,
  Trash2,
  Unlink2,
  Volume2,
  VolumeX,
} from "lucide-react";
import { memo, useEffect, useLayoutEffect, useRef, useState, type DragEvent, type PointerEvent } from "react";
import {
  copySelection,
  cutSelection,
  detachAudio,
  duplicate,
  linkSelection,
  moveTrack,
  pasteAttributes,
  remove,
  removeTrack,
  renameClip,
  renameTrack,
  split,
  toggleTrack,
  unlinkClip,
  zoom,
} from "../engine/actions";
import { clamp, duration, endOf, formatSeconds, SECOND } from "../engine/demoProject";
import { patch, studio, toolProject, useStudioStore as useStudio } from "../store/useStudioStore";
import type { Clip, MediaAsset, Project, Track } from "../types";
import { formatSmpteTimecode } from "../types";
import { addText } from "./panels/CaptionsPanel";
import { mediaDragType } from "./panels/ProjectBinPanel";
import { trackActions } from "./panels/TimelinePanel";
import { IconButton } from "./ui/Button";
import { Menu, type MenuItem } from "./ui/Controls";
import { Thumb, Wave } from "./ui/Media";

const RULER = 35,
  GAP = 5;
const names = { video: "Video", audio: "Audio", subtitle: "Text" };
const icons = { video: VideoTrack, audio: AudioWave, subtitle: Letter };
type TrackRow = { track: Track; y: number; height: number };
type Ghost = {
  trackId: string;
  clipId?: string;
  start: number;
  length: number;
  guide: number | null;
  label: string;
};
type ToolDrag = "start" | "end" | "move" | "hand" | "seek" | "slip" | "slide" | "roll";
const usable = (p: Project) =>
  p.tracks
    .filter((t) => t.kind === "subtitle")
    .reverse()
    .concat(
      p.tracks.filter((t) => t.kind === "video").reverse(),
      p.tracks.filter((t) => t.kind === "audio"),
    );
const ticks = [
  0.05, 0.1, 0.2, 0.25, 0.5, 1, 2, 3, 4, 5, 10, 15, 20, 30, 60, 120, 300, 600, 900, 1800, 3600, 7200,
];
const rulerText = (s: number, step: number) =>
  step >= 1
    ? formatSeconds(s * SECOND)
    : formatSeconds(Math.floor(s) * SECOND) + "." + String(Math.round((s % 1) * 100)).padStart(2, "0");
function Ruler({ p, px, scroll, width }: { p: Project; px: number; scroll: number; width: number }) {
  const step = ticks.find((t) => px * t >= 74) ?? 7200;
  const first = Math.floor(scroll / (px * step));
  const tickWidth = px * step;
  return (
    <div className="ruler">
      {Array.from({ length: Math.ceil(width / tickWidth) + 1 }, (_, i) => {
        const n = first + i,
          x = n * tickWidth - scroll;
        return (
          <div className="ruler-interval" key={n} style={{ left: x, width: tickWidth }}>
            {x >= -4 && x < width - 43 && <span>{rulerText(n * step, step)}</span>}
            {Array.from({ length: 10 }, (_, j) => (
              <i key={j} className={j % 5 === 0 ? "major" : ""} />
            ))}
          </div>
        );
      })}
      {p.markers.map((m) => (
        <button
          key={m.id}
          aria-label={"Marker " + m.label}
          className="marker"
          title={m.label + " · Double-click to edit"}
          style={{ left: (m.time_us / SECOND) * px - scroll, color: m.color }}
          onPointerDown={(e) => e.stopPropagation()}
          onClick={() => studio().seek(m.time_us)}
          onDoubleClick={() => patch({ editingMarker: m.id, dialog: "marker" })}
        >
          <Bookmark size={15} fill="currentColor" />
        </button>
      ))}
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

function TrackHeader({ track: t, height }: { track: Track; height: number }) {
  const Icon = icons[t.kind];
  const media = t.kind !== "audio";
  const StateIcon = media ? (t.visible ? Eye : EyeOff) : t.muted ? VolumeX : Volume2;
  const Lock = t.locked ? LockKeyhole : LockKeyholeOpen;
  const label = (media ? (t.visible ? "Hide " : "Show ") : t.muted ? "Unmute " : "Mute ") + t.name;
  const trackCount = useStudio((s) => s.project?.tracks.length ?? 0);
  const preview = useStudio((s) => s.inspectingPreview);
  const menuItems: MenuItem[] = [
    { label: "Rename track", icon: Pencil, disabled: preview, run: () => renameTrack(t) },
    { label: "Move track up", icon: ArrowUp, disabled: preview, run: () => moveTrack(t, -1) },
    { label: "Move track down", icon: ArrowDown, disabled: preview, run: () => moveTrack(t, 1) },
    null,
    {
      label: t.solo ? "Stop solo" : "Solo track",
      icon: Headphones,
      disabled: preview,
      run: () => toggleTrack(t, "solo"),
    },
    {
      label: t.targeted ? "Untarget track" : "Target track",
      disabled: preview,
      run: () => toggleTrack(t, "targeted"),
    },
    {
      label: t.sync_lock ? "Disable sync lock" : "Enable sync lock",
      disabled: preview,
      run: () => toggleTrack(t, "sync_lock"),
    },
    {
      label: t.locked ? "Unlock track" : "Lock track",
      icon: LockKeyhole,
      disabled: preview,
      run: () => toggleTrack(t, "locked"),
    },
    null,
    {
      label: "Delete track",
      icon: Trash2,
      danger: true,
      disabled: preview || t.locked || trackCount <= 1,
      run: () => removeTrack(t),
    },
  ];
  return (
    <Context.Root>
      <Context.Trigger asChild>
        <div className={"track-info " + t.kind} style={{ height }}>
          <span
            className="track-tag"
            title={names[t.kind] + " track (double-click to rename, right-click for options)"}
            onDoubleClick={() => renameTrack(t)}
          >
            <Icon size={16} />
            {t.name}
          </span>
          <div className="track-controls">
            <IconButton
              label={label}
              size="xs"
              active={media ? !t.visible : t.muted}
              onClick={() => toggleTrack(t, media ? "visible" : "muted")}
            >
              <StateIcon size={15} />
            </IconButton>
            {!media && (
              <IconButton
                label={(t.solo ? "Stop solo " : "Solo ") + t.name}
                size="xs"
                active={t.solo}
                onClick={() => toggleTrack(t, "solo")}
              >
                <Headphones size={14} />
              </IconButton>
            )}
            <IconButton
              label={(t.locked ? "Unlock " : "Lock ") + t.name}
              size="xs"
              active={t.locked}
              onClick={() => toggleTrack(t, "locked")}
            >
              <Lock size={14} />
            </IconButton>
            <IconButton
              label={"Delete " + t.name}
              size="xs"
              disabled={preview || t.locked || trackCount <= 1}
              onClick={() => removeTrack(t)}
            >
              <Trash2 size={14} />
            </IconButton>
          </div>
        </div>
      </Context.Trigger>
      <Context.Portal>
        <Context.Content className="menu-content">
          {menuItems.map((item, i) =>
            item ? (
              <Context.Item
                key={i}
                className={`menu-item${item.danger ? " danger" : ""}`}
                disabled={item.disabled}
                onSelect={() => void item.run()}
              >
                {item.icon && <item.icon size={15} />}
                <span>{item.label}</span>
              </Context.Item>
            ) : (
              <Context.Separator key={i} className="menu-separator" />
            ),
          )}
        </Context.Content>
      </Context.Portal>
    </Context.Root>
  );
}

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
  const count = Math.max(1, Math.round(width / Math.max(42, ((height - 21) * 16) / 9)));
  const tile = width / count;
  const first = Math.max(0, Math.floor(offset / tile));
  const visible = Math.min(count - first, Math.ceil(view / tile) + 1);
  return (
    <span className="filmstrip">
      {Array.from({ length: visible }, (_, j) => {
        const i = first + j;
        const at = c.source_in_us + (c.duration_us * c.speed * (i + 0.5)) / count;
        return (
          <span className="cell" key={i} style={{ left: i * tile - offset, width: tile + 0.4 }}>
            <Thumb
              asset={a}
              position={at / Math.max(1, a.duration_us)}
              cover={{ width: tile + 0.4, height: Math.max(1, height - 20) }}
            />
          </span>
        );
      })}
    </span>
  );
});

function ClipView({
  c,
  t,
  asset,
  height,
  px,
  scroll,
  width,
  selected,
  drag,
  onDown,
}: {
  c: Clip;
  t: Track;
  asset?: MediaAsset;
  height: number;
  px: number;
  scroll: number;
  width: number;
  selected: boolean;
  drag: boolean;
  onDown: (e: PointerEvent, c: Clip, t: Track, mode: ToolDrag) => void;
}) {
  const left = (c.timeline_start_us / SECOND) * px;
  const length = (c.duration_us / SECOND) * px;
  const x = left - scroll;
  if (x + length < 0 || x > width) return null;
  const offset = Math.max(0, -x);
  const visible = Math.min(width - Math.max(0, x), length - offset);
  const text = c.text != null || t.kind === "subtitle";
  const kind = text ? "title" : t.kind;
  const Icon = text ? Letter : kind === "audio" ? Music2 : Film;
  const inFrame = offset === 0;
  const endInFrame = x + length <= width;
  const keys = Array.from(new Set(Object.values(c.keyframes).flatMap((ks) => ks.map((k) => k.time_us))));
  const label = text ? (c.text ?? c.name) : c.name;
  const disabled = !t.visible || !c.enabled || (t.muted && kind === "audio");
  const blocked = t.locked || studio().inspectingPreview;
  const hasClipboard = useStudio((s) => s.clipboard.length > 0);
  const selectedIds = useStudio((s) => s.project?.selected_clip_ids ?? []);
  const items: MenuItem[] = [
    {
      label: "Split at playhead",
      icon: SplitCut,
      disabled: blocked,
      run: () => split(studio().playheadUs, [c.id]),
    },
    { label: "Copy", icon: Copy, run: () => copySelection([c.id]) },
    { label: "Cut", icon: Scissors, disabled: blocked, run: () => cutSelection([c.id]) },
    { label: "Duplicate", icon: Copy, disabled: blocked, run: () => duplicate(c) },
    ...(hasClipboard
      ? [
          {
            label: "Paste attributes",
            icon: ClipboardPaste,
            disabled: blocked,
            run: () => pasteAttributes(selectedIds.includes(c.id) ? selectedIds : [c.id]),
          },
        ]
      : []),
    { label: "Rename clip", icon: Pencil, disabled: blocked, run: () => renameClip(c) },
    {
      label: c.enabled ? "Disable clip" : "Enable clip",
      icon: c.enabled ? EyeOff : Eye,
      disabled: blocked,
      run: () => studio().dispatch({ type: "set_clip_enabled", clip_id: c.id, enabled: !c.enabled }),
    },
    ...(t.kind === "video" && asset?.has_audio && !c.audio.muted
      ? [{ label: "Detach audio", icon: Music2, disabled: blocked, run: () => detachAudio(c) }]
      : []),
    ...(selectedIds.length === 2 && selectedIds.includes(c.id)
      ? [{ label: "Link selected clips", icon: Link2, disabled: blocked, run: () => linkSelection(selectedIds) }]
      : []),
    ...(c.linked_clip_id
      ? [{ label: "Unlink clip", icon: Unlink2, disabled: blocked, run: () => unlinkClip(c) }]
      : []),
    ...(asset ? [{ label: "Preview original", icon: Film, run: () => studio().openInSource(asset.id) }] : []),
    null,
    { label: "Delete", icon: Trash2, disabled: blocked, danger: true, run: () => remove(false, [c.id]) },
    { label: "Ripple delete", disabled: blocked, run: () => remove(true, [c.id]) },
    null,
    {
      label: t.locked ? "Unlock track" : "Lock track",
      icon: LockKeyhole,
      run: () => toggleTrack(t, "locked"),
    },
    { label: t.solo ? "Stop solo" : "Solo track", icon: Headphones, run: () => toggleTrack(t, "solo") },
    {
      label: "Delete track",
      icon: Trash2,
      danger: true,
      disabled: blocked || t.locked,
      run: () => removeTrack(t),
    },
  ];
  return (
    <Context.Root>
      <Context.Trigger asChild>
        <div
          role="button"
          aria-label={label + " on " + t.name}
          aria-pressed={selected}
          tabIndex={0}
          onKeyDown={(e) => {
            if (e.key === "Enter") void studio().select([c.id]);
          }}
          onPointerDown={(e) => onDown(e, c, t, "move")}
          onDoubleClick={() => {
            patch({
              inspectorOpen: true,
              focusedPanel: "inspector",
              inspector: text ? "Text" : kind === "audio" ? "Audio" : "Video",
            });
          }}
          className={`clip ${kind} ${selected ? "chosen" : ""} ${disabled ? "off" : ""} ${drag ? "moving" : ""} ${t.locked ? "locked" : ""}`}
          style={{ left: Math.max(0, x) + 1, width: Math.max(1, visible - 2) }}
          data-id={c.id}
        >
          <span className="clip-label">
            <Icon size={13} />
            <span>{label}</span>
            {c.speed !== 1 && <small>{c.speed}×</small>}
          </span>
          {asset && kind === "video" && (
            <Strip asset={asset} clip={c} width={length} height={height} view={visible} offset={offset} />
          )}
          {asset && kind === "audio" && (
            <Wave
              asset={asset}
              start={(c.source_in_us + (offset / px) * SECOND * c.speed) / asset.duration_us}
              length={((visible / length) * c.duration_us * c.speed) / asset.duration_us}
              gain={c.audio.muted ? 0 : Math.max(0.3, Math.pow(c.audio.gain * t.gain, 0.45)) * 1.14}
              fadeIn={inFrame ? c.audio.fade_in_us / c.duration_us : 0}
              fadeOut={endInFrame ? c.audio.fade_out_us / c.duration_us : 0}
            />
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
          {c.transition_in && inFrame && (
            <i className="fade in" style={{ width: (c.transition_in.duration_us / SECOND) * px }} />
          )}
          {c.transition_out && endInFrame && (
            <i className="fade out" style={{ width: (c.transition_out.duration_us / SECOND) * px }} />
          )}
          {length > 18 && inFrame && (
            <span
              className="handle start"
              data-edge="start"
              aria-label="Trim start"
              onPointerDown={(e) => onDown(e, c, t, "start")}
            />
          )}
          {length > 18 && endInFrame && (
            <span
              className="handle end"
              data-edge="end"
              aria-label="Trim end"
              onPointerDown={(e) => onDown(e, c, t, "end")}
            />
          )}
        </div>
      </Context.Trigger>
      <Context.Portal>
        <Context.Content className="rf-menu" collisionPadding={8}>
          {items.map((it, i) =>
            it ? (
              <Context.Item
                key={it.label}
                disabled={it.disabled}
                className={"rf-menu-item" + (it.danger ? " is-danger" : "")}
                onSelect={it.run}
              >
                {it.icon && <it.icon size={15} />}
                {it.label}
              </Context.Item>
            ) : (
              <Context.Separator key={i} className="rf-menu-sep" />
            ),
          )}
        </Context.Content>
      </Context.Portal>
    </Context.Root>
  );
}
function measure(tracks: Track[], height: number, compact: boolean) {
  const min = (t: Track) =>
    t.kind === "video" ? (compact ? 49 : 64) : t.kind === "audio" ? (compact ? 36 : 48) : compact ? 25 : 34;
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
        zoom(Math.exp(-e.deltaY * 0.008), e.clientX - el.getBoundingClientRect().left);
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
  const frame = (us: number) =>
    Math.max(0, Math.round((Math.round((us * p.settings.fps) / SECOND) * SECOND) / p.settings.fps));
  const cursor = (x: number) =>
    frame(((x - ref.current!.getBoundingClientRect().left + studio().scrollX) * SECOND) / px);
  const rowAt = (y: number) => {
    const top = y - body.current!.getBoundingClientRect().top + body.current!.scrollTop;
    return rows.find((r) => top >= r.y - GAP / 2 && top < r.y + r.height + GAP / 2)?.track;
  };
  function snap(us: number, except?: Clip, span = 0) {
    let result = frame(us),
      guide: number | null = null,
      near = (8 * SECOND) / px;
    if (studio().snapping) {
      const marks = [
        0,
        studio().playheadUs,
        ...p.markers.map((m) => m.time_us),
        ...p.tracks.flatMap((t) =>
          t.clips.flatMap((c) => (c.id === except?.id ? [] : [c.timeline_start_us, endOf(c)])),
        ),
      ];
      for (const point of marks)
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

  function pointer(e: PointerEvent, c?: Clip, t?: Track, edge: ToolDrag = "move") {
    if (e.button !== 0 && e.button !== 1) return;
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
      const asset = p.assets.find((a) => a.id === c.asset_id);
      const min = Math.round(SECOND / p.settings.fps);
      let start = c.timeline_start_us,
        len = c.duration_us;
      const linked = rowAt(ev.clientY);
      const to = mode === "move" && linked && !linked.locked && linked.kind === t.kind ? linked : t;
      const { value, guide } = snap(
        (mode === "end" || mode === "roll" ? endOf(c) : start) + delta,
        c,
        mode === "move" ? len : 0,
      );
      if (mode === "start") {
        start = clamp(
          value,
          Math.max(0, Math.ceil(c.timeline_start_us - c.source_in_us / c.speed)),
          endOf(c) - min,
        );
        len = endOf(c) - start;
      } else if (mode === "end" || mode === "roll") {
        const limit =
          asset && asset.kind !== "image"
            ? Math.round((asset.duration_us - c.source_in_us) / c.speed)
            : Number.MAX_SAFE_INTEGER;
        len = clamp(value - start, min, limit);
      } else start = value;
      last = {
        trackId: to.id,
        clipId: c.id,
        start,
        length: len,
        guide,
        label: formatSmpteTimecode(mode === "move" ? start : len, p.settings.fps),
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
      } else if (mode === "slip") {
        void s.dispatch({
          type: "slip_clip",
          clip_id: c.id,
          delta_source_in_us: Math.round((((ev.clientX - x) * SECOND) / px) * c.speed),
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
    const t = rowAt(e.clientY),
      at = snap(cursor(e.clientX)).value;
    const asset = p.assets.find((a) => a.id === e.dataTransfer.getData(mediaDragType));
    const assets = asset ? [asset] : await studio().importDroppedFiles(e.dataTransfer.files);
    let start = at;
    for (const a of assets) {
      await studio().insert(a, { track: t?.id, at: start });
      start += a.duration_us;
    }
  }
  return (
    <div className="timeline-grid">
      <div className="headers">
        <div className="track-actions">
          <Menu className="add-track" label="Add track" items={trackActions()}>
            <Plus size={15} />
            Track
            <ChevronDown size={12} />
          </Menu>
        </div>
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
      <div
        className={"lanes tool-" + tool}
        ref={ref}
        onPointerDown={(e) => pointer(e)}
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
              const items = t.clips.filter(
                (c) =>
                  (endOf(c) * px) / SECOND > scroll && (c.timeline_start_us * px) / SECOND < scroll + size.w,
              );
              return (
                <div
                  key={t.id}
                  className={`lane ${t.kind} ${t.locked ? "locked" : ""} ${drop === t.id ? "drop" : ""}`}
                  style={{ height, top: y }}
                >
                  {items.map((c) => (
                    <ClipView
                      key={c.id}
                      c={c}
                      t={t}
                      asset={p.assets.find((a) => a.id === c.asset_id)}
                      selected={p.selected_clip_ids.includes(c.id)}
                      drag={ghost?.clipId === c.id}
                      height={height}
                      px={px}
                      scroll={scroll}
                      width={size.w}
                      onDown={pointer}
                    />
                  ))}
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
          onScroll={(e) => patch({ scrollX: e.currentTarget.scrollLeft })}
        >
          <div style={{ width: length }} />
        </div>
      </div>
    </div>
  );
}

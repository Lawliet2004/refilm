import { Move, RotateCw } from "lucide-react";
import type { PointerEvent } from "react";
import { endOf } from "../engine/demoProject";
import { fromMask, layerMap, maskAt, toMask } from "../engine/geometry";
import { propertyEdit } from "../engine/properties";
import {
  findSelectedClip,
  patch,
  studio,
  toolProject,
  useStudioStore as useStudio,
} from "../store/useStudioStore";
import type { Mask } from "../types";

type Point = [number, number];
/** Handles over the picture for the selected clip's mask. */
export function MaskOverlay() {
  const p = useStudio(toolProject)!;
  const selected = findSelectedClip(p);
  const live = useStudio((s) => s.liveClip);
  const shown = useStudio((s) => s.inspector === "Video" && !s.playing && !s.inspectingPreview);
  const now = useStudio((s) => (selected?.mask ? s.playheadUs : 0));
  const c = live?.id === selected?.id ? live : selected;
  if (!shown || !c?.mask || now < c.timeline_start_us || now >= endOf(c)) return null;
  if (p.tracks.some((t) => t.locked && t.clips.some((o) => o.id === c.id))) return null;
  const local = now - c.timeline_start_us;
  const m = maskAt(c, local)!,
    map = layerMap(p, c, local);
  const at = (q: Point) => map.toFrame(fromMask(m, map.aspect, q));
  const halfW = (m.width * map.aspect) / 2,
    halfH = m.height / 2;
  const line = m.shape === "line";
  const outline: Point[] =
    m.shape === "ellipse"
      ? Array.from({ length: 64 }, (_, i) => {
          const t = (i / 32) * Math.PI;
          return at([halfW * Math.cos(t), halfH * Math.sin(t)]);
        })
      : line
        ? [at([-4, 0]), at([4, 0])]
        : [at([-halfW, -halfH]), at([halfW, -halfH]), at([halfW, halfH]), at([-halfW, halfH])];
  const place = ([x, y]: Point) => ({ left: x * 100 + "%", top: y * 100 + "%" });
  const reach = line ? 0.2 : halfH + 0.09;

  function drag(
    e: PointerEvent<HTMLElement | SVGElement>,
    change: (to: Point, from: Point) => Partial<Mask>,
  ) {
    if (e.button) return;
    e.stopPropagation();
    e.preventDefault();
    const box = e.currentTarget.closest(".picture")!.getBoundingClientRect();
    const clip = selected!;
    const point = (ev: { clientX: number; clientY: number }) =>
      map.toClip([(ev.clientX - box.left) / box.width, (ev.clientY - box.top) / box.height]);
    const from = point(e);
    let moved = false;
    const edit = (ev: globalThis.PointerEvent) => propertyEdit(clip, "mask", change(point(ev), from), now);
    const move = (ev: globalThis.PointerEvent) => {
      moved ||= Math.hypot(ev.clientX - e.clientX, ev.clientY - e.clientY) > 2;
      if (moved) patch({ liveClip: edit(ev).preview });
    };
    const stop = (ev: globalThis.PointerEvent) => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", stop);
      window.removeEventListener("pointercancel", stop);
      if (!moved || ev.type === "pointercancel") patch({ liveClip: null });
      else void studio().dispatch(edit(ev).command, { label: "Adjust mask" });
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", stop);
    window.addEventListener("pointercancel", stop);
  }
  const shift = (to: Point, from: Point) => ({ x: m.x + to[0] - from[0], y: m.y + to[1] - from[1] });
  return (
    <div className="mask-overlay">
      <svg viewBox="0 0 1 1" preserveAspectRatio="none" aria-hidden>
        {["halo", "edge"].map((name) => (
          <polygon
            key={name}
            className={name}
            points={outline.map((q) => q.join()).join(" ")}
            onPointerDown={(e) => drag(e, shift)}
          />
        ))}
      </svg>
      <button
        type="button"
        title="Move mask"
        aria-label="Move mask"
        style={place(at([0, 0]))}
        onPointerDown={(e) => drag(e, shift)}
      >
        <Move size={11} />
      </button>
      <button
        type="button"
        title="Turn mask"
        aria-label="Turn mask"
        style={place(at([0, -reach]))}
        onPointerDown={(e) =>
          drag(e, (to) => {
            const [x, y] = toMask({ ...m, rotation_deg: 0 }, map.aspect, to);
            const angle = (Math.atan2(y, x) * 180) / Math.PI + 90;
            return { rotation_deg: Math.round(angle > 180 ? angle - 360 : angle) };
          })
        }
      >
        <RotateCw size={11} />
      </button>
      {!line && (
        <button
          type="button"
          className="corner"
          title="Resize mask"
          aria-label="Resize mask"
          style={place(
            at(m.shape === "ellipse" ? [halfW * Math.SQRT1_2, halfH * Math.SQRT1_2] : [halfW, halfH]),
          )}
          onPointerDown={(e) =>
            drag(e, (to) => {
              const [x, y] = toMask(m, map.aspect, to);
              const k = m.shape === "ellipse" ? Math.SQRT2 : 1;
              return {
                width: Math.max(0.02, Math.min(3, (Math.abs(x) * 2 * k) / map.aspect)),
                height: Math.max(0.02, Math.min(3, Math.abs(y) * 2 * k)),
              };
            })
          }
        />
      )}
    </div>
  );
}

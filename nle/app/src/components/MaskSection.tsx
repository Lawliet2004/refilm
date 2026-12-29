import { Crosshair, Type, X } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { DEFAULT_MASK } from "../engine/edits";
import { followingTitle, trackMask } from "../engine/tracking";
import { patch, studio, useStudioStore as useStudio } from "../store/useStudioStore";
import type { Clip, Mask, MediaAsset } from "../types";

const shapes: [Mask["shape"] | "none", string][] = [
  ["none", "None"],
  ["ellipse", "Circle"],
  ["rectangle", "Box"],
  ["line", "Line"],
];
/** The buttons of the Mask section. Its sliders come from the inspector. */
export function MaskSection({
  clip: c,
  asset,
  children,
}: {
  clip: Clip;
  asset?: MediaAsset;
  children: ReactNode;
}) {
  const [progress, setProgress] = useState<number | null>(null);
  const job = useRef<AbortController>(undefined);
  useEffect(() => () => job.current?.abort(), []);
  const inside = useStudio(
    (s) => s.playheadUs >= c.timeline_start_us && s.playheadUs < c.timeline_start_us + c.duration_us,
  );
  const m = c.mask;
  const set = (mask: Partial<Mask> | null, label = "Mask") =>
    studio().dispatch({ type: "set_clip_mask", clip_id: c.id, mask }, { label });
  async function follow() {
    const s = studio();
    if (s.playing) await s.pause();
    const own = (job.current = new AbortController());
    setProgress(0);
    try {
      const found = await trackMask(c, asset!, studio().playheadUs, own.signal, setProgress);
      own.signal.throwIfAborted();
      const done = await s.dispatch({ type: "batch", label: "Follow with mask", commands: found.commands });
      if (!done) return;
      if (found.lost) {
        await s.seek(found.until);
        s.error("Lost sight of it here", "Move the mask back onto it and press Follow again.");
      } else s.pushToast({ kind: "success", title: "The mask follows to the end of the clip" });
    } catch (e) {
      if (!own.signal.aborted) s.error("Could not follow this area", e);
    } finally {
      if (job.current === own) setProgress(null);
    }
  }
  async function label() {
    const s = studio(),
      p = s.project!;
    const clip = followingTitle(p, c, s.playheadUs);
    const free = (p: NonNullable<typeof s.project>) =>
      p.tracks.find(
        (t) =>
          t.kind === "subtitle" &&
          !t.locked &&
          !t.clips.some(
            (o) =>
              o.timeline_start_us < clip.timeline_start_us + clip.duration_us &&
              o.timeline_start_us + o.duration_us > clip.timeline_start_us,
          ),
      );
    const old = new Set(p.tracks.map((t) => t.id));
    const track =
      free(p) ??
      (await s.dispatch({ type: "add_track", kind: "subtitle" }))?.tracks.find((t) => !old.has(t.id));
    if (!track) return;
    const done = await s.dispatch(
      { type: "paste_clip", track_id: track.id, timeline_start_us: clip.timeline_start_us, clip },
      { label: "Add following title" },
    );
    const before = new Set(p.tracks.flatMap((t) => t.clips.map((c) => c.id)));
    const added = done?.tracks.flatMap((t) => t.clips).find((c) => !before.has(c.id));
    if (added) {
      await s.select([added.id]);
      patch({ inspector: "Text" });
    }
  }
  const animated = ["mask.x", "mask.y"].some((k) => (c.keyframes[k]?.length ?? 0) > 1);
  return (
    <>
      <div className="segments" role="group" aria-label="Mask shape">
        {shapes.map(([shape, name]) => (
          <button
            key={shape}
            className={(m?.shape ?? "none") === shape ? "selected" : ""}
            onClick={() =>
              void set(
                shape === "none"
                  ? null
                  : m
                    ? { shape }
                    : {
                        ...DEFAULT_MASK,
                        shape,
                        ...(c.asset_id === "adjustment" || c.effects.length ? { mode: "effects" } : {}),
                      },
                shape === "none" ? "Remove mask" : "Mask shape",
              )
            }
          >
            {name}
          </button>
        ))}
      </div>
      {!m && <p className="property-note">Show only part of the picture, or limit effects to one area.</p>}
      {m && (
        <>
          {c.asset_id !== "adjustment" && (
            <div className="segments" role="group" aria-label="What the mask does">
              {(
                [
                  ["cut", "Hide outside"],
                  ["effects", "Limit effects"],
                ] as const
              ).map(([mode, name]) => (
                <button
                  key={mode}
                  className={m.mode === mode ? "selected" : ""}
                  onClick={() => void set({ mode })}
                >
                  {name}
                </button>
              ))}
            </div>
          )}
          {m.mode === "effects" && (
            <p className="property-note">Color and effects on this clip change only the area inside.</p>
          )}
          {children}
          {asset?.kind === "video" && !c.freeze && m.shape !== "line" && (
            <div className="track-row">
              {progress == null ? (
                <button
                  className="secondary"
                  disabled={!inside}
                  title={
                    inside
                      ? "Moves the mask with what is under it, from the playhead on"
                      : "Move the playhead inside this clip first"
                  }
                  onClick={() => void follow()}
                >
                  <Crosshair size={14} />
                  Follow what's inside
                </button>
              ) : (
                <button
                  className="secondary following"
                  onClick={() => {
                    job.current?.abort();
                    setProgress(null);
                  }}
                >
                  <i style={{ width: progress * 100 + "%" }} />
                  <X size={14} />
                  <span role="status">Following {Math.round(progress * 100)}%</span>
                </button>
              )}
              {animated && (
                <button
                  className="secondary"
                  disabled={!inside || progress != null}
                  onClick={() => void label()}
                >
                  <Type size={14} />
                  Add a title that follows
                </button>
              )}
            </div>
          )}
        </>
      )}
    </>
  );
}

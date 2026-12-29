import { invoke } from "@tauri-apps/api/core";
import { useEffect, useRef, useState } from "react";
import { isTauriRuntime } from "../engine/commandBus";
import { mediaUrl } from "../engine/media";
import { angleTime, camerasAt, cutTo } from "../engine/multicam";
import { velocity } from "../engine/timing";
import { studio, toolProject, useStudioStore as useStudio } from "../store/useStudioStore";
import type { MediaAsset } from "../types";

const desktop = isTauriRuntime();
/** Where this camera's recording is right now, and how fast it is running. */
function clock(assetId: string) {
  const s = studio(),
    now = camerasAt(toolProject(s), s.playheadUs);
  const angle = now?.group.angles.find((a) => a.asset_id === assetId);
  if (!now || !angle) return;
  const rate = s.playing ? velocity(now.clip, s.playheadUs - now.clip.timeline_start_us) * s.rate : 0;
  return { time: angleTime(now.clip, now.group, angle, s.playheadUs), rate };
}

function BrowserAngle({ asset }: { asset: MediaAsset }) {
  const ref = useRef<HTMLVideoElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.src = mediaUrl(asset);
    function follow() {
      const now = clock(asset.id);
      if (!el || !now) return;
      const goal = Math.max(0, Math.min(now.time, asset.duration_us - 1000)) / 1e6;
      const run = now.rate >= 0.0625 && now.rate <= 16;
      if (run && Math.abs(el.playbackRate - now.rate) > 0.01) el.playbackRate = now.rate;
      if (!el.seeking && Math.abs(el.currentTime - goal) > (run ? 0.15 : 0.01)) el.currentTime = goal;
      if (run && el.paused) void el.play().catch(() => {});
      if (!run && !el.paused) el.pause();
    }
    follow();
    el.addEventListener("loadedmetadata", follow);
    const stop = useStudio.subscribe(follow);
    return () => {
      stop();
      el.removeEventListener("loadedmetadata", follow);
      el.pause();
      el.removeAttribute("src");
      el.load();
    };
  }, [asset]);
  return <video ref={ref} muted playsInline preload="auto" aria-hidden />;
}
function NativeAngle({ asset }: { asset: MediaAsset }) {
  const [url, show] = useState("");
  useEffect(() => {
    let busy = false,
      again = false,
      gone = false,
      last = -1,
      current = "";
    async function update() {
      const now = clock(asset.id);
      if (!now || Math.abs(now.time - last) < 10_000) return;
      if (busy) return void (again = true);
      busy = true;
      last = now.time;
      try {
        const data = await invoke<ArrayBuffer>("angle_frame", {
          assetId: asset.id,
          timeUs: Math.max(0, Math.min(now.time, asset.duration_us - 1000)),
          width: 256,
          height: 144,
        });
        if (!gone) {
          URL.revokeObjectURL(current);
          show((current = URL.createObjectURL(new Blob([data], { type: "image/png" }))));
        }
      } catch {
        // The last picture stays until the next one arrives.
      }
      // Leave the decoder free for the main picture while playing.
      if (studio().playing) await new Promise((r) => setTimeout(r, 250));
      busy = false;
      if (again && !gone) {
        again = false;
        void update();
      }
    }
    void update();
    const stop = useStudio.subscribe(() => void update());
    return () => {
      gone = true;
      stop();
      URL.revokeObjectURL(current);
    };
  }, [asset]);
  return url ? <img src={url} alt="" /> : null;
}

/** Every camera of the multicam clip under the playhead. Click one to cut to it. */
export function CameraView() {
  const p = useStudio(toolProject)!;
  const id = useStudio((s) => camerasAt(toolProject(s), s.playheadUs)?.clip.id);
  const clip = id && p.tracks.flatMap((t) => t.clips).find((c) => c.id === id);
  const group = clip && p.multicams?.find((m) => m.id === clip.multicam_id);
  if (!clip || !group) return null;
  return (
    <div className="cameras" role="group" aria-label="Cameras">
      {group.angles.map((angle, i) => {
        const asset = p.assets.find((a) => a.id === angle.asset_id);
        const on = angle.asset_id === clip.asset_id;
        return (
          <button
            key={angle.asset_id}
            aria-pressed={on}
            aria-label={"Cut to " + angle.name}
            title={`Cut to ${angle.name} · ${i + 1}`}
            onClick={() => cutTo(i)}
          >
            {asset &&
              !asset.offline &&
              (desktop ? <NativeAngle asset={asset} /> : <BrowserAngle asset={asset} />)}
            <span>
              <kbd>{i + 1}</kbd>
              {angle.name}
            </span>
          </button>
        );
      })}
    </div>
  );
}

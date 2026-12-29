import { Video } from "lucide-react";
import { useState } from "react";
import { lineUp, multicamEdit } from "../../engine/multicam";
import { studio, useStudioStore as useStudio } from "../../store/useStudioStore";
import { formatSeconds } from "../../engine/demoProject";
import { Modal, Select } from "../ui/Controls";
import { Thumb } from "../ui/Media";

export function MulticamModal() {
  const p = useStudio((s) => s.project!);
  const videos = p.assets.filter((a) => a.kind === "video" && !a.offline);
  const [chosen, choose] = useState<string[]>(() => {
    const picked = p.tracks
      .flatMap((t) => t.clips)
      .filter((c) => p.selected_clip_ids.includes(c.id))
      .map((c) => c.asset_id);
    const ids = videos.map((a) => a.id).filter((id) => picked.includes(id));
    return ids.length > 1 ? ids.slice(0, 9) : [];
  });
  const cameras = chosen.map((id) => videos.find((a) => a.id === id)!).filter(Boolean);
  const [bySound, setBySound] = useState(true);
  const [sound, setSound] = useState("first");
  const [busy, work] = useState(false);
  const [problem, explain] = useState("");
  const heard = cameras.filter((a) => a.has_audio);
  const soundId = sound === "each" ? null : (heard.find((a) => a.id === sound) ?? heard[0])?.id;
  const canMatch = cameras.every((a) => a.has_audio);
  const close = () => studio().setDialog(null);
  async function create() {
    work(true);
    explain("");
    try {
      const angles = await lineUp(cameras, bySound && canMatch);
      // The dialog may have been closed while the sound was compared.
      if (studio().dialog !== "multicam") return;
      const edit = multicamEdit(studio().project!, "Multicam", angles, soundId ?? null, studio().playheadUs);
      const old = new Set(p.tracks.flatMap((t) => t.clips.map((c) => c.id)));
      const done = await studio().dispatch(edit, { label: "Create multicam" });
      const clip = done?.tracks.flatMap((t) => t.clips).find((c) => c.multicam_id && !old.has(c.id));
      if (!clip) return;
      close();
      studio().openInSource(null);
      await studio().select([clip.id]);
      await studio().seek(clip.timeline_start_us);
      studio().pushToast({
        kind: "success",
        title: "Multicam ready",
        detail: "Play, then click a camera under the picture or press its number to cut to it.",
      });
    } catch (e) {
      explain(e instanceof Error ? e.message : String(e));
    } finally {
      work(false);
    }
  }
  return (
    <Modal
      title="Create multicam"
      icon={Video}
      onClose={close}
      footer={
        <>
          <button className="ghost-button" onClick={close}>
            Cancel
          </button>
          <button className="primary" disabled={cameras.length < 2 || busy} onClick={() => void create()}>
            {busy ? "Lining up cameras…" : "Create multicam"}
          </button>
        </>
      }
    >
      <div className="stack">
        <p>Combine recordings of the same moment, then switch between cameras while it plays.</p>
        {videos.length < 2 ? (
          <p className="notice">Import at least two videos of the same moment first.</p>
        ) : (
          <div className="camera-list" role="group" aria-label="Cameras">
            {videos.map((a) => {
              const n = chosen.indexOf(a.id);
              return (
                <button
                  key={a.id}
                  type="button"
                  aria-pressed={n >= 0}
                  disabled={busy || (n < 0 && chosen.length >= 9)}
                  onClick={() => {
                    explain("");
                    choose(n >= 0 ? chosen.filter((id) => id !== a.id) : [...chosen, a.id]);
                  }}
                >
                  <Thumb asset={a} />
                  <span title={a.name}>{a.name}</span>
                  <small>{formatSeconds(a.duration_us)}</small>
                  {n >= 0 && <b>{n + 1}</b>}
                </button>
              );
            })}
          </div>
        )}
        <div className="form-row">
          <label className="field">
            Line up by
            <Select
              label="Line up by"
              value={bySound && canMatch ? "sound" : "start"}
              disabled={busy || !canMatch}
              options={[
                ["sound", "Matching sound"],
                ["start", "Start of each file"],
              ]}
              onChange={(v) => {
                setBySound(v === "sound");
                explain("");
              }}
            />
          </label>
          <label className="field">
            Use the sound of
            <Select
              label="Use the sound of"
              value={sound === "each" || !heard.length ? "each" : soundId!}
              disabled={busy || !heard.length}
              options={[
                ...heard.map((a): [string, string] => [a.id, a.name]),
                ["each", "Whichever camera is shown"],
              ]}
              onChange={setSound}
            />
          </label>
        </div>
        {problem && (
          <p className="notice" role="alert">
            {problem}
          </p>
        )}
      </div>
    </Modal>
  );
}

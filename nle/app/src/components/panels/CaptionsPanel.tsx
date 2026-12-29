import { localFor } from "../../engine/timing";
import { invoke } from "@tauri-apps/api/core";
import { save } from "@tauri-apps/plugin-dialog";
import { AudioWave, CaptionBox } from "../ui/StudioIcons";
import { Download, FileUp, Plus, Trash2 } from "lucide-react";
import { useState } from "react";
import { isTauriRuntime } from "../../engine/commandBus";
import { endOf, formatSeconds, SECOND, titleStyle } from "../../engine/demoProject";
import { chooseFiles, download } from "../../engine/media";
import { patch, studio, useStudioStore as useStudio } from "../../store/useStudioStore";
import { formatTimecode, type Project } from "../../types";
import { IconButton } from "../ui/Button";

export async function addText(text: string, caption = false, style = titleStyle(caption)) {
  const s = studio();
  s.openInSource(null);
  await s.pause();
  let p = studio().project!;
  const at = s.playheadUs;
  let track = p.tracks.find((t) => t.kind === "subtitle" && !t.locked);
  if (!track) {
    p = (await s.dispatch({ type: "add_track", kind: "subtitle" })) ?? p;
    track = p.tracks.find((t) => t.kind === "subtitle" && !t.locked);
  }
  if (!track) return;
  const updated = await s.dispatch({
    type: "add_clip",
    track_id: track.id,
    asset_id: caption ? "subtitle" : "title",
    name: text,
    text,
    timeline_start_us: at,
    duration_us: 3 * SECOND,
    text_style: style,
  });
  const clip = updated?.tracks
    .find((t) => t.id === track.id)
    ?.clips.find((c) => !track!.clips.some((old) => old.id === c.id));
  if (clip) {
    await s.select([clip.id]);
    // An animated title starts out invisible. Show it once it has arrived.
    if (style.animation && style.animation !== "none") await s.seek(at + clip.duration_us / 2);
    patch({ inspector: "Text", inspectorOpen: true, focusedPanel: "inspector" });
    requestAnimationFrame(() => document.querySelector<HTMLTextAreaElement>(".text-editor")?.select());
  }
}
function readClock(value: string) {
  const parts = value.replace(",", ".").split(":").map(Number);
  return Math.round(parts.reduce((acc, n) => acc * 60 + n, 0) * SECOND);
}
export function parseCaptions(input: string) {
  const rows = input
    .replace(/\r/g, "")
    .trim()
    .split(/\n\s*\n/);
  return rows.flatMap((row) => {
    const lines = row.split("\n"),
      at = lines.findIndex((l) => l.includes("-->"));
    if (at < 0) return [];
    const [a, b] = lines[at].split("-->").map((s) => s.trim().split(/\s+/)[0]);
    const start_us = readClock(a),
      end_us = readClock(b),
      text = lines
        .slice(at + 1)
        .join("\n")
        .trim();
    return text && Number.isFinite(end_us) && start_us >= 0 && end_us > start_us
      ? [{ start_us, end_us, text }]
      : [];
  });
}
// Whisper timestamps refer to the uncut source. Intersect each segment
// with all of its uses on the timeline, including split and sped-up clips.
export function timelineCaptions(p: Project) {
  const out: ReturnType<typeof parseCaptions> = [];
  const seen = new Set<string>();
  for (const s of p.transcripts ?? []) {
    if (s.deleted || s.end_us <= s.start_us || !s.text.trim()) continue;
    if (!s.asset_id && !s.clip_id) {
      out.push(s);
      continue;
    }
    for (const t of p.tracks) {
      if (t.kind === "subtitle" || t.muted || !t.visible) continue;
      for (const c of t.clips) {
        if (!c.enabled || c.audio.muted || (s.clip_id ? c.id !== s.clip_id : c.asset_id !== s.asset_id))
          continue;
        // Speech played backwards cannot be read along with.
        if (c.reverse || c.freeze) continue;
        const when = (us: number) => c.timeline_start_us + Math.round(localFor(c, us - c.source_in_us));
        const start_us = Math.max(c.timeline_start_us, when(s.start_us));
        const end_us = Math.min(endOf(c), when(s.end_us));
        const key = [start_us, end_us, s.text].join("/");
        if (end_us - start_us >= 16666 && !seen.has(key)) {
          out.push({ start_us, end_us, text: s.text });
          seen.add(key);
        }
      }
    }
  }
  return out.sort((a, b) => a.start_us - b.start_us);
}

export function CaptionsPanel() {
  const p = useStudio((s) => s.project!),
    busy = useStudio((s) => s.busyAsset);
  const audio = p.assets.filter((a) => a.has_audio);
  const [assetId, source] = useState(audio[0]?.id ?? "");
  const clips = p.tracks
    .filter((t) => t.kind === "subtitle")
    .flatMap((t) => t.clips)
    .filter((c) => c.asset_id === "subtitle" && c.text != null)
    .sort((a, b) => a.timeline_start_us - b.timeline_start_us);
  async function add(segments: ReturnType<typeof parseCaptions>) {
    if (!segments.length) {
      studio().error("No captions found", "Choose an SRT or WebVTT file with timecodes.");
      return;
    }
    let track = p.tracks.find((t) => t.kind === "subtitle" && !t.locked);
    if (!track)
      track = (await studio().dispatch({ type: "add_track", kind: "subtitle" }))?.tracks.find(
        (t) => t.kind === "subtitle" && !t.locked,
      );
    if (!track) return;
    await studio().dispatch({
      type: "batch",
      label: "Add " + segments.length + " captions",
      commands: segments.map((s) => ({
        type: "add_clip",
        asset_id: "subtitle",
        text: s.text,
        text_style: titleStyle(true),
        name: s.text.slice(0, 28),
        track_id: track!.id,
        timeline_start_us: s.start_us,
        duration_us: s.end_us - s.start_us,
      })),
    });
  }
  async function saveCaptions() {
    const stamp = (t: number) => formatTimecode(t).replace(".", ",");
    const data = clips
      .map((c, i) => [i + 1, stamp(c.timeline_start_us) + " --> " + stamp(endOf(c)), c.text].join("\n"))
      .join("\n\n");
    if (isTauriRuntime()) {
      try {
        const path = await save({
          defaultPath: p.name + ".srt",
          filters: [{ name: "SubRip captions", extensions: ["srt"] }],
        });
        if (!path) return;
        await invoke("save_captions", { path, text: data });
        studio().pushToast({ kind: "success", title: "Captions exported", detail: path });
      } catch (e) {
        studio().error("Could not save captions", e);
      }
    } else download(new Blob([data], { type: "text/plain" }), p.name + ".srt");
  }
  return (
    <>
      <div className="library-head">
        <h2>Captions</h2>
        <IconButton label="Export SRT" disabled={!clips.length} onClick={saveCaptions}>
          <Download size={16} />
        </IconButton>
      </div>
      <div className="catalog scroll">
        <button className="secondary" onClick={() => addText("New caption", true)}>
          <Plus size={15} />
          Add at playhead
        </button>
        <button
          className="secondary"
          onClick={async () => {
            const f = (await chooseFiles(".srt,.vtt"))[0];
            if (f) await add(parseCaptions(await f.text()));
          }}
        >
          <FileUp size={15} />
          Import SRT or WebVTT
        </button>
        {isTauriRuntime() && !!audio.length && (
          <>
            <h3>Local transcription</h3>
            <select aria-label="Audio source" value={assetId} onChange={(e) => source(e.target.value)}>
              {audio.map((a) => (
                <option value={a.id} key={a.id}>
                  {a.name}
                </option>
              ))}
            </select>
            <button className="secondary" disabled={!!busy} onClick={() => studio().transcribeAsset(assetId)}>
              <AudioWave size={15} />
              {busy ? "Transcribing…" : "Transcribe with Whisper"}
            </button>
          </>
        )}
        {p.transcripts?.length ? (
          <button
            className="secondary"
            onClick={() => {
              const rows = timelineCaptions(p);
              if (rows.length) void add(rows);
              else
                studio().error(
                  "No matching audio",
                  "Place the transcribed source on an audible track first.",
                );
            }}
          >
            <CaptionBox size={16} />
            Use transcript
          </button>
        ) : null}
        {clips.length > 0 && <h3>On the timeline</h3>}
        {clips.map((c) => (
          <div className="caption-item" key={c.id}>
            <button
              onClick={() => {
                studio().select([c.id]);
                studio().seek(c.timeline_start_us + 1000);
                patch({ inspector: "Text", inspectorOpen: true, focusedPanel: "inspector" });
              }}
            >
              <small>{formatSeconds(c.timeline_start_us)}</small>
              {c.text}
            </button>
            <IconButton
              label="Delete text"
              onClick={() => studio().dispatch({ type: "remove_clip", clip_id: c.id })}
            >
              <Trash2 size={14} />
            </IconButton>
          </div>
        ))}
      </div>
    </>
  );
}

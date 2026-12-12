import { ExportCut } from "../ui/StudioIcons";
import { Check, CircleAlert, Download, Film, LoaderCircle, X } from "lucide-react";
import { useEffect, useState } from "react";
import { isTauriRuntime } from "../../engine/commandBus";
import { duration, formatSeconds, SECOND } from "../../engine/demoProject";
import { studio, useStudioStore as useStudio } from "../../store/useStudioStore";
import { Modal, Select } from "../ui/Controls";
import { Thumb } from "../ui/Media";

const desktop = isTauriRuntime();
const even = (n: number) => Math.max(2, Math.round(n / 2) * 2);
export function ExportModal() {
  const p = useStudio((s) => s.project!);
  const jobs = useStudio((s) => s.exportJobs);
  const { width, height, fps: base } = p.settings;
  const [name, rename] = useState(p.name.replace(/[\\/:*?"<>|]/g, "-"));
  const [fps, setFps] = useState(base),
    [size, setSize] = useState(Math.min(width, height));
  const [quality, setQuality] = useState("High"),
    [range, setRange] = useState(false);
  const [format, pick] = useState("mp4"),
    [encoder, setEncoder] = useState("auto");
  const [formats, setFormats] = useState<string[] | null>(desktop ? ["mp4", "mov", "mkv"] : null);
  const max = duration(p);
  const w = even((size * width) / Math.min(width, height)),
    h = even((size * height) / Math.min(width, height));
  const hasRange =
    p.in_point_us != null && p.out_point_us != null && p.in_point_us < Math.min(max, p.out_point_us);
  const from = range && hasRange ? p.in_point_us! : 0,
    to = range && hasRange ? Math.min(max, p.out_point_us!) : max;
  const visible = p.tracks.filter((t) => t.visible);
  const clips = visible
    .flatMap((t) => t.clips)
    .filter((c) => c.enabled && c.timeline_start_us < to && c.timeline_start_us + c.duration_us > from);
  const media = p.assets.filter((a) => clips.some((c) => c.asset_id === a.id));
  const offline = media.find((a) => a.offline);
  const sound = media.some((a) => a.has_audio);
  const first = media.find((a) => a.kind !== "audio");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (desktop) return;
    let alive = true;
    setFormats(null);
    import("../../engine/export")
      .then((m) => m.browserFormats(w, h, fps, sound))
      .then((list) => {
        if (!alive) return;
        setFormats(list);
        pick((current) => (list.includes(current) ? current : (list[0] ?? "")));
      })
      .catch(() => {
        if (alive) setFormats([]);
      });
    return () => {
      alive = false;
    };
  }, [w, h, fps, sound]);
  const bitrate = Math.max(
    700,
    Math.round(
      (w * h * fps * (quality === "High" ? 0.205 : quality === "Balanced" ? 0.125 : 0.066)) / 100000,
    ) * 100,
  );
  const estimated = Math.max(0.1, (((to - from) / SECOND) * (bitrate + (sound ? 192 : 0))) / 8000);
  const running = jobs.some((j) => j.status === "rendering" || j.status === "queued");
  const problem = !max
    ? "Add media to the timeline first."
    : !clips.length
      ? "This range is empty."
      : offline
        ? "Relink " + offline.name + " before exporting."
        : formats?.length === 0
          ? "Your browser cannot encode this format. Try 720p or export from ReFilm desktop."
          : "";
  const filename = name.trim() + "." + format;
  async function start() {
    setBusy(true);
    try {
      await studio().enqueueExport(quality, filename, w + " × " + h, fps, estimated, {
        width: w,
        height: h,
        fps,
        format,
        encoder,
        video_bitrate_kbps: bitrate,
        audio_bitrate_kbps: 192,
        use_in_out_range: range && hasRange,
        crf: quality === "High" ? 17 : quality === "Balanced" ? 21 : 26,
      });
    } catch (e) {
      studio().error("Export failed", e);
    } finally {
      setBusy(false);
    }
  }
  const sizes = [...new Set([Math.min(width, height), 2160, 1440, 1080, 720, 540, 360])]
    .sort((a, b) => b - a)
    .filter((n) => (n * Math.max(width, height)) / Math.min(width, height) <= 8192);
  return (
    <Modal
      title="Export video"
      icon={ExportCut}
      onClose={() => studio().setDialog(null)}
      footer={
        <>
          <small>{desktop ? "Choose where to save" : "Saves to Downloads"}</small>
          <div className="spacer" />
          <button
            className="primary"
            disabled={!!problem || !formats || !name.trim() || busy || (!desktop && running)}
            onClick={start}
          >
            {busy ? <LoaderCircle size={16} className="spin" /> : <Download size={16} />}
            {!desktop && running ? "Exporting…" : "Export" + (format ? " " + format.toUpperCase() : "")}
          </button>
        </>
      }
    >
      <div className="stack">
        <div className="export-summary">
          {first ? (
            <div className="export-thumb">
              <Thumb asset={first} />
            </div>
          ) : (
            <Film size={22} />
          )}
          <div>
            <h3>
              {w} × {h} &nbsp;·&nbsp; {fps} fps
            </h3>
            <p>
              {formatSeconds(to - from)} &nbsp;·&nbsp; About {estimated.toFixed(1)} MB
            </p>
            <small>
              {desktop
                ? encoder === "auto"
                  ? "Automatic encoder"
                  : encoder
                : format === "webm"
                  ? "VP9"
                  : "H.264"}
              {sound ? " + " + (format === "webm" ? "Opus" : "AAC") : ""} · {(bitrate / 1000).toFixed(1)} Mbps
            </small>
          </div>
        </div>
        <label className="field">
          File name
          <input
            className="field-input"
            value={name}
            maxLength={160}
            onChange={(e) => rename(e.target.value.replace(/[\\/:*?"<>|]/g, "-"))}
          />
        </label>
        <div className="form-row">
          <label className="field">
            Resolution
            <Select
              label="Resolution"
              value={String(size)}
              options={sizes.map((n) => [
                String(n),
                n + "p" + (n === Math.min(width, height) ? " · Original" : ""),
              ])}
              onChange={(n) => setSize(+n)}
            />
          </label>
          <label className="field">
            Frame rate
            <Select
              label="Frame rate"
              value={String(fps)}
              onChange={(n) => setFps(+n)}
              options={[...new Set([base, 24, 25, 30, 50, 60])].map((n) => [String(n), n + " fps"])}
            />
          </label>
        </div>
        <div className="form-row">
          <label className="field">
            Format
            <Select
              label="Format"
              disabled={!formats?.length}
              value={format}
              options={formats ? formats.map((n) => [n, n.toUpperCase()]) : [["mp4", "Checking…"]]}
              onChange={pick}
            />
          </label>
          <label className="field">
            Quality
            <Select
              label="Quality"
              value={quality}
              options={["High", "Balanced", "Compact"]}
              onChange={setQuality}
            />
          </label>
        </div>
        {desktop && (
          <div className="pref">
            <h3>Encoder</h3>
            <Select
              label="Encoder"
              options={[
                ["auto", "Automatic"],
                ["libx264", "H.264 · CPU"],
                ["libx265", "HEVC · CPU"],
              ]}
              value={encoder}
              onChange={setEncoder}
            />
          </div>
        )}
        {hasRange && (
          <div className="pref">
            <h3>Range</h3>
            <Select
              label="Range"
              options={["Entire sequence", "In to out"]}
              value={range ? "In to out" : "Entire sequence"}
              onChange={(n) => setRange(n !== "Entire sequence")}
            />
          </div>
        )}
        {problem && <p className="warning">{problem}</p>}
        {jobs.length > 0 && (
          <div className="jobs" aria-live="polite">
            {jobs.slice(0, 5).map((job) => (
              <div key={job.id} className="job">
                <div className="job-title">
                  {job.status === "done" ? (
                    <Check size={16} />
                  ) : job.status === "error" ? (
                    <CircleAlert size={16} />
                  ) : null}
                  <span>{job.filename}</span>
                  <small>
                    {["rendering", "queued"].includes(job.status)
                      ? Math.round(job.progress) + "%"
                      : job.status}
                  </small>
                  {["rendering", "queued"].includes(job.status) && (
                    <button
                      aria-label="Cancel export"
                      className="icon"
                      onClick={() => studio().cancelExport(job.id)}
                    >
                      <X size={15} />
                    </button>
                  )}
                </div>
                {["rendering", "queued"].includes(job.status) && <progress value={job.progress} max="100" />}
                {job.error && <p className="error">{job.error}</p>}
                {job.status === "done" && job.output_path && <p>{job.output_path}</p>}
              </div>
            ))}
          </div>
        )}
      </div>
    </Modal>
  );
}

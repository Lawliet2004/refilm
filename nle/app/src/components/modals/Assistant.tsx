import { AudioWave, CutAssist, Sequence } from "../ui/StudioIcons";
import { invoke } from "@tauri-apps/api/core";
import { ArrowRight, Check, ChevronsLeftRight, Copy, Eye, Film, LoaderCircle } from "lucide-react";
import { useEffect, useState } from "react";
import {
  compactBrief,
  cutPlan,
  footage,
  localPlan,
  parsePlan,
  quickEdit,
  soundtracks,
  visualTrack,
  type QuickTask,
} from "../../engine/assistant";
import { isTauriRuntime } from "../../engine/commandBus";
import { duration, formatSeconds, SECOND } from "../../engine/demoProject";
import { reviewRows } from "../../engine/review";
import { alignToMusic } from "../../engine/rhythm";
import { patch, studio, useStudioStore as useStudio } from "../../store/useStudioStore";
import { Modal, Select, Switch } from "../ui/Controls";
import { Thumb } from "../ui/Media";

const close = () => studio().setDialog(null);
const desktop = isTauriRuntime();
const tabs = ["Quick edits", "Ask AI", "Generate video", "Connect apps"] as const;

function CodeBlock({ code, label = "Copy" }: { code: string; label?: string }) {
  const [copied, set] = useState(false);
  return (
    <div className="codeblock">
      <pre>{code}</pre>
      <button
        className="secondary"
        onClick={async () => {
          try {
            await navigator.clipboard.writeText(code);
            set(true);
            setTimeout(() => set(false), 1800);
          } catch {
            studio().error("Clipboard unavailable", "Select the text and copy it manually.");
          }
        }}
      >
        {copied ? <Check size={14} /> : <Copy size={14} />}
        {copied ? "Copied" : label}
      </button>
    </div>
  );
}
function Connect() {
  const info = useStudio((s) => s.assistant);
  const [app, set] = useState("Antigravity");
  const path = info.mcp_path;
  const bin = path && "'" + path.replaceAll("'", "'\\''") + "'";
  const snippets: Record<string, string> = {
    Antigravity: JSON.stringify({ mcpServers: { "refilm-studio": { command: path, args: [] } } }, null, 2),
    Codex: "codex mcp add refilm-studio -- " + bin,
    "Claude Code": "claude mcp add --transport stdio refilm-studio -- " + bin,
  };
  return (
    <div className="stack">
      <div>
        <h3>Control this timeline over MCP</h3>
        <p>
          Read the cut, suggest edits, and bring back generated footage. ReFilm sends a compact shot list
          unless the app asks for details.
        </p>
      </div>
      <div className="pref">
        <h3>Desktop app</h3>
        <Select value={app} label="Desktop app" options={Object.keys(snippets)} onChange={set} />
      </div>
      {!desktop ? (
        <p className="notice">
          Open ReFilm desktop to connect {app}. In the browser, use Ask AI to copy a brief and bring the shot
          list back here.
        </p>
      ) : (
        <>
          <div className="status-line">
            <span className={info.listening ? "online" : ""} />
            {info.listening ? "Local editor bridge listening" : "Editor bridge unavailable"}
            <button className="ghost-button" onClick={() => studio().refreshAssistant()}>
              Refresh
            </button>
          </div>
          {path ? (
            <>
              <p>
                {app === "Antigravity"
                  ? "Add this entry to the MCP configuration in Antigravity. Keep your existing servers."
                  : "Run this command in a terminal, then reopen " + app + "."}
              </p>
              <CodeBlock code={snippets[app]} />
              <p>Keep this project open. Ask {app} to read the timeline before it makes a suggestion.</p>
            </>
          ) : (
            <p className="warning">
              Build refilm-mcp in the nle workspace and refresh to get the connection command.
            </p>
          )}
          {info.last_request?.time_ms ? (
            <small>
              Last request from {info.last_request.client} ·{" "}
              {new Date(info.last_request.time_ms).toLocaleTimeString()}
            </small>
          ) : (
            <small>No requests received this session.</small>
          )}
        </>
      )}
    </div>
  );
}
function Mode() {
  const auto = useStudio((s) => s.assistant.automatic);
  return (
    <div className="pref mode-row">
      <div>
        <h3>Automatic edits</h3>
        <p>
          {auto
            ? "Connected tools can change this cut immediately. Undo anytime."
            : "Off. Review and approve each edit before it changes your timeline."}
        </p>
      </div>
      <Switch
        label="Automatic edits"
        checked={auto}
        onChange={(v) =>
          studio()
            .setAutomatic(v)
            .catch((e) => studio().error("Mode change failed", e))
        }
      />
    </div>
  );
}
export function Assistant() {
  const p = useStudio((s) => s.project!),
    info = useStudio((s) => s.assistant);
  const [tab, setTab] = useState<(typeof tabs)[number]>("Quick edits");
  const [task, choose] = useState<QuickTask>("montage");
  const [seconds, length] = useState(15);
  const [conform, fitLength] = useState(true);
  const [sync, snap] = useState(false);
  const [title, include] = useState(false),
    [music, selectMusic] = useState("");
  const soundtrack = p.assets.find((a) => a.id === music);
  const waveform = useStudio((s) => s.waveforms[music]);
  const canSync = !!(
    soundtrack &&
    waveform?.length &&
    waveform.length >= (soundtrack.duration_us / SECOND) * 12
  );
  const [brief, write] = useState(""),
    [answer, paste] = useState("");
  const [generator, prompt] = useState("");
  const [provider, chooseProvider] = useState("Copy and paste");
  const [err, error] = useState("");
  const busy = useStudio((s) => s.planning);
  const [instance, setInstance] = useState("");
  const choices = info.t3_choices ?? [];
  const model = choices.find((c) => c.instance === instance)?.model ?? "";
  const sources = footage(p),
    track = visualTrack(p);
  const quick = tab === "Quick edits",
    ask = tab === "Ask AI",
    gen = tab === "Generate video";
  const montage = (quick && task === "montage") || ask;
  const needsT3 = ask && provider === "T3 Code";
  const providers = ["Copy and paste", ...(info.t3 ? ["T3 Code"] : []), ...(info.codex ? ["Codex"] : [])];
  const preview = info.automatic ? "Apply edit" : "Preview edit";
  const disabled =
    !!busy ||
    (montage && (!sources.length || !track)) ||
    (ask && (!brief.trim() || (provider === "Copy and paste" && !answer.trim()))) ||
    (needsT3 && (!instance.trim() || !model.trim())) ||
    (gen && (!info.generation || !generator.trim()));
  const request = compactBrief(p, brief, seconds);
  useEffect(() => {
    void studio().refreshAssistant();
  }, []);
  useEffect(() => {
    if (err) document.querySelector(".rf-modal-body .error")?.scrollIntoView({ block: "nearest" });
  }, [err]);
  async function submit() {
    if (disabled || studio().planning) return;
    patch({ planning: gen ? "Gemini Omni" : quick ? "Quick edits" : provider });
    error("");
    try {
      if (gen) {
        await invoke("generate_video", { prompt: generator.trim(), revision: p.revision, projectId: p.id });
        await studio().refreshAssistant();
        if (studio().dialog === "assistant") studio().setDialog(studio().assistant.pending ? "review" : null);
        if (!studio().assistant.pending)
          studio().pushToast({ kind: "success", title: "Generated shot added to Project media" });
        return;
      }
      if (montage) {
        let response = answer;
        if (!quick && provider !== "Copy and paste") {
          response = await invoke<string>("plan_edit", {
            prompt: request,
            provider,
            instance: instance.trim(),
            model: model.trim(),
          });
          // Preserve the reply if a shot needs fixing, without a second model call.
          paste(response);
          chooseProvider("Copy and paste");
        }
        const plan = quick ? localPlan(p, seconds) : parsePlan(response);
        if (studio().project?.id !== p.id) throw new Error("The project changed. Create a new plan.");
        const timed = sync && canSync && soundtrack ? alignToMusic(p, plan, soundtrack, waveform) : plan;
        await studio().submit(
          cutPlan(p, timed, music, title, conform),
          quick ? "Quick edits" : provider === "Copy and paste" ? "Imported shot list" : provider,
          p.revision,
        );
      } else if (task !== "montage") await studio().submit(quickEdit(p, task), "Quick edits", p.revision);
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      error(message);
      if (studio().dialog !== "assistant") studio().error("Could not complete the edit", message);
    } finally {
      patch({ planning: null });
    }
  }
  if (busy)
    return (
      <Modal
        title="AI Assist"
        icon={CutAssist}
        onClose={close}
        footer={
          <button className="secondary" onClick={close}>
            Hide
          </button>
        }
      >
        <div className="stack">
          <div className="status-line">
            <LoaderCircle className="spin" size={17} />
            Waiting for {busy}…
          </div>
          <p>
            You can hide this window. Keep ReFilm open. Changing the project or cut will invalidate this
            request.
          </p>
        </div>
      </Modal>
    );
  return (
    <Modal
      title="AI Assist"
      icon={CutAssist}
      wide
      onClose={close}
      footer={
        <>
          <div className="spacer" />
          {tab === "Connect apps" ? (
            <button className="primary" onClick={close}>
              Done
            </button>
          ) : (
            <button className="primary" disabled={disabled} onClick={submit}>
              {gen ? <Film size={15} /> : <CutAssist size={15} />}
              {gen
                ? "Generate video"
                : ask && provider !== "Copy and paste"
                  ? "Send brief & " + (info.automatic ? "apply" : "preview")
                  : preview}
            </button>
          )}
        </>
      }
    >
      <div className="assist-tabs">
        {tabs.map((t) => (
          <button
            className={t === tab ? "current" : ""}
            key={t}
            onClick={() => {
              setTab(t);
              error("");
            }}
          >
            {t}
          </button>
        ))}
      </div>
      <div className="stack">
        {quick && (
          <>
            <div className="assist-options">
              {(
                [
                  ["montage", "Build a rough cut", Sequence],
                  ["gaps", "Close gaps", ChevronsLeftRight],
                  ["fades", "Smooth audio", AudioWave],
                ] as const
              ).map(([key, label, Icon]) => (
                <button
                  key={key}
                  className={task === key ? "selected" : ""}
                  onClick={() => {
                    choose(key);
                    error("");
                  }}
                >
                  <Icon size={20} />
                  {label}
                </button>
              ))}
            </div>
            <p>
              {task === "montage"
                ? "Assemble up to 160 clips in library order, with longer opening and closing shots."
                : task === "gaps"
                  ? "Move clips together on " +
                    (track?.name ?? "the first video track") +
                    ". Other tracks keep their timing."
                  : "Fade the start and end of each audible, unlocked clip. Existing longer fades are preserved."}{" "}
              Runs locally without AI credits.
            </p>
          </>
        )}
        {ask && (
          <>
            <div className="pref">
              <h3>Planner</h3>
              <Select value={provider} onChange={chooseProvider} label="Planner" options={providers} />
            </div>
            {needsT3 && (
              <div className="form-row">
                <label className="field">
                  T3 provider ID
                  <Select
                    label="T3 provider ID"
                    value={instance}
                    options={[["", "Select a provider"], ...choices.map((c) => c.instance)]}
                    onChange={setInstance}
                  />
                </label>
                <label className="field">
                  Model
                  <input
                    readOnly
                    value={model}
                    placeholder="Selected with provider"
                    className="field-input"
                  />
                </label>
              </div>
            )}
            <label className="field">
              Editing brief
              <textarea
                rows={3}
                placeholder="Start at the summit, build the pace, then end with the sunset."
                value={brief}
                onChange={(e) => write(e.target.value)}
                maxLength={1400}
              />
            </label>
            <p>
              Only the brief, filenames and durations go into the prompt.{" "}
              {provider === "Copy and paste"
                ? "Copy it to your AI app, then paste the JSON reply below."
                : "Sending uses your selected account’s quota."}
            </p>
          </>
        )}
        {montage && (
          <>
            {sources.length > 0 ? (
              <div className="shot-row">
                {sources.slice(0, 8).map((a) => (
                  <div key={a.id}>
                    <Thumb asset={a} />
                  </div>
                ))}
              </div>
            ) : (
              <p className="warning">Import video or images to start.</p>
            )}
            <div className="form-row">
              <label className="field">
                Target length
                <Select
                  label="Target length"
                  value={String(seconds)}
                  onChange={(v) => length(+v)}
                  options={[6, 10, 15, 20, 30, 45, 60, 90, 120].map((v) => [String(v), v + " seconds"])}
                />
              </label>
              <label className="field">
                Soundtrack
                <Select
                  label="Soundtrack"
                  value={music}
                  onChange={selectMusic}
                  options={[
                    ["", "Keep existing audio"],
                    ...soundtracks(p).map((a) => [a.id, a.name] as [string, string]),
                  ]}
                />
              </label>
            </div>
            {canSync && (
              <div className="pref">
                <div>
                  <h3>Cut to music</h3>
                  <p>Move cuts up to a quarter second to match nearby audio peaks.</p>
                </div>
                <Switch label="Cut to music" checked={sync} onChange={snap} />
              </div>
            )}
            <div className="pref">
              <h3>Opening title</h3>
              <Switch label="Opening title" checked={title} onChange={include} />
            </div>
            <div className="pref">
              <h3>Trim other tracks to the cut</h3>
              <Switch label="Trim other tracks to the cut" checked={conform} onChange={fitLength} />
            </div>
            <p>
              {track
                ? "Replaces clips on " +
                  [
                    track.name,
                    ...(title
                      ? [
                          p.tracks.find((t) => t.kind === "subtitle" && !t.locked && t.visible)?.name ??
                            "the text track",
                        ]
                      : []),
                    ...(music
                      ? [
                          p.tracks.find((t) => t.kind === "audio" && !t.locked && t.visible && !t.muted)
                            ?.name ?? "the music track",
                        ]
                      : []),
                  ].join(", ") +
                  (conform
                    ? ". Trims excess footage, titles and audio on unlocked tracks."
                    : ". Other tracks keep their timing.")
                : "Unlock a video track first."}
            </p>
            {ask && provider === "Copy and paste" && (
              <>
                <CodeBlock code={request} label="Copy prompt" />
                <label className="field">
                  AI response
                  <textarea
                    rows={3}
                    value={answer}
                    onChange={(e) => paste(e.target.value)}
                    placeholder="Paste JSON shot list"
                    maxLength={64000}
                  />
                </label>
              </>
            )}
          </>
        )}
        {gen && (
          <>
            <div>
              <h3>Create a new source clip</h3>
              <p>
                Describe a shot to render with Gemini Omni. The finished video comes back to Project media for
                review.
              </p>
            </div>
            <textarea
              rows={4}
              aria-label="Video prompt"
              value={generator}
              onChange={(e) => prompt(e.target.value)}
              placeholder="A slow aerial push over a mountain lake at sunset…"
              maxLength={1600}
            />
            {!info.generation && (
              <p className="notice">
                Direct generation requires ReFilm desktop and a separate GEMINI_API_KEY at launch. Connected
                tools can also bring a generated video into ReFilm over MCP.
              </p>
            )}
            <p>
              Direct generation uses a separate Google API billing account. It does not use a T3 subscription.
              Only the prompt is sent.
            </p>
          </>
        )}
        {tab === "Connect apps" && <Connect />}
        {!!err && (
          <p className="error" role="alert">
            {err}
          </p>
        )}
        <Mode />
      </div>
    </Modal>
  );
}
export function Review() {
  const draft = useStudio((s) => s.assistant.pending),
    p = useStudio((s) => s.project!);
  if (!draft) return null;
  const changes = reviewRows(p, draft.preview);
  const stale = draft.base_revision !== p.revision;
  const original = new Set(p.assets.map((a) => a.id));
  const added = draft.preview.assets.filter((a) => !original.has(a.id));
  const files = new Map(draft.preview.assets.map((a) => [a.id, a]));
  const assets = added.length
    ? added
    : draft.preview.tracks
        .filter((t) => t.kind === "video" && t.visible)
        .flatMap((t) => t.clips.filter((c) => c.enabled))
        .slice(0, 8)
        .map((c) => files.get(c.asset_id))
        .filter((a) => !!a);
  const title =
    draft.changes.length === 1 && changes.length === 1 ? "Update " + changes[0].label : draft.summary;
  return (
    <Modal
      title="Review edit"
      onClose={close}
      icon={CutAssist}
      wide
      footer={
        <>
          <button className="ghost-button" onClick={() => studio().resolve(false)}>
            Dismiss
          </button>
          <div className="spacer" />
          <button
            className="secondary"
            disabled={stale}
            onClick={() => {
              void studio().audition("after", true);
            }}
          >
            <Eye size={15} />
            Compare
          </button>
          <button className="primary" disabled={stale} onClick={() => studio().resolve(true)}>
            <Check size={15} />
            Apply edit
          </button>
        </>
      }
    >
      <div className="stack">
        <div>
          <h2>{title}</h2>
          <p>
            {draft.client} · {draft.changes.length} change{draft.changes.length === 1 ? "" : "s"}
          </p>
        </div>
        {!!assets.length && (
          <div className="shot-row">
            {assets.slice(0, 8).map((a, i) => (
              <div key={i}>
                <Thumb asset={a} />
              </div>
            ))}
          </div>
        )}
        <div className="pref">
          <h3>Timeline length</h3>
          <div className="mono status-line">
            {formatSeconds(duration(p))}
            <ArrowRight size={15} />
            {formatSeconds(duration(draft.preview))}
          </div>
        </div>
        {!!changes.length && (
          <div className="review-list">
            {changes.map(({ label, detail }, i) => (
              <div className="review-item" key={i}>
                <strong>{label}</strong>
                <span>{detail}</span>
              </div>
            ))}
          </div>
        )}
        <p className={stale ? "warning" : ""}>
          {stale
            ? "Your timeline has changed. Dismiss this proposal and request a new one."
            : "Your current cut stays unchanged until you apply this edit. You can undo it in one step."}
        </p>
      </div>
    </Modal>
  );
}

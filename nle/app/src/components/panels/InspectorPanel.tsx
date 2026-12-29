import { Grade } from "../ui/StudioIcons";
import {
  Activity,
  ChevronDown,
  ChevronRight,
  Diamond,
  FlipHorizontal2,
  FlipVertical2,
  RotateCcw,
  RotateCw,
  Settings2,
  SlidersHorizontal,
  Snowflake,
  Trash2,
  Volume2,
} from "lucide-react";
import { open } from "@tauri-apps/plugin-dialog";
import { useEffect, useState, type ReactNode } from "react";
import { duckMusic, freezeFrame, normalizeAudio, toggleReverse } from "../../engine/actions";
import { isTauriRuntime } from "../../engine/commandBus";
import { clamp, DEFAULT_COLOR, DEFAULT_TRANSFORM, SECOND, titleStyle } from "../../engine/demoProject";
import { property } from "../../engine/frame";
import { effectKind, effectKinds } from "../../engine/effects";
import { layoutEdit, layouts } from "../../engine/layouts";
import { saveLut } from "../../engine/lut";
import { chooseFiles } from "../../engine/media";
import { pluginsWork } from "../../engine/plugins";
import { RAMP, rampOf } from "../../engine/timing";
import { effectEdit, propertyEdit } from "../../engine/properties";
import {
  findSelectedClip,
  patch,
  studio,
  toolProject,
  useStudioStore as useStudio,
  type Edit,
  type InspectorTab,
} from "../../store/useStudioStore";
import type { Clip, ColorGrade, Easing, Effect, Mask, PluginParam, TextStyle, Transform } from "../../types";
import { IconButton } from "../ui/Button";
import { Numeric, Range, Select, Switch } from "../ui/Controls";
import { MaskSection } from "../MaskSection";
import { RampEditor } from "../RampEditor";
import { transitions } from "./EffectsPanel";

function Section({
  name,
  children,
  reset,
  collapsed = false,
}: {
  name: string;
  children: ReactNode;
  reset?: () => void;
  collapsed?: boolean;
}) {
  const [open, toggle] = useState(!collapsed);
  return (
    <section className="property-section">
      <div className="section-title">
        <button aria-expanded={open} onClick={() => toggle(!open)}>
          {open ? <ChevronDown size={15} /> : <ChevronRight size={15} />}
          <h3>{name}</h3>
        </button>
        {reset && open && (
          <IconButton size="xs" label={"Reset " + name.toLowerCase()} onClick={reset}>
            <RotateCcw size={14} />
          </IconButton>
        )}
      </div>
      {open && <div className="property-list">{children}</div>}
    </section>
  );
}
function Row({ label, children, extra }: { label: string; children: ReactNode; extra?: ReactNode }) {
  return (
    <div className="property-row">
      <span>{label}</span>
      <div className="values">{children}</div>
      {extra ?? <i className="key-gap" />}
    </div>
  );
}
function Key({
  clip,
  keys,
  label,
  value,
  values,
}: {
  clip: Clip;
  keys: string[];
  /** The same, for several keys at once. */
  values?: number[];
  label: string;
  /** The setting without animation, for values that are not part of the clip itself. */
  value?: number;
}) {
  const local = (s: { playheadUs: number }) =>
    clamp(s.playheadUs - clip.timeline_start_us, 0, clip.duration_us);
  const on = useStudio((s) =>
    keys.some((key) => clip.keyframes[key]?.some((k) => Math.abs(k.time_us - local(s)) < 1000)),
  );
  function toggle() {
    const time = local(studio());
    const commands = keys.map((key, i) => {
      const [part, attr] = key.split(".");
      const props = (part === "transform"
        ? clip.transform
        : part === "audio"
          ? clip.audio
          : clip.color) as unknown as Record<string, number>;
      return {
        type: on ? "remove_keyframe" : "set_keyframe",
        clip_id: clip.id,
        property: key,
        value: property(clip, key, time, values?.[i] ?? value ?? props[attr]),
        local_time_us: on
          ? (clip.keyframes[key]?.find((k) => Math.abs(k.time_us - time) < 1000)?.time_us ?? time)
          : time,
        easing: "ease_in_out",
      };
    });
    void studio().dispatch({
      type: "batch",
      label: (on ? "Remove " : "Add ") + label.toLowerCase() + " keyframe",
      commands,
    });
  }
  return (
    <IconButton
      size="xs"
      className="diamond"
      label={(on ? "Remove " : "Add ") + label.toLowerCase() + " keyframe"}
      active={on}
      onClick={toggle}
    >
      <Diamond size={13} fill={on ? "currentColor" : "none"} />
    </IconButton>
  );
}

const easings: [Easing, string][] = [
  ["ease_in_out", "Smooth"],
  ["linear", "Steady"],
  ["ease_in", "Start slowly"],
  ["ease_out", "End slowly"],
  ["hold", "Jump"],
];
const words = (s: string) => s.charAt(0).toUpperCase() + s.slice(1).replaceAll("_", " ");
const animatedNames: Record<string, string> = {
  "transform.scale_x": "Scale",
  "transform.x": "Position",
  "transform.rotation_deg": "Rotation",
  "transform.opacity": "Opacity",
  "audio.gain": "Gain",
  "mask.x": "Mask position",
  "mask.width": "Mask size",
  "mask.rotation_deg": "Mask rotation",
  "mask.feather": "Mask edge",
};
/** Pairs that are always animated together, listed under the first name. */
const partners: Record<string, string> = {
  "transform.scale_x": "transform.scale_y",
  "transform.x": "transform.y",
  "mask.x": "mask.y",
  "mask.width": "mask.height",
};
function Animation({ clip }: { clip: Clip }) {
  const names = Object.keys(clip.keyframes).filter(
    (k) => k !== RAMP && clip.keyframes[k].length && !Object.values(partners).some((p) => p === k),
  );
  if (!names.length) return null;
  const both = (name: string) => [name, partners[name]].filter((n) => clip.keyframes[n]?.length);
  const run = (name: string, label: string, easing?: string) =>
    void studio().dispatch({
      type: "batch",
      label,
      commands: both(name).flatMap((property) =>
        clip.keyframes[property].map((k) => ({
          type: easing ? "set_keyframe" : "remove_keyframe",
          clip_id: clip.id,
          property,
          local_time_us: k.time_us,
          value: k.value,
          easing,
        })),
      ),
    });
  return (
    <Section name="Animation">
      {names.map((name) => {
        const fx = clip.effects.find((e) => name.startsWith(`effect.${e.id}.`));
        const label = fx
          ? (effectKinds[effectKind(fx.kind)]?.name ??
            studio().project?.plugins?.find((x) => "plugin:" + x.id === fx.kind)?.name ??
            fx.kind)
          : (animatedNames[name] ?? words(name.split(".")[1]));
        return (
          <Row
            key={name}
            label={label}
            extra={
              <IconButton
                size="xs"
                label={"Remove " + label.toLowerCase() + " animation"}
                onClick={() => run(name, "Remove " + label.toLowerCase() + " animation")}
              >
                <Trash2 size={13} />
              </IconButton>
            }
          >
            <Select
              label={label + " easing"}
              value={clip.keyframes[name][0].easing}
              options={easings}
              onChange={(easing) => run(name, "Change easing", easing)}
            />
          </Row>
        );
      })}
    </Section>
  );
}

function EffectList({ clip: c }: { clip: Clip }) {
  const time = useStudio((s) => (Object.keys(c.keyframes).length ? s.playheadUs : 0)) - c.timeline_start_us;
  const send = (fx: Effect, type: string, fields: Edit, label: string) =>
    void studio().dispatch({ type, clip_id: c.id, effect_id: fx.id, ...fields }, { label });
  const slider = (fx: Effect, name: string, label: string, fallback: number, unit = 1) => {
    const key = `effect.${fx.id}.${name}`;
    const own = typeof fx.params[name] === "number" ? (fx.params[name] as number) : fallback;
    const change = (n: number) => effectEdit(c, fx, name, n / unit, studio().playheadUs);
    return (
      <Slider
        label={label}
        value={property(c, key, time, own) * unit}
        min={0}
        max={100}
        unit="%"
        update={(n) => void studio().dispatch(change(n).command, { label: "Adjust effect" })}
        preview={(n) => patch({ liveClip: change(n).preview })}
        extra={<Key clip={c} keys={[key]} label={label} value={own} />}
      />
    );
  };
  const plugins = useStudio((s) => toolProject(s)?.plugins);
  const pluginSlider = (fx: Effect, s: PluginParam) => {
    const { min = 0, max = 100 } = s;
    const own = typeof fx.params[s.id] === "number" ? (fx.params[s.id] as number) : s.default;
    const change = (n: number) => effectEdit(c, fx, s.id, n, studio().playheadUs);
    const key = `effect.${fx.id}.${s.id}`;
    return (
      <Slider
        key={s.id}
        label={s.name}
        value={property(c, key, time, own)}
        min={min}
        max={max}
        step={max - min <= 5 ? 0.01 : max - min <= 20 ? 0.1 : 1}
        update={(n) => void studio().dispatch(change(n).command, { label: "Adjust effect" })}
        preview={(n) => patch({ liveClip: change(n).preview })}
        extra={<Key clip={c} keys={[key]} label={s.name} value={own} />}
      />
    );
  };
  return (
    <Section name="Applied effects">
      {c.effects.map((fx) => {
        const kind = effectKind(fx.kind),
          info = effectKinds[kind],
          plugin = plugins?.find((x) => "plugin:" + x.id === kind),
          name = info?.name ?? plugin?.name ?? (kind.startsWith("plugin:") ? "Missing plugin" : fx.kind);
        return (
          <div className={"effect-item" + (fx.enabled ? "" : " off")} key={fx.id}>
            <div className="effect-head">
              <b title={info?.about ?? plugin?.about}>{name}</b>
              <Switch
                label={(fx.enabled ? "Turn off " : "Turn on ") + name.toLowerCase()}
                checked={fx.enabled}
                onChange={(enabled) => send(fx, "update_effect", { enabled }, "Switch " + name.toLowerCase())}
              />
              <IconButton
                size="xs"
                label={"Remove " + name.toLowerCase()}
                onClick={() => send(fx, "remove_effect", {}, "Remove " + name.toLowerCase())}
              >
                <Trash2 size={13} />
              </IconButton>
            </div>
            {kind.startsWith("plugin:") &&
              (plugin ? (
                <>
                  {!pluginsWork() && (
                    <p className="property-note">
                      Plugins need graphics acceleration, which is turned off here.
                    </p>
                  )}
                  {(plugin.params ?? []).map((s) => pluginSlider(fx, s))}
                </>
              ) : (
                <p className="property-note">This plugin is not in the project, so it has no effect.</p>
              ))}
            {info?.amount != null &&
              typeof fx.params.radius !== "number" &&
              slider(fx, "amount", "Amount", 50)}
            {kind === "chroma_key" && (
              <>
                <Row label="Color">
                  <input
                    type="color"
                    aria-label="Color to remove"
                    value={String(fx.params.color ?? "#00d933")}
                    onChange={(e) =>
                      send(fx, "update_effect", { params: { color: e.target.value } }, "Change screen color")
                    }
                  />
                </Row>
                {slider(fx, "similarity", "Range", 0.32, 100)}
                {slider(fx, "smoothness", "Soft edge", 0.12, 100)}
              </>
            )}
          </div>
        );
      })}
      <button className="secondary" onClick={() => studio().setTab("Effects")}>
        {c.effects.length ? "Add another effect" : "Add an effect"}
      </button>
    </Section>
  );
}

interface SliderProps {
  label: string;
  value: number;
  min: number;
  max: number;
  step?: number;
  unit?: string;
  update: (n: number) => void;
  extra?: ReactNode;
  preview?: (value: number) => void;
}
function Slider({ label, value, unit, min, max, step = 1, update, extra, preview }: SliderProps) {
  const [temp, draft] = useState<number | null>(null);
  const shown = temp ?? value;
  function commit(n: number) {
    draft(null);
    update(n);
  }
  return (
    <Row label={label} extra={extra}>
      <Range
        label={label}
        value={shown}
        min={min}
        max={max}
        step={step}
        onChange={(n) => {
          draft(n);
          preview?.(n);
        }}
        onCommit={commit}
      />
      <Numeric
        label={label + " value"}
        value={shown}
        min={min}
        max={max}
        step={step}
        unit={unit}
        onChange={commit}
        onScrub={(n) => {
          draft(n);
          preview?.(n);
        }}
      />
    </Row>
  );
}
const transitionName = (kind?: string) => Object.keys(transitions).find((name) => transitions[name] === kind);
function ClipProperties({ clip: c, tab }: { clip: Clip; tab: InspectorTab }) {
  const p = useStudio(toolProject)!;
  const props = c.transform;
  const { width: w, height: h } = p.settings;
  const rotation = props.rotation_deg;
  const key = (label: string, ...keys: string[]) => <Key clip={c} keys={keys} label={label} />;
  const edit = (type: string, fields: Edit) => studio().dispatch({ type, clip_id: c.id, ...fields });
  const transform = (t: Partial<Transform>) =>
    studio().dispatch(propertyEdit(c, "transform", t, studio().playheadUs).command);
  const mask = (mask: Partial<Mask>) =>
    studio().dispatch(propertyEdit(c, "mask", mask, studio().playheadUs).command, { label: "Adjust mask" });
  const color = (color: Partial<ColorGrade>) =>
    studio().dispatch(propertyEdit(c, "color", color, studio().playheadUs).command);
  const audio = (audio: Partial<Clip["audio"]>) =>
    studio().dispatch(propertyEdit(c, "audio", audio, studio().playheadUs).command);
  const crop = c.crop ?? { left: 0, right: 0, top: 0, bottom: 0, feather: 0 };
  const textStyle = c.text_style ?? titleStyle(c.asset_id === "subtitle");
  const style = (s: Partial<TextStyle>) =>
    edit("update_clip_text", { style: { ...textStyle, ...s }, text: c.text });
  const scale = (x: number) => ({
    scale_x: (Math.sign(props.scale_x || 1) * x) / 100,
    scale_y: (Math.sign(props.scale_y || 1) * x) / 100,
  });
  const [text, setText] = useState(c.text ?? "");
  useEffect(() => setText(c.text ?? ""), [c.text]);
  const preview = (key: "transform" | "color" | "mask", prop: (n: number) => object) => (value: number) => {
    const fields = prop(value);
    patch({ liveClip: propertyEdit(c, key, fields, studio().playheadUs).preview });
  };
  const timeline = useStudio((s) => (Object.keys(c.keyframes).length ? s.playheadUs : 0));
  const scopes = useStudio((s) => s.inspectorOpen && s.upper === "scopes");
  const kf = (name: string, fallback: number) => property(c, name, timeline - c.timeline_start_us, fallback);
  const track = p.tracks.find((t) => t.clips.some((item) => item.id === c.id));
  const adjustment = c.asset_id === "adjustment";
  const media = p.assets.find((a) => a.id === c.asset_id);
  const group = p.multicams?.find((m) => m.id === c.multicam_id);
  const controls = (
    <Section name="Transform" reset={() => transform({ ...DEFAULT_TRANSFORM, opacity: props.opacity })}>
      {media && (
        <div className="layouts" role="group" aria-label="Layout">
          {layouts.map((l) => (
            <button
              key={l.name}
              aria-label={l.name}
              title={l.name}
              onClick={() => void studio().dispatch(layoutEdit(p, c, l, studio().playheadUs))}
            >
              <i
                style={{
                  left: l.box[0] + "%",
                  top: l.box[1] + "%",
                  width: l.box[2] + "%",
                  height: l.box[3] + "%",
                }}
              />
            </button>
          ))}
        </div>
      )}
      <Slider
        label="Scale"
        value={Math.abs(kf("transform.scale_x", props.scale_x)) * 100}
        min={5}
        max={300}
        unit="%"
        update={(v) => transform(scale(v))}
        preview={preview("transform", scale)}
        extra={key("Scale", "transform.scale_x", "transform.scale_y")}
      />
      <Row label="Position" extra={key("Position", "transform.x", "transform.y")}>
        <Numeric
          label="Position X"
          prefix="X"
          value={Math.round(kf("transform.x", props.x) * w)}
          onChange={(x) => transform({ x: x / w })}
        />
        <Numeric
          label="Position Y"
          prefix="Y"
          value={Math.round(kf("transform.y", props.y) * h)}
          onChange={(y) => transform({ y: y / h })}
        />
      </Row>
      <Slider
        label="Rotation"
        min={-180}
        max={180}
        value={kf("transform.rotation_deg", rotation)}
        unit="°"
        update={(rotation_deg) => transform({ rotation_deg })}
        preview={preview("transform", (rotation_deg) => ({ rotation_deg }))}
        extra={key("Rotation", "transform.rotation_deg")}
      />
      <Row label="Flip & rotate">
        <div className="flip-buttons">
          <IconButton
            label="Flip horizontal"
            active={props.scale_x < 0}
            onClick={() => transform({ scale_x: -props.scale_x })}
          >
            <FlipHorizontal2 size={17} />
          </IconButton>
          <IconButton
            label="Flip vertical"
            active={props.scale_y < 0}
            onClick={() => transform({ scale_y: -props.scale_y })}
          >
            <FlipVertical2 size={17} />
          </IconButton>
          <IconButton
            label="Rotate left 90 degrees"
            onClick={() => transform({ rotation_deg: ((rotation + 450) % 360) - 180 })}
          >
            <RotateCcw size={15} />
          </IconButton>
          <IconButton
            label="Rotate right 90 degrees"
            onClick={() => transform({ rotation_deg: ((rotation + 630) % 360) - 180 })}
          >
            <RotateCw size={15} />
          </IconButton>
        </div>
      </Row>
    </Section>
  );
  if (tab === "Audio")
    return (
      <>
        <Section name="Volume" reset={() => audio({ gain: 1, pan: 0, muted: false })}>
          <Slider
            label="Gain"
            min={0}
            max={200}
            unit="%"
            value={kf("audio.gain", c.audio.gain) * 100}
            update={(v) => audio({ gain: v / 100 })}
            extra={key("Gain", "audio.gain")}
          />
          <Slider
            label="Pan"
            min={-100}
            max={100}
            value={c.audio.pan * 100}
            update={(v) => audio({ pan: v / 100 })}
          />
          <Row label="Mute">
            <Switch label="Mute clip" checked={c.audio.muted} onChange={(muted) => audio({ muted })} />
          </Row>
        </Section>
        <Section name="Fades" reset={() => audio({ fade_in_us: 0, fade_out_us: 0 })}>
          {(["fade_in_us", "fade_out_us"] as const).map((name, i) => (
            <Slider
              key={name}
              label={i ? "Fade out" : "Fade in"}
              min={0}
              max={Math.min(10, c.duration_us / SECOND)}
              step={0.1}
              unit="s"
              value={c.audio[name] / SECOND}
              update={(v) => audio({ [name]: Math.round(v * SECOND) })}
            />
          ))}
        </Section>
        <button className="secondary inspect-action" onClick={() => normalizeAudio([c])}>
          Even out volume
        </button>
        {track?.kind === "audio" && (
          <button
            className="secondary inspect-action"
            title="Turns this clip down while other tracks are audible, and back up in the gaps."
            onClick={() => duckMusic(c)}
          >
            Lower under other sound
          </button>
        )}
        <Animation clip={c} />
        <button className="secondary inspect-action" onClick={() => studio().showPanel("mixer")}>
          <SlidersHorizontal size={15} />
          Open mixer
        </button>
      </>
    );
  if (tab === "Color")
    return (
      <>
        <Section name="Color adjustment" reset={() => color(DEFAULT_COLOR)}>
          {(["exposure", "contrast", "saturation", "temperature", "tint", "vignette"] as const).map(
            (name, i) => {
              const label = name.charAt(0).toUpperCase() + name.slice(1);
              const ev = name === "exposure",
                unit = ev ? 1 : 100;
              return (
                <Slider
                  key={name}
                  label={label}
                  value={kf("color." + name, c.color[name]) * unit}
                  min={[-2, 0, 0, -100, -100, 0][i]}
                  max={[2, 200, 200, 100, 100, 100][i]}
                  step={ev ? 0.05 : 1}
                  update={(v) => color({ [name]: v / unit })}
                  preview={preview("color", (v) => ({ [name]: v / unit }))}
                  extra={i < 4 ? key(label, "color." + name) : undefined}
                />
              );
            },
          )}
        </Section>
        <Section name="Light & detail" collapsed>
          {(["shadows", "highlights", "whites", "blacks", "vibrance", "sharpen"] as const).map((n) => (
            <Slider
              key={n}
              label={n[0].toUpperCase() + n.slice(1)}
              value={c.color[n] * 100}
              min={n === "sharpen" ? 0 : -100}
              max={100}
              update={(v) => color({ [n]: v / 100 })}
              preview={preview("color", (v) => ({ [n]: v / 100 }))}
            />
          ))}
        </Section>
        <Section name="LUT" collapsed={!c.color.lut_path}>
          {c.color.lut_path ? (
            <>
              <Slider
                label="Strength"
                value={c.color.lut_strength * 100}
                min={0}
                max={100}
                unit="%"
                update={(v) => color({ lut_strength: v / 100 })}
              />
              <button className="secondary" onClick={() => color({ lut_path: null })}>
                Remove {c.color.lut_path.split(/[\\/]/).pop()}
              </button>
            </>
          ) : (
            <button
              className="secondary"
              onClick={async () => {
                try {
                  const path = isTauriRuntime()
                    ? await open({ filters: [{ name: "Color lookup table", extensions: ["cube"] }] })
                    : await chooseFiles(".cube").then(([file]) => file && saveLut(file));
                  if (typeof path === "string") void color({ lut_path: path, lut_strength: 1 });
                } catch (e) {
                  studio().error("Could not use this LUT", e);
                }
              }}
            >
              Choose a .cube file
            </button>
          )}
        </Section>
        {!scopes && (
          <button className="secondary inspect-action" onClick={() => studio().setWorkspace("color")}>
            <Activity size={15} />
            Video scopes
          </button>
        )}
        <button className="secondary inspect-action" onClick={() => studio().setTab("Filters")}>
          <Grade size={15} />
          Browse filters
        </button>
      </>
    );
  if (tab === "Speed" && c.freeze)
    return (
      <p className="notice">
        This clip holds a single frame. Drag its edge on the timeline to change how long it stays.
      </p>
    );
  if (tab === "Speed")
    return (
      <>
        <Section name="Playback speed" reset={() => edit("set_clip_speed", { speed: 1 })}>
          <Slider
            label="Speed"
            value={c.speed}
            unit="×"
            min={0.1}
            max={8}
            step={0.05}
            update={(speed) => edit("set_clip_speed", { speed })}
          />
          <div className="segments">
            {[0.25, 0.5, 1, 1.5, 2, 4].map((speed) => (
              <button
                key={speed}
                className={c.speed === speed ? "selected" : ""}
                onClick={() => edit("set_clip_speed", { speed })}
              >
                {speed}×
              </button>
            ))}
          </div>
          <Row label="Duration">
            <Numeric
              label="Clip duration"
              value={c.duration_us / SECOND}
              min={0.05}
              step={0.05}
              unit="s"
              onChange={(v) => edit("rate_stretch_clip", { new_duration_us: Math.round(v * SECOND) })}
            />
          </Row>
          {media && media.kind !== "image" && (
            <Row label="Play backwards">
              <Switch label="Play backwards" checked={!!c.reverse} onChange={() => void toggleReverse(c)} />
            </Row>
          )}
        </Section>
        {media && media.kind !== "image" && (
          <Section
            name="Speed ramp"
            reset={rampOf(c) ? () => edit("set_speed_ramp", { points: [] }) : undefined}
          >
            <RampEditor clip={c} />
          </Section>
        )}
        {track?.kind === "video" && media?.kind === "video" && (
          <button className="secondary inspect-action" onClick={() => freezeFrame(c)}>
            <Snowflake size={14} />
            Freeze frame at playhead
          </button>
        )}
      </>
    );
  if (tab === "Text")
    return (
      <>
        <Section name="Text" reset={() => style(titleStyle(c.asset_id === "subtitle"))}>
          <textarea
            className="text-editor"
            aria-label="Text content"
            value={text}
            onChange={(e) => {
              setText(e.target.value);
              patch({ liveClip: { ...c, text: e.target.value } });
            }}
            onBlur={() => {
              if (c.text !== text) void edit("update_clip_text", { text, style: textStyle });
              else patch({ liveClip: null });
            }}
          />
          <Slider
            label="Font size"
            value={textStyle.font_size}
            min={12}
            max={200}
            update={(font_size) => style({ font_size })}
          />
          <Row label="Color">
            <input
              type="color"
              aria-label="Text color"
              value={textStyle.color}
              onChange={(e) => style({ color: e.target.value })}
            />
            <Select
              label="Text alignment"
              value={textStyle.align}
              options={[
                ["left", "Left"],
                ["center", "Center"],
                ["right", "Right"],
              ]}
              onChange={(align) => style({ align: align as TextStyle["align"] })}
            />
          </Row>
          <Row label="Font">
            <Select
              label="Font"
              value={textStyle.font ?? "sans"}
              options={[
                ["sans", "Clean"],
                ["serif", "Classic"],
                ["mono", "Typewriter"],
              ]}
              onChange={(font) => style({ font: font as TextStyle["font"] })}
            />
          </Row>
          <Row label="Animation">
            <Select
              label="Text animation"
              value={textStyle.animation ?? "none"}
              options={[
                ["none", "None"],
                ["fade", "Fade"],
                ["rise", "Rise"],
                ["pop", "Pop"],
                ["typewriter", "Letter by letter"],
              ]}
              onChange={async (animation) => {
                await style({ animation: animation as TextStyle["animation"] });
                // Its first frame is often empty, so show the title once it has arrived.
                void studio().seek(c.timeline_start_us + c.duration_us / 2);
              }}
            />
          </Row>
          <Slider
            label="Outline"
            value={textStyle.stroke_width}
            min={0}
            max={20}
            step={0.5}
            update={(stroke_width) => style({ stroke_width })}
          />
          {textStyle.stroke_width > 0 && (
            <Row label="Outline color">
              <input
                type="color"
                aria-label="Outline color"
                value={textStyle.stroke_color ?? "#14141c"}
                onChange={(e) => style({ stroke_color: e.target.value })}
              />
            </Row>
          )}
          <Slider
            label="Shadow"
            value={(textStyle.shadow ?? 0.55) * 100}
            min={0}
            max={100}
            unit="%"
            update={(v) => style({ shadow: v / 100 })}
          />
          <Slider
            label="Backdrop"
            value={textStyle.bg_opacity * 100}
            min={0}
            max={100}
            unit="%"
            update={(v) => style({ bg_opacity: v / 100 })}
          />
          <Slider
            label="Vertical"
            value={textStyle.position_y * 100}
            min={0}
            max={100}
            unit="%"
            update={(v) => style({ position_y: v / 100 })}
          />
        </Section>
        {controls}
      </>
    );
  return (
    <>
      {adjustment && (
        <p className="notice">Effects and color on this layer change every video track below it.</p>
      )}
      {!adjustment && controls}
      <EffectList clip={c} />
      <Section
        name="Blending"
        reset={() => {
          void studio().dispatch({
            type: "batch",
            label: "Reset blending",
            commands: [
              ...(c.keyframes["transform.opacity"] ?? []).map((k) => ({
                type: "remove_keyframe",
                clip_id: c.id,
                property: "transform.opacity",
                local_time_us: k.time_us,
              })),
              { type: "update_transform", clip_id: c.id, transform: { opacity: 1 } },
              { type: "set_clip_blend_mode", clip_id: c.id, blend_mode: "normal" },
            ],
          });
        }}
      >
        {!adjustment && (
          <Row label="Blend mode">
            <Select
              label="Blend mode"
              value={c.blend_mode}
              options={[
                ["normal", "Normal"],
                ["multiply", "Multiply"],
                ["screen", "Screen"],
                ["overlay", "Overlay"],
                ["add", "Add"],
                ["soft_light", "Soft light"],
                ["difference", "Difference"],
              ]}
              onChange={(blend_mode) => edit("set_clip_blend_mode", { blend_mode })}
            />
          </Row>
        )}
        <Slider
          label="Opacity"
          min={0}
          max={100}
          value={kf("transform.opacity", props.opacity) * 100}
          unit="%"
          update={(v) => transform({ opacity: v / 100 })}
          preview={preview("transform", (v) => ({ opacity: v / 100 }))}
          extra={key("Opacity", "transform.opacity")}
        />
      </Section>
      {group && (
        <Section name="Multicam">
          <Row label="Camera">
            <Select
              label="Camera"
              value={c.asset_id}
              options={group.angles.map((a): [string, string] => [a.asset_id, a.name])}
              onChange={(asset_id) => edit("switch_angle", { asset_id })}
            />
          </Row>
        </Section>
      )}
      <Section name="Mask" collapsed={!c.mask}>
        <MaskSection clip={c} asset={media}>
          {c.mask && (
            <>
              {c.mask.shape !== "line" &&
                (["width", "height"] as const).map((n) => (
                  <Slider
                    key={n}
                    label={n === "width" ? "Width" : "Height"}
                    unit="%"
                    min={2}
                    max={150}
                    value={kf("mask." + n, c.mask![n]) * 100}
                    update={(v) => mask({ [n]: v / 100 })}
                    preview={preview("mask", (v) => ({ [n]: v / 100 }))}
                    extra={<Key clip={c} keys={["mask." + n]} label={"Mask " + n} value={c.mask![n]} />}
                  />
                ))}
              <Row
                label="Position"
                extra={
                  <Key
                    clip={c}
                    keys={["mask.x", "mask.y"]}
                    label="Mask position"
                    values={[c.mask.x, c.mask.y]}
                  />
                }
              >
                {(["x", "y"] as const).map((n) => (
                  <Numeric
                    key={n}
                    label={"Mask " + n.toUpperCase()}
                    prefix={n.toUpperCase()}
                    unit="%"
                    value={kf("mask." + n, c.mask![n]) * 100}
                    onChange={(v) => mask({ [n]: v / 100 })}
                    onScrub={(v) => preview("mask", (v) => ({ [n]: v / 100 }))(v)}
                  />
                ))}
              </Row>
              <Slider
                label="Rotation"
                unit="°"
                min={-180}
                max={180}
                value={kf("mask.rotation_deg", c.mask.rotation_deg)}
                update={(rotation_deg) => mask({ rotation_deg })}
                preview={preview("mask", (rotation_deg) => ({ rotation_deg }))}
                extra={
                  <Key
                    clip={c}
                    keys={["mask.rotation_deg"]}
                    label="Mask rotation"
                    value={c.mask.rotation_deg}
                  />
                }
              />
              <Slider
                label="Soft edge"
                unit="%"
                min={0}
                max={100}
                value={kf("mask.feather", c.mask.feather) * 200}
                update={(v) => mask({ feather: v / 200 })}
                preview={preview("mask", (v) => ({ feather: v / 200 }))}
              />
              <Row label="Swap sides">
                <Switch
                  label="Swap inside and outside"
                  checked={c.mask.invert}
                  onChange={(invert) => void mask({ invert })}
                />
              </Row>
            </>
          )}
        </MaskSection>
      </Section>
      <Section
        name="Crop"
        collapsed
        reset={() => edit("update_clip_crop", { crop: { left: 0, right: 0, top: 0, bottom: 0, feather: 0 } })}
      >
        {(["left", "right", "top", "bottom"] as const).map((n) => (
          <Slider
            key={n}
            label={n[0].toUpperCase() + n.slice(1)}
            unit="%"
            value={crop[n] * 100}
            min={0}
            max={49}
            update={(v) => edit("update_clip_crop", { crop: { [n]: v / 100 } })}
          />
        ))}
        {media && !!(crop.left || crop.right || crop.top || crop.bottom) && (
          <Slider
            label="Soft edges"
            unit="%"
            value={crop.feather * 200}
            min={0}
            max={100}
            update={(v) => edit("update_clip_crop", { crop: { feather: v / 200 } })}
          />
        )}
      </Section>
      <Animation clip={c} />
      <Section name="Transitions" collapsed>
        {(["in", "out"] as const).map((edge) => (
          <Row key={edge} label={edge === "in" ? "Start" : "End"}>
            <button className="secondary" onClick={() => studio().setTab("Transitions")}>
              {transitionName(c[edge === "in" ? "transition_in" : "transition_out"]?.kind) ??
                "Add transition"}
            </button>
          </Row>
        ))}
      </Section>
    </>
  );
}
export function InspectorPanel() {
  const p = useStudio(toolProject)!;
  const c = findSelectedClip(p);
  const active = useStudio((s) => s.inspector),
    preview = useStudio((s) => s.inspectingPreview);
  const track = p.tracks.find((t) => t.clips.some((item) => item.id === c?.id));
  const a = p.assets.find((a) => a.id === c?.asset_id);
  const tabs: InspectorTab[] =
    c?.text != null
      ? ["Text", "Video"]
      : c?.asset_id === "adjustment"
        ? ["Video", "Color"]
        : track?.kind === "audio"
          ? ["Audio", "Speed"]
          : ["Video", "Audio", "Speed", "Color"];
  const tab = tabs.includes(active) ? active : tabs[0];
  return (
    <>
      {c && (
        <div className="clip-heading">
          <span title={c.text ?? c.name}>{c.text ?? c.name}</span>
          <small>{track?.name}</small>
        </div>
      )}
      <div className="inspector-tabs" role="tablist" aria-label="Clip properties">
        {tabs.map((name) => (
          <button
            key={name}
            role="tab"
            aria-selected={name === tab}
            onClick={() => patch({ inspector: name })}
          >
            {name}
          </button>
        ))}
      </div>
      <div className="scroll properties">
        {c ? (
          tab === "Audio" && !a?.has_audio ? (
            <div className="empty">
              <Volume2 />
              <b>This clip has no audio</b>
              <button className="secondary" onClick={() => studio().setTab("Audio")}>
                Browse audio
              </button>
            </div>
          ) : (
            <fieldset disabled={preview || track?.locked}>
              {track?.locked && <p className="notice">Unlock {track.name} to make edits.</p>}
              <ClipProperties clip={c} tab={tab} key={c.id + tab} />
            </fieldset>
          )
        ) : (
          <div className="empty">
            <Settings2 />
            <b>Select a clip to edit</b>
            <p>Click a clip on the timeline to see its controls here.</p>
            <button className="secondary" onClick={() => studio().setDialog("sequence")}>
              Sequence settings
            </button>
          </div>
        )}
      </div>
    </>
  );
}

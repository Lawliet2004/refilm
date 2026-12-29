import { invoke } from "@tauri-apps/api/core";
import { ChevronDown, ChevronRight, Plus, Search, Trash2, X } from "lucide-react";
import { useEffect, useRef, useState, type CSSProperties, type DragEvent, type ReactNode } from "react";
import { DEFAULT_COLOR, endOf, SECOND } from "../../engine/demoProject";
import { effectKind, effectKinds } from "../../engine/effects";
import { isTauriRuntime } from "../../engine/commandBus";
import { chooseFiles, download } from "../../engine/media";
import { examplePlugin, parsePlugin, pluginProblem, savedPlugins, savePlugins } from "../../engine/plugins";
import {
  findSelectedClip,
  patch,
  studio,
  useStudioStore as useStudio,
  type Edit,
} from "../../store/useStudioStore";
import type { Clip, ColorGrade, Plugin, Project, Track, TransitionKind } from "../../types";
import { Thumb } from "../ui/Media";

export const effectDragType = "application/x-refilm-effect";
type Folder = "Transitions" | "Effects" | "Filters";
type Item = { folder: Folder; name: string };

export const transitions: Record<string, TransitionKind> = {
  Dissolve: "cross_dissolve",
  "Dip to black": "dip_to_black",
  "Dip to white": "dip_to_white",
  "Wipe left": "wipe_left",
  "Wipe right": "wipe_right",
  "Wipe up": "wipe_up",
  "Wipe down": "wipe_down",
  "Push left": "push_left",
  "Push right": "push_right",
  "Push up": "push_up",
  "Push down": "push_down",
  Circle: "iris",
  Blur: "blur",
  Zoom: "zoom",
};
const moves: Record<string, [number, number]> = {
  "Slow push in": [1, 1.25],
  "Pull back": [1.3, 1],
  "Punch in": [1, 1.6],
};
const looks: Record<string, Partial<ColorGrade>> = {
  Original: {},
  Cinema: { temperature: 0.16, contrast: 1.28, saturation: 0.84, vignette: 0.3 },
  Alpine: { temperature: -0.28, saturation: 1.14, contrast: 1.15 },
  Dusk: { tint: 0.31, temperature: 0.23, contrast: 1.1, saturation: 1.32 },
  Mono: { saturation: 0, contrast: 1.24 },
  Sunrise: { temperature: 0.57, exposure: 0.16, saturation: 1.12 },
  Muted: { contrast: 0.8, saturation: 0.6 },
  Noir: { contrast: 1.52, saturation: 0, vignette: 0.68 },
};
const styles = Object.fromEntries(Object.entries(effectKinds).map(([id, k]) => [k.name, id]));
// Two groups share the Effects tab, so a group is not the same as a folder.
const folders: [Folder, string, string[]][] = [
  ["Transitions", "Video transitions", Object.keys(transitions)],
  ["Effects", "Picture effects", Object.keys(styles)],
  ["Effects", "Motion", [...Object.keys(moves), "Vignette", "Clear vignette"]],
  ["Filters", "Color looks", Object.keys(looks)],
];
const lookPreview = (c: Partial<ColorGrade>): CSSProperties => ({
  filter: `saturate(${c.saturation ?? 1}) contrast(${c.contrast ?? 1}) sepia(${Math.max(0, c.temperature ?? 0)}) hue-rotate(${(c.tint ?? 0) * -80}deg)`,
});

/** Plugins kept on this computer, together with the ones this project brought along. */
function knownPlugins(p: Project): Plugin[] {
  const saved = savedPlugins();
  return [...saved, ...(p.plugins ?? []).filter((x) => !saved.some((s) => s.id === x.id))];
}
const pluginOf = (name: string) =>
  name.startsWith("plugin:")
    ? knownPlugins(studio().project!).find((x) => "plugin:" + x.id === name)
    : undefined;

function build({ folder, name }: Item, clip: Clip, edge: "in" | "out", seconds: number): Edit {
  if (folder === "Transitions")
    return {
      type: "set_clip_transition",
      edge,
      transition: {
        kind: transitions[name],
        duration_us: Math.round(Math.min(clip.duration_us / 2, seconds * SECOND)),
      },
    };
  if (name.startsWith("plugin:")) {
    const old = clip.effects.find((e) => e.kind === name);
    if (old) return { type: "update_effect", effect_id: old.id, enabled: true };
    const params = Object.fromEntries((pluginOf(name)?.params ?? []).map((s) => [s.id, s.default]));
    return { type: "add_effect", kind: name, params };
  }
  if (styles[name]) {
    const kind = styles[name];
    const { amount } = effectKinds[kind];
    // One of each kind. Adding it again turns the first one back on.
    const old = clip.effects.find((e) => effectKind(e.kind) === kind);
    if (old) return { type: "update_effect", effect_id: old.id, enabled: true };
    const params =
      kind === "chroma_key"
        ? { color: "#00d933", similarity: 0.32, smoothness: 0.12 }
        : amount != null
          ? { amount }
          : {};
    return { type: "add_effect", kind, params };
  }
  if (folder === "Filters") return { type: "update_color", color: { ...DEFAULT_COLOR, ...looks[name] } };
  if (!moves[name]) return { type: "update_color", color: { vignette: name === "Vignette" ? 0.78 : 0 } };
  return {
    type: "batch",
    label: name,
    commands: ["transform.scale_x", "transform.scale_y"].flatMap((property) =>
      moves[name].map((value, i) => ({
        type: "set_keyframe",
        property,
        value,
        clip_id: clip.id,
        local_time_us: i * (name === "Punch in" ? 200000 : clip.duration_us),
        easing: "ease_in_out",
      })),
    ),
  };
}
/** A transition belongs to a cut. The same cut keeps only one. */
function neighbour(track: Track, clip: Clip, edge: "in" | "out") {
  const at = edge === "in" ? clip.timeline_start_us : endOf(clip);
  const other = track.clips.find(
    (c) => c !== clip && Math.abs((edge === "in" ? endOf(c) : c.timeline_start_us) - at) <= 17_000,
  );
  return other?.[edge === "in" ? "transition_out" : "transition_in"] ? other : undefined;
}
async function apply(item: Item, clips: Clip[], edge: "in" | "out", seconds: number) {
  const plugin = pluginOf(item.name);
  const label = plugin?.name ?? (item.folder === "Filters" ? item.name + " look" : item.name);
  const p = studio().project!;
  if (item.name.startsWith("plugin:")) {
    clips = clips.filter((c) => c.asset_id !== "adjustment");
    if (!plugin || !clips.length)
      return void studio().error(
        "Choose a clip with a picture",
        "Plugins work on videos, photos and titles, not on adjustment layers.",
      );
  }
  const commands: Edit[] = clips.flatMap((clip) => {
    const own = { ...build(item, clip, edge, seconds), clip_id: clip.id };
    const track = item.folder === "Transitions" && p.tracks.find((t) => t.clips.includes(clip));
    const other = track && neighbour(track, clip, edge);
    return other
      ? [
          own,
          {
            type: "set_clip_transition",
            clip_id: other.id,
            edge: edge === "in" ? "out" : "in",
            transition: null,
          },
        ]
      : [own];
  });
  // The project carries a copy, so it looks the same on another computer.
  const kept = p.plugins?.find((x) => x.id === plugin?.id);
  if (plugin && kept?.code !== plugin.code) commands.unshift({ type: "install_plugin", plugin });
  const done = await studio().dispatch(
    commands.length === 1 ? commands[0] : { type: "batch", label, commands },
    { label },
  );
  if (done && (plugin || styles[item.name]) && item.folder === "Effects") patch({ inspector: "Video" });
}
/** A drop near the start of a clip sets its opening transition, near the end its closing one. */
export async function applyDropped(item: Item, clip: Clip, track: Track, at: number) {
  if (track.kind === "audio")
    return studio().error("Choose a video clip", "This effect changes the picture.");
  if (track.locked) return studio().error("Track is locked", "Unlock " + track.name + " to make edits.");
  const edge = at - clip.timeline_start_us < clip.duration_us / 2 ? "in" : "out";
  await studio().select([clip.id]);
  await apply(item, [clip], edge, 0.5);
}
/** Selected clips with a picture that can be edited. */
const chosenClips = (p: Project) =>
  p.tracks
    .filter((t) => t.kind !== "audio" && !t.locked)
    .flatMap((t) => t.clips.filter((c) => p.selected_clip_ids.includes(c.id)));

async function addPlugins(p: Project) {
  const files = await chooseFiles(".glsl,.frag,.txt", true);
  const list = savedPlugins();
  let added = "";
  for (const file of files) {
    try {
      const plugin = parsePlugin(await file.text());
      const problem = pluginProblem(plugin);
      if (problem) throw new Error(problem);
      if (isTauriRuntime()) await invoke("check_plugin", { plugin });
      const at = list.findIndex((x) => x.id === plugin.id);
      if (at < 0) list.push(plugin);
      else list[at] = plugin;
      savePlugins(list);
      added = plugin.name;
      // A newer version replaces the one this project already uses.
      if (p.plugins?.some((x) => x.id === plugin.id && x.code !== plugin.code))
        await studio().dispatch({ type: "install_plugin", plugin }, { label: "Update " + plugin.name });
    } catch (e) {
      studio().error("Could not add " + file.name, e);
    }
  }
  if (added)
    studio().pushToast({ kind: "success", title: "Plugin added", detail: added + " is ready to use." });
}
function Plugins({
  match,
  art,
  on,
  use,
}: {
  match: string;
  art: ReactNode;
  on: Set<string>;
  use: (name: string) => void;
}) {
  const p = useStudio((s) => s.project!);
  const [, refresh] = useState(0);
  const [open, toggle] = useState(true);
  const list = knownPlugins(p).filter((x) => x.name.toLowerCase().includes(match));
  if (match && !list.length) return null;
  async function remove(plugin: Plugin) {
    const used = p.plugins?.some((x) => x.id === plugin.id);
    // Undo brings it back into the project, and from there into this list.
    if (used && !(await studio().dispatch({ type: "remove_plugin", plugin_id: plugin.id }))) return;
    savePlugins(savedPlugins().filter((x) => x.id !== plugin.id));
    refresh((n) => n + 1);
  }
  return (
    <section>
      <button className="folder" aria-expanded={open} onClick={() => toggle(!open)}>
        {open ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
        Plugins
      </button>
      {open && (
        <>
          {list.length > 0 && (
            <div className="tiles">
              {list.map((plugin) => {
                const name = "plugin:" + plugin.id;
                return (
                  <div className="plugin" key={plugin.id}>
                    <button
                      draggable
                      className={on.has(name) ? "selected" : ""}
                      title={[plugin.about, plugin.author && "By " + plugin.author, "Click to apply"]
                        .filter(Boolean)
                        .join(" · ")}
                      onDragStart={(e: DragEvent) => {
                        e.dataTransfer.setData(effectDragType, JSON.stringify({ folder: "Effects", name }));
                        e.dataTransfer.effectAllowed = "copy";
                      }}
                      onClick={() => use(name)}
                    >
                      <span className="effect-thumb">{art}</span>
                      {plugin.name}
                    </button>
                    <button
                      className="icon"
                      aria-label={"Remove plugin " + plugin.name}
                      title="Remove this plugin and its effects from this project"
                      onClick={() => void remove(plugin)}
                    >
                      <Trash2 size={12} />
                    </button>
                  </div>
                );
              })}
            </div>
          )}
          {!match && (
            <div className="plugin-actions">
              <button
                className="secondary"
                onClick={() => void addPlugins(p).then(() => refresh((n) => n + 1))}
              >
                <Plus size={13} />
                Add plugin
              </button>
              <button
                className="ghost-button"
                title="A small, commented effect to start your own from"
                onClick={() => download(new Blob([examplePlugin], { type: "text/plain" }), "duotone.glsl")}
              >
                Get an example
              </button>
            </div>
          )}
        </>
      )}
    </section>
  );
}

export function EffectsPanel({ folder }: { folder: Folder }) {
  const p = useStudio((s) => s.project!);
  const clip = findSelectedClip(p);
  const usable = p.assets.find((a) => a.id === clip?.asset_id && a.kind !== "audio");
  const art = usable ?? p.assets.find((a) => a.kind !== "audio");
  const chosen = chosenClips(p);
  const [query, search] = useState("");
  const [closed, close] = useState<string[]>([]);
  const on = new Set(clip?.effects.filter((e) => e.enabled).map((e) => effectKind(e.kind)));
  const [edge, setEdge] = useState<"in" | "out">("in");
  const [time, seconds] = useState(0.5);
  const list = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (folder === "Effects") return;
    list.current?.querySelector("[data-folder=" + folder + "]")?.scrollIntoView({ block: "start" });
  }, [folder]);
  const match = query.trim().toLowerCase();
  function use(item: Item) {
    if (chosen.length) void apply(item, chosen, edge, time);
    else
      studio().error("Select a video or photo", "Click a clip in the timeline, or drag the effect onto one.");
  }
  const current = clip?.[edge === "in" ? "transition_in" : "transition_out"]?.kind;
  return (
    <>
      <div className="search-row">
        <label className="search-box">
          <Search size={13} />
          <input
            placeholder="Search effects"
            aria-label="Search effects"
            value={query}
            onChange={(e) => search(e.target.value)}
          />
          {query && (
            <button className="icon" aria-label="Clear search" onClick={() => search("")}>
              <X size={13} />
            </button>
          )}
        </label>
      </div>
      <p className="effects-hint">
        {chosen.length > 1
          ? `Click an effect to use it on ${chosen.length} clips.`
          : chosen.length
            ? "Click to use on the selected clip."
            : "Select a clip first, or drag an effect onto one."}
      </p>
      <div className="scroll effects" ref={list}>
        {folders.map(([id, title, names]) => {
          const shown = names.filter((n) => n.toLowerCase().includes(match));
          const open = !!match || !closed.includes(title);
          if (!shown.length) return null;
          return (
            <section key={title} data-folder={id}>
              <button
                className="folder"
                aria-expanded={open}
                onClick={() => close(open ? [...closed, title] : closed.filter((c) => c !== title))}
              >
                {open ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
                {title}
              </button>
              {open && id === "Transitions" && !match && (
                <div className="transition-options">
                  <div className="segments">
                    {(["in", "out"] as const).map((e) => (
                      <button key={e} className={e === edge ? "selected" : ""} onClick={() => setEdge(e)}>
                        {e === "in" ? "Clip start" : "Clip end"}
                      </button>
                    ))}
                  </div>
                  <select
                    aria-label="Transition duration"
                    value={time}
                    onChange={(e) => seconds(+e.target.value)}
                  >
                    {[0.25, 0.5, 1, 1.5, 2].map((t) => (
                      <option value={t} key={t}>
                        {t} s
                      </option>
                    ))}
                  </select>
                  <button
                    className="secondary"
                    disabled={!current}
                    onClick={() =>
                      void studio().dispatch(
                        { type: "set_clip_transition", edge, transition: null, clip_id: clip?.id },
                        { label: "Remove transition" },
                      )
                    }
                  >
                    Remove
                  </button>
                </div>
              )}
              {open && (
                <div className="tiles">
                  {shown.map((name) => (
                    <button
                      key={name}
                      draggable
                      title={
                        (id === "Effects" && styles[name]
                          ? effectKinds[styles[name]].about + " "
                          : name + " · ") + "Click to apply, or drag onto a clip"
                      }
                      className={
                        (
                          id === "Transitions"
                            ? transitions[name] === current
                            : id === "Effects" && on.has(styles[name])
                        )
                          ? "selected"
                          : ""
                      }
                      onDragStart={(e: DragEvent) => {
                        e.dataTransfer.setData(effectDragType, JSON.stringify({ folder: id, name }));
                        e.dataTransfer.effectAllowed = "copy";
                      }}
                      onClick={() => use({ folder: id, name })}
                    >
                      <span
                        className={
                          "effect-thumb " +
                          (id === "Transitions"
                            ? transitions[name]
                            : id === "Effects"
                              ? "fx-" + (styles[name] ?? "")
                              : "")
                        }
                        style={id === "Filters" ? lookPreview(looks[name]) : undefined}
                      >
                        {art && <Thumb asset={art} />}
                        {id === "Transitions" && <i />}
                      </span>
                      {name}
                    </button>
                  ))}
                </div>
              )}
            </section>
          );
        })}
        <Plugins
          match={match}
          art={art && <Thumb asset={art} />}
          on={on}
          use={(name) => use({ folder: "Effects", name })}
        />
        {!folders.some(([, , names]) => names.some((n) => n.toLowerCase().includes(match))) &&
          !knownPlugins(p).some((x) => x.name.toLowerCase().includes(match)) && (
            <div className="empty">
              <b>No matching effects</b>
            </div>
          )}
      </div>
    </>
  );
}

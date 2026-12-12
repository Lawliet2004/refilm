import {
  AudioWave,
  CaptionBox,
  Effects,
  Grade,
  Letter,
  MediaBin as BinIcon,
  Transition,
  VideoTrack,
} from "../ui/StudioIcons";
import * as Context from "@radix-ui/react-context-menu";
import {
  Ellipsis,
  FileMusic,
  Film,
  FolderInput,
  FolderPlus,
  Image,
  LayoutGrid,
  List,
  Play,
  Plus,
  Link2 as Relink,
  Search,
  SlidersHorizontal,
  SlidersVertical,
  Trash2,
  Upload,
  X,
  type LucideIcon,
} from "lucide-react";
import { useMemo, useState, type DragEvent } from "react";
import { isTauriRuntime } from "../../engine/commandBus";
import { DEFAULT_COLOR, formatSeconds, SECOND, titleStyle } from "../../engine/demoProject";
import {
  findSelectedClip,
  patch,
  studio,
  useStudioStore as useStudio,
  type LibraryTab,
} from "../../store/useStudioStore";
import type { ColorGrade, MediaAsset, TransitionKind } from "../../types";
import { IconButton } from "../ui/Button";
import { Menu, type MenuItem } from "../ui/Controls";
import { Thumb, Wave } from "../ui/Media";
import { AudioMixerPanel } from "./AudioMixerPanel";
import { addText, CaptionsPanel } from "./CaptionsPanel";
import { LumetriScopesPanel } from "./LumetriScopesPanel";

const tabs: [LibraryTab, LucideIcon][] = [
  ["Media", BinIcon],
  ["Audio", AudioWave],
  ["Text", Letter],
  ["Captions", CaptionBox],
  ["Transitions", Transition],
  ["Effects", Effects],
  ["Filters", Grade],
];
const desktop = isTauriRuntime();
const mediaNames = { video: "Video", audio: "Audio", image: "Images" };
const kindIcons = { video: VideoTrack, audio: FileMusic, image: Image };
export const mediaDragType = "application/x-refilm-asset";

function Rail({ tab }: { tab: LibraryTab }) {
  return (
    <nav aria-label="Editing tools" className="library-rail">
      {tabs.map(([name, Icon]) => (
        <button
          key={name}
          aria-pressed={tab === name}
          className={"library-tab" + (tab === name ? " selected" : "")}
          onClick={() => studio().setTab(name)}
        >
          <Icon size={21} />
          {name}
        </button>
      ))}
    </nav>
  );
}
function contextItems(asset: MediaAsset): MenuItem[] {
  const s = studio();
  return [
    { label: "Preview source", icon: Play, disabled: asset.offline, run: () => s.openInSource(asset.id) },
    { label: "Append to timeline", icon: Plus, disabled: asset.offline, run: () => s.insert(asset) },
    {
      label: "Insert at playhead",
      icon: FolderInput,
      disabled: asset.offline,
      run: () => s.insert(asset, { at: s.playheadUs, ripple: true }),
    },
    ...(desktop && asset.kind === "video"
      ? [{ label: "Generate proxy", icon: Film, run: () => s.generateProxy(asset.id) }]
      : []),
    ...(desktop && asset.has_audio
      ? [{ label: "Transcribe locally", icon: CaptionBox, run: () => s.transcribeAsset(asset.id) }]
      : []),
    null,
    { label: "Relink file", icon: Relink, run: () => s.relinkAsset(asset.id) },
    {
      label: "Remove from project",
      icon: Trash2,
      danger: true,
      run: () => patch({ dialog: "deleteMedia", removingAsset: asset.id }),
    },
  ];
}
function AssetCard({ asset: a, list }: { asset: MediaAsset; list: boolean }) {
  const [skim, setSkim] = useState<number | null>(null);
  const active = useStudio((s) => s.sourceAssetId === a.id);
  const Icon = kindIcons[a.kind];
  function drag(e: DragEvent) {
    e.dataTransfer.setData(mediaDragType, a.id);
    e.dataTransfer.effectAllowed = "copy";
  }
  return (
    <Context.Root>
      <Context.Trigger asChild>
        <div
          className={"asset" + (active ? " active" : "")}
          draggable={!a.offline}
          onDragStart={drag}
          onDoubleClick={() => !a.offline && studio().insert(a)}
        >
          <button
            className="asset-open"
            aria-label={"Preview " + a.name}
            onClick={() =>
              a.offline ? studio().relinkAsset(a.id) : studio().openInSource(active ? null : a.id)
            }
          >
            <span
              className="poster"
              onPointerMove={(e) => {
                if (e.pointerType === "mouse" && a.kind === "video") {
                  const r = e.currentTarget.getBoundingClientRect();
                  setSkim((e.clientX - r.x) / r.width);
                }
              }}
              onPointerLeave={() => setSkim(null)}
            >
              <Thumb asset={a} position={skim ?? (a.id === "reel-Summit" ? 0.42 : 0.27)} />
              {a.offline ? (
                <span className="time-tag">Relink</span>
              ) : (
                <>
                  {(a.kind !== "video" || list) && <Icon size={14} className="media-glyph" />}
                  {!list && a.kind !== "image" && (
                    <span className="time-tag">{formatSeconds(a.duration_us)}</span>
                  )}
                  {skim !== null && <span className="skim" style={{ left: skim * 100 + "%" }} />}
                </>
              )}
            </span>
            <span className="asset-info">
              <span className="asset-name" title={a.name}>
                {a.name}
              </span>
              {list && (
                <small>
                  {mediaNames[a.kind]} ·{" "}
                  {a.kind === "audio" ? a.sample_rate / 1000 + " kHz" : a.width + "×" + a.height} ·{" "}
                  {formatSeconds(a.duration_us)}
                </small>
              )}
            </span>
          </button>
          {list ? (
            <Menu className="icon" label={"Options for " + a.name} items={contextItems(a)}>
              <Ellipsis size={16} />
            </Menu>
          ) : (
            !a.offline && (
              <button
                className="quick-add"
                aria-label={"Add " + a.name + " to timeline"}
                title="Append to timeline"
                onClick={() => studio().insert(a)}
              >
                <Plus size={15} />
              </button>
            )
          )}
        </div>
      </Context.Trigger>
      <Context.Portal>
        <Context.Content className="rf-menu" collisionPadding={8}>
          {contextItems(a).map((it, i) =>
            it ? (
              <Context.Item
                className={"rf-menu-item" + (it.danger ? " is-danger" : "")}
                disabled={it.disabled}
                key={it.label}
                onSelect={it.run}
              >
                {it.icon && <it.icon size={15} />}
                {it.label}
              </Context.Item>
            ) : (
              <Context.Separator className="rf-menu-sep" key={i} />
            ),
          )}
        </Context.Content>
      </Context.Portal>
    </Context.Root>
  );
}
function MediaBin() {
  const assets = useStudio((s) => s.project!.assets);
  const importing = useStudio((s) => s.importing);
  const [query, search] = useState("");
  const [kind, filter] = useState("all");
  const [list, setList] = useState(false);
  const [sortName, setSortName] = useState(false);
  const filtered = useMemo(() => {
    const matches = assets.filter(
      (a) => (kind === "all" || a.kind === kind) && a.name.toLowerCase().includes(query.trim().toLowerCase()),
    );
    if (sortName) matches.sort((a, b) => a.name.localeCompare(b.name));
    return matches;
  }, [assets, kind, query, sortName]);
  const filters = [
    ["all", "All media"],
    ["video", "Video"],
    ["audio", "Audio"],
    ["image", "Images"],
  ];
  return (
    <>
      <div className="library-head">
        <h2>Project media</h2>
        <button className="import-btn" onClick={() => studio().importMedia()} disabled={importing}>
          <Plus size={16} strokeWidth={2} />
          {importing ? "Importing…" : "Import"}
        </button>
      </div>
      <div className="search-row">
        <label className="search-box">
          <Search size={15} />
          <input
            placeholder="Search media"
            aria-label="Search media"
            value={query}
            onChange={(e) => search(e.target.value)}
          />
          {query && (
            <button className="icon" aria-label="Clear search" onClick={() => search("")}>
              <X size={13} />
            </button>
          )}
        </label>
        <Menu
          label="Filter and sort media"
          className={"icon" + (kind !== "all" || sortName ? " selected" : "")}
          align="end"
          items={[
            ...filters.map(([id, name]) => ({ label: name, active: kind === id, run: () => filter(id) })),
            null,
            { label: "Sort by name", active: sortName, run: () => setSortName((s) => !s) },
            null,
            { label: "Import folder", icon: FolderPlus, run: () => studio().importFolder() },
          ]}
        >
          <SlidersHorizontal size={16} />
        </Menu>
        <IconButton label={list ? "Grid view" : "List view"} active={list} onClick={() => setList(!list)}>
          {list ? <List size={18} /> : <LayoutGrid size={16} />}
        </IconButton>
      </div>
      <div className={"assets scroll " + (list ? "list" : "grid")}>
        {filtered.map((a) => (
          <AssetCard key={a.id} asset={a} list={list} />
        ))}
        {!filtered.length && (
          <div className="empty">
            {assets.length ? (
              <>
                <Search />
                <b>No matching media</b>
                <button
                  className="secondary"
                  onClick={() => {
                    search("");
                    filter("all");
                  }}
                >
                  Clear filters
                </button>
              </>
            ) : (
              <>
                <Upload />
                <b>Drop your footage here</b>
                <p>Choose videos, photos or audio files to get started.</p>
                <button className="secondary" onClick={() => studio().importMedia()}>
                  Choose files
                </button>
              </>
            )}
          </div>
        )}
      </div>
    </>
  );
}
function AudioLibrary() {
  const assets = useStudio((s) => s.project!.assets);
  return (
    <>
      <div className="library-head">
        <h2>Audio</h2>
        <button className="import-btn" onClick={() => studio().importMedia()}>
          <Plus size={15} />
          Import
        </button>
      </div>
      <div className="catalog scroll">
        <button className="secondary" onClick={() => studio().setTab("Mixer")}>
          <SlidersVertical size={16} />
          Audio mixer
        </button>
        <h3>Project audio</h3>
        {assets
          .filter((a) => a.has_audio)
          .map((a) => (
            <div
              key={a.id}
              className="audio-item"
              draggable
              onDragStart={(e) => e.dataTransfer.setData(mediaDragType, a.id)}
            >
              <button onClick={() => studio().openInSource(a.id)}>
                <Play size={15} />
                <span>{a.name}</span>
                <small>{formatSeconds(a.duration_us)}</small>
                <Wave asset={a} />
              </button>
              <IconButton
                label={"Add audio from " + a.name}
                onClick={() => {
                  const track = studio().project?.tracks.find((t) => t.kind === "audio" && !t.locked);
                  if (track) void studio().insert(a, { track: track.id });
                  else studio().error("No available audio track", "Add or unlock an audio track first.");
                }}
              >
                <Plus size={16} />
              </IconButton>
            </div>
          ))}
        {!assets.some((a) => a.has_audio) && <p>Import music, narration or a video with sound.</p>}
      </div>
    </>
  );
}
const transitions: [TransitionKind, string][] = [
  ["cross_dissolve", "Dissolve"],
  ["dip_to_black", "Dip to black"],
  ["dip_to_white", "Dip to white"],
  ["wipe_left", "Wipe left"],
  ["wipe_right", "Wipe right"],
  ["wipe_up", "Wipe up"],
  ["wipe_down", "Wipe down"],
  ["push_left", "Push left"],
  ["zoom", "Zoom"],
];
export const looks: Record<string, Partial<ColorGrade>> = {
  Original: {},
  Cinema: { temperature: 0.16, contrast: 1.28, saturation: 0.84, vignette: 0.3 },
  Alpine: { temperature: -0.28, saturation: 1.14, contrast: 1.15 },
  Dusk: { tint: 0.31, temperature: 0.23, contrast: 1.1, saturation: 1.32 },
  Mono: { saturation: 0, contrast: 1.24 },
  Sunrise: { temperature: 0.57, exposure: 0.16, saturation: 1.12 },
  Muted: { contrast: 0.8, saturation: 0.6 },
  Noir: { contrast: 1.52, saturation: 0, vignette: 0.68 },
};
function Catalog({ tab }: { tab: LibraryTab }) {
  const p = useStudio((s) => s.project!);
  const clip = findSelectedClip(p);
  const selected = p.assets.find((a) => a.id === clip?.asset_id && a.kind !== "audio");
  const a = selected ?? p.assets.find((a) => a.kind !== "audio");
  const [edge, setEdge] = useState("in");
  const [time, seconds] = useState(0.5);
  const apply = (data: Record<string, unknown>, title: string) => {
    if (!clip || !selected) {
      studio().error("Select a video or photo", "Click a visual clip in the timeline first.");
      return;
    }
    void studio().dispatch({ ...data, clip_id: clip.id }, { label: title });
  };
  return (
    <>
      <div className="library-head">
        <h2>{tab}</h2>
      </div>
      <div className="catalog scroll">
        {tab === "Text" ? (
          <>
            <button className="secondary" onClick={() => addText("Your title")}>
              <Plus size={16} />
              Add text
            </button>
            <h3>Text styles</h3>
            {["Title", "Subtitle", "Lower third", "Chapter", "End credit"].map((label, i) => (
              <button
                key={label}
                className={"type-preset type-" + i}
                onClick={() =>
                  addText(label, false, {
                    ...titleStyle(),
                    font_size: [94, 58, 48, 72, 52][i],
                    position_y: [0.5, 0.63, 0.8, 0.45, 0.5][i],
                    bg_opacity: i === 2 ? 0.7 : 0,
                    align: i === 2 ? "left" : "center",
                  })
                }
              >
                {label}
              </button>
            ))}
          </>
        ) : (
          <>
            <p>{selected ? "Apply to " + clip?.name : "Select a video or image on the timeline."}</p>
            {tab === "Transitions" && (
              <>
                <div className="segments">
                  {["in", "out"].map((e) => (
                    <button key={e} className={e === edge ? "selected" : ""} onClick={() => setEdge(e)}>
                      Fade {e}
                    </button>
                  ))}
                </div>
                <label className="line">
                  Duration
                  <select value={time} onChange={(e) => seconds(+e.target.value)}>
                    {[0.25, 0.5, 1, 1.5, 2].map((t) => (
                      <option value={t} key={t}>
                        {t} s
                      </option>
                    ))}
                  </select>
                </label>
                <div className="tiles">
                  {transitions.map(([kind, label]) => (
                    <button
                      key={kind}
                      className={
                        clip?.[edge === "in" ? "transition_in" : "transition_out"]?.kind === kind
                          ? "selected"
                          : ""
                      }
                      onClick={() =>
                        apply(
                          {
                            type: "set_clip_transition",
                            edge,
                            transition: {
                              kind,
                              duration_us: Math.min((clip?.duration_us ?? SECOND) / 2, time * SECOND),
                            },
                          },
                          label,
                        )
                      }
                    >
                      <span className={"effect-thumb " + kind}>
                        {a && <Thumb asset={a} />}
                        <i />
                      </span>
                      {label}
                    </button>
                  ))}
                </div>
                <button
                  className="secondary"
                  onClick={() =>
                    apply({ type: "set_clip_transition", edge, transition: null }, "Removed transition")
                  }
                >
                  Remove transition
                </button>
              </>
            )}
            {tab === "Filters" && (
              <div className="tiles">
                {Object.entries(looks).map(([name, color]) => (
                  <button
                    key={name}
                    onClick={() =>
                      apply({ type: "update_color", color: { ...DEFAULT_COLOR, ...color } }, name + " filter")
                    }
                  >
                    <span
                      className="effect-thumb"
                      style={{
                        filter: `saturate(${color.saturation ?? 1}) contrast(${color.contrast ?? 1}) sepia(${Math.max(0, color.temperature ?? 0)}) hue-rotate(${(color.tint ?? 0) * -80}deg)`,
                      }}
                    >
                      {a && <Thumb asset={a} />}
                    </span>
                    {name}
                  </button>
                ))}
              </div>
            )}
            {tab === "Effects" && (
              <>
                {(
                  [
                    ["Slow push in", 1, 1.25],
                    ["Pull back", 1.3, 1],
                    ["Punch in", 1, 1.6],
                  ] as const
                ).map(([name, start, end]) => (
                  <button
                    key={name}
                    className="type-preset"
                    onClick={() =>
                      apply(
                        {
                          type: "batch",
                          label: name,
                          commands: ["transform.scale_x", "transform.scale_y"].flatMap((property) =>
                            [start, end].map((value, i) => ({
                              type: "set_keyframe",
                              property,
                              value,
                              clip_id: clip?.id,
                              local_time_us: i * (name === "Punch in" ? 200000 : (clip?.duration_us ?? 0)),
                              easing: "ease_in_out",
                            })),
                          ),
                        },
                        name,
                      )
                    }
                  >
                    {name}
                  </button>
                ))}
                <button
                  className="secondary"
                  onClick={() => apply({ type: "update_color", color: { vignette: 0.78 } }, "Vignette")}
                >
                  Vignette
                </button>
                <button
                  className="secondary"
                  onClick={() => apply({ type: "update_color", color: { vignette: 0 } }, "Clear vignette")}
                >
                  Clear vignette
                </button>
              </>
            )}
          </>
        )}
      </div>
    </>
  );
}

export function ProjectBinPanel() {
  const tab = useStudio((s) => s.tab);
  return (
    <>
      <Rail tab={tab} />
      <div className="library-content" key={tab}>
        {tab === "Media" ? (
          <MediaBin />
        ) : tab === "Audio" ? (
          <AudioLibrary />
        ) : tab === "Captions" ? (
          <CaptionsPanel />
        ) : tab === "Mixer" || tab === "Scopes" ? (
          <>
            <div className="library-head">
              <h2>{tab}</h2>
              <IconButton label="Close" onClick={() => studio().setTab(tab === "Mixer" ? "Audio" : "Media")}>
                <X size={16} />
              </IconButton>
            </div>
            <div className="scroll technical">
              {tab === "Mixer" ? <AudioMixerPanel /> : <LumetriScopesPanel />}
            </div>
          </>
        ) : (
          <Catalog tab={tab} />
        )}
      </div>
    </>
  );
}

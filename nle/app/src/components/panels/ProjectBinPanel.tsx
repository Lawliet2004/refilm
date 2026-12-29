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
} from "lucide-react";
import { useMemo, useState, type DragEvent } from "react";
import { addAdjustment } from "../../engine/actions";
import { isTauriRuntime } from "../../engine/commandBus";
import { formatSeconds, titleStyle } from "../../engine/demoProject";
import { patch, studio, useStudioStore as useStudio, type LibraryTab } from "../../store/useStudioStore";
import type { MediaAsset, TextStyle } from "../../types";
import { IconButton } from "../ui/Button";
import { ContextItems, Menu, type MenuItem } from "../ui/Controls";
import { Thumb, Wave } from "../ui/Media";
import { CaptionBox, Grade, VideoTrack } from "../ui/StudioIcons";
import { addText, CaptionsPanel } from "./CaptionsPanel";
import { EffectsPanel } from "./EffectsPanel";

const desktop = isTauriRuntime();
const mediaNames = { video: "Video", audio: "Audio", image: "Images" };
const kindIcons = { video: VideoTrack, audio: FileMusic, image: Image };
export const mediaDragType = "application/x-refilm-asset";

function contextItems(asset: MediaAsset): MenuItem[] {
  const s = studio();
  return [
    {
      label: "Open in Source monitor",
      icon: Play,
      disabled: asset.offline,
      run: () => s.openInSource(asset.id),
    },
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
  const active = useStudio((s) => (s.sourceAssetId ?? s.heldSource?.assetId) === a.id);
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
            onClick={() => (a.offline ? studio().relinkAsset(a.id) : studio().openInSource(a.id))}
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
          <ContextItems items={contextItems(a)} />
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
      <div className="search-row">
        <label className="search-box">
          <Search size={13} />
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
        <button className="import-btn" onClick={() => studio().importMedia()} disabled={importing}>
          {importing ? "Importing…" : "Import"}
        </button>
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
      <div className="panel-foot">
        <IconButton label="List view" active={list} side="top" onClick={() => setList(true)}>
          <List size={14} />
        </IconButton>
        <IconButton label="Grid view" active={!list} side="top" onClick={() => setList(false)}>
          <LayoutGrid size={13} />
        </IconButton>
        <Menu
          label="Filter and sort media"
          className={"icon" + (kind !== "all" || sortName ? " selected" : "")}
          items={[
            ...filters.map(([id, name]) => ({ label: name, active: kind === id, run: () => filter(id) })),
            null,
            { label: "Sort by name", active: sortName, run: () => setSortName((s) => !s) },
            null,
            { label: "Import folder", icon: FolderPlus, run: () => studio().importFolder() },
          ]}
        >
          <SlidersHorizontal size={13} />
        </Menu>
        <div className="spacer" />
        <small>
          {filtered.length === assets.length ? assets.length : filtered.length + " of " + assets.length}{" "}
          {assets.length === 1 ? "item" : "items"}
        </small>
      </div>
    </>
  );
}
function AudioLibrary() {
  const assets = useStudio((s) => s.project!.assets);
  return (
    <>
      <div className="catalog scroll">
        <div className="button-row">
          <button className="secondary" onClick={() => studio().showPanel("mixer")}>
            <SlidersVertical size={14} />
            Audio mixer
          </button>
          <button className="secondary" onClick={() => studio().importMedia()}>
            <Plus size={14} />
            Import audio
          </button>
        </div>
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
const titles: [string, string, Partial<TextStyle>][] = [
  ["Title", "Large and centred.", { font_size: 94 }],
  ["Subtitle", "Smaller, below the middle.", { font_size: 58, position_y: 0.63 }],
  [
    "Lower third",
    "A name on a dark plate.",
    { font_size: 48, position_y: 0.8, bg_opacity: 0.7, align: "left" },
  ],
  ["Chapter", "Fades in and out.", { font_size: 72, position_y: 0.45, animation: "fade" }],
  ["End credit", "Rises into place.", { font_size: 52, animation: "rise" }],
  ["Pop title", "Springs in with an outline.", { font_size: 110, animation: "pop", stroke_width: 6 }],
  ["Typewriter", "Appears letter by letter.", { font_size: 56, animation: "typewriter", font: "mono" }],
  ["Quote", "A serif line with a soft fade.", { font_size: 64, animation: "fade", font: "serif" }],
];
function Titles() {
  return (
    <div className="catalog scroll">
      <button className="secondary" onClick={() => addText("Your title")}>
        <Plus size={15} />
        Add text
      </button>
      <button className="secondary" onClick={() => addAdjustment()}>
        <Grade size={14} />
        Add adjustment layer
      </button>
      {titles.map(([label, about, style], i) => (
        <button
          key={label}
          className={"type-preset type-" + i}
          title={about + " Click to add it at the playhead."}
          onClick={() => addText(label, false, { ...titleStyle(), ...style })}
        >
          {label}
          <small>{about}</small>
        </button>
      ))}
    </div>
  );
}

const groups: [string, LibraryTab[]][] = [
  ["Project", ["Media"]],
  ["Effects", ["Effects", "Transitions", "Filters"]],
  ["Audio", ["Audio"]],
  ["Text", ["Text"]],
  ["Captions", ["Captions"]],
];
export function ProjectBinPanel() {
  const tab = useStudio((s) => s.tab);
  return (
    <>
      <nav aria-label="Project panels" className="panel-tabs">
        {groups.map(([name, tabs]) => (
          <button key={name} aria-pressed={tabs.includes(tab)} onClick={() => studio().setTab(tabs[0])}>
            {name}
          </button>
        ))}
      </nav>
      <div className="library-content">
        {tab === "Media" ? (
          <MediaBin />
        ) : tab === "Audio" ? (
          <AudioLibrary />
        ) : tab === "Captions" ? (
          <CaptionsPanel />
        ) : tab === "Text" ? (
          <Titles />
        ) : (
          <EffectsPanel folder={tab} />
        )}
      </div>
    </>
  );
}

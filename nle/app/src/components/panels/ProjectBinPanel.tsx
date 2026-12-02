import React, { useState } from "react";
import {
  AlertTriangle,
  AudioLines,
  Film,
  Grid2x2,
  Image as ImageIcon,
  Layers,
  List,
  Plus,
  RefreshCw,
  Search,
  Sparkles,
  Type,
  Upload,
  Wand2,
} from "lucide-react";
import { useStudioStore } from "../../store/useStudioStore";
import { MediaAsset, formatSmpteTimecode } from "../../types";
import { Button, IconButton } from "../ui/Button";

type BinTab = "media" | "effects" | "transitions" | "titles" | "audio" | "stock";

const EFFECTS_LIBRARY = [
  { id: "fx-grain", name: "35mm Film Grain", category: "Stylize" },
  { id: "fx-sharpen", name: "Unsharp Mask", category: "Sharpen" },
  { id: "fx-glow", name: "Halation Bloom", category: "Optical" },
  { id: "fx-blur", name: "Gaussian Blur", category: "Blur" },
  { id: "fx-denoise", name: "Voice Isolation", category: "Audio" },
  { id: "fx-comp", name: "Broadcast Compressor", category: "Audio" },
];

const TRANSITIONS_LIBRARY = [
  { id: "tr-dissolve", name: "Cross Dissolve", dur: "0.4s" },
  { id: "tr-dip", name: "Dip to Black", dur: "0.6s" },
  { id: "tr-whip", name: "Quick Whip Pan", dur: "0.25s" },
  { id: "tr-luma", name: "Luma Ink Reveal", dur: "0.5s" },
];

const TITLES_LIBRARY = [
  { id: "ti-lower", name: "Minimal Lower Third", text: "Speaker Name — Lead Designer" },
  { id: "ti-chapter", name: "Chapter Slate", text: "01 · Collaborative Editing" },
  { id: "ti-caption", name: "Clean Subtitle", text: "Edited together with AI agents." },
  { id: "ti-callout", name: "UI Callout Pill", text: "MCP Command Bus" },
];

const STOCK_LIBRARY = [
  { id: "st-studio", name: "Studio_Keylight_Bokeh_4K.mov", dur: "00:00:12:00", tag: "4K" },
  { id: "st-type", name: "Mechanical_Keyboard_Macro.mov", dur: "00:00:08:00", tag: "60fps" },
  { id: "st-room", name: "Room_Tone_Clean_48k.wav", dur: "00:00:30:00", tag: "Audio" },
];

export const ProjectBinPanel: React.FC = () => {
  const project = useStudioStore((s) => s.project);
  const playheadUs = useStudioStore((s) => s.playheadUs);
  const proxyBusyAssetId = useStudioStore((s) => s.proxyBusyAssetId);
  const importMedia = useStudioStore((s) => s.importMedia);
  const generateProxy = useStudioStore((s) => s.generateProxy);
  const relinkAsset = useStudioStore((s) => s.relinkAsset);
  const openInSource = useStudioStore((s) => s.openInSource);
  const dispatch = useStudioStore((s) => s.dispatch);
  const pushToast = useStudioStore((s) => s.pushToast);

  const [tab, setTab] = useState<BinTab>("media");
  const [viewMode, setViewMode] = useState<"grid" | "list">("grid");
  const [query, setQuery] = useState("");
  const [tagFilter, setTagFilter] = useState<string>("All");
  const [hoverScrub, setHoverScrub] = useState<{ id: string; frac: number } | null>(null);

  if (!project) return null;
  const fps = project.settings.fps ?? 30;
  const selectedClipId = project.selected_clip_ids[0];

  const assets = project.assets.filter((a) => {
    if (tab === "audio" && a.kind !== "audio") return false;
    if (query && !a.name.toLowerCase().includes(query.toLowerCase())) return false;
    if (tagFilter !== "All") {
      if (tagFilter === "Offline") return Boolean(a.missing);
      if (!(a.tags ?? []).includes(tagFilter)) return false;
    }
    return true;
  });

  const addAssetToTimeline = (asset: MediaAsset) => {
    if (asset.missing) {
      relinkAsset(asset.id);
      return;
    }
    const desiredKind = asset.kind === "audio" ? "audio" : "video";
    const track =
      project.tracks.find((t) => t.kind === desiredKind && t.targeted && !t.locked) ??
      project.tracks.find((t) => t.kind === desiredKind && !t.locked) ??
      project.tracks[0];
    if (!track) return;
    dispatch({
      type: "add_clip",
      track_id: track.id,
      asset_id: asset.id,
      name: asset.name,
      timeline_start_us: playheadUs,
      duration_us: Math.min(asset.duration_us || 5_000_000, 10_000_000),
    });
  };

  return (
    <div className="rf-panel rf-bin-panel">
      {/* Bin Category Tabs */}
      <div className="rf-bin-tabs" role="tablist" aria-label="Media Bin Categories">
        {(
          [
            ["media", "Media"],
            ["effects", "Effects"],
            ["transitions", "Transitions"],
            ["titles", "Titles"],
            ["audio", "Audio"],
            ["stock", "Stock"],
          ] as const
        ).map(([id, label]) => (
          <button
            key={id}
            type="button"
            role="tab"
            aria-selected={tab === id}
            className={`rf-bin-tab ${tab === id ? "is-active" : ""}`}
            onClick={() => setTab(id)}
          >
            {label}
          </button>
        ))}
      </div>

      {/* Search & View Bar */}
      <div className="rf-bin-toolbar">
        <div className="rf-search-box">
          <Search size={13} strokeWidth={1.5} className="rf-muted-icon" />
          <input
            className="rf-search-input"
            placeholder={`Search ${tab}...`}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
        </div>
        {(tab === "media" || tab === "audio") && (
          <>
            <IconButton
              label={viewMode === "grid" ? "Switch to List View" : "Switch to Grid View"}
              size="xs"
              onClick={() => setViewMode(viewMode === "grid" ? "list" : "grid")}
            >
              {viewMode === "grid" ? <List size={14} /> : <Grid2x2 size={14} />}
            </IconButton>
            <IconButton label="Import Media" shortcut="Cmd+I" size="xs" variant="surface" onClick={() => importMedia()}>
              <Upload size={13} />
            </IconButton>
          </>
        )}
      </div>

      {/* Tag Filters */}
      {tab === "media" && (
        <div className="rf-tag-strip">
          {["All", "A-Roll", "B-Roll", "Screen", "Offline"].map((t) => (
            <button
              key={t}
              type="button"
              className={`rf-tag-pill ${tagFilter === t ? "is-active" : ""}`}
              onClick={() => setTagFilter(t)}
            >
              {t}
            </button>
          ))}
        </div>
      )}

      {/* Bin Body */}
      <div className="rf-bin-scroll">
        {(tab === "media" || tab === "audio") && (
          <div className={viewMode === "grid" ? "rf-media-grid" : "rf-media-list"}>
            {assets.map((asset) => {
              const isHover = hoverScrub?.id === asset.id;
              const scrubUs = isHover ? Math.round(hoverScrub.frac * asset.duration_us) : asset.duration_us;
              return (
                <div
                  key={asset.id}
                  className={`rf-media-card ${viewMode === "list" ? "is-list" : ""} ${asset.missing ? "is-missing" : ""}`}
                  draggable={!asset.missing}
                  onDragStart={(e) => {
                    e.dataTransfer.setData("application/x-refilm-asset", JSON.stringify(asset));
                  }}
                  onDoubleClick={() => openInSource(asset.id)}
                >
                  <div
                    className="rf-media-thumb"
                    style={{
                      background: asset.missing
                        ? "rgba(229, 92, 101, 0.14)"
                        : `linear-gradient(135deg, ${asset.swatch_color ?? "#3A4E6E"}55, #141619)`,
                    }}
                    onMouseMove={(e) => {
                      if (asset.kind !== "video" || asset.missing) return;
                      const rect = e.currentTarget.getBoundingClientRect();
                      const frac = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
                      setHoverScrub({ id: asset.id, frac });
                    }}
                    onMouseLeave={() => setHoverScrub(null)}
                  >
                    <span className="rf-media-kind-icon">
                      {asset.missing ? (
                        <AlertTriangle size={16} className="rf-err-icon" />
                      ) : asset.kind === "audio" ? (
                        <AudioLines size={16} />
                      ) : asset.kind === "image" ? (
                        <ImageIcon size={16} />
                      ) : (
                        <Film size={16} />
                      )}
                    </span>

                    {/* Hover-scrub playhead line */}
                    {isHover && (
                      <span className="rf-thumb-scrub-line" style={{ left: `${hoverScrub.frac * 100}%` }} />
                    )}

                    <span className="rf-media-dur">{formatSmpteTimecode(scrubUs, fps)}</span>

                    {asset.proxy_path && !asset.missing && (
                      <span className="rf-proxy-pill" title="720p Proxy Ready">
                        PX
                      </span>
                    )}
                  </div>

                  <div className="rf-media-info">
                    <div className="rf-media-name" title={asset.name}>
                      {asset.name}
                    </div>
                    <div className="rf-media-sub">
                      {asset.missing ? (
                        <Button variant="danger" size="xs" onClick={() => relinkAsset(asset.id)}>
                          <RefreshCw size={11} /> Relink Media
                        </Button>
                      ) : (
                        <>
                          <div className="rf-ai-badges">
                            {(asset.ai_tags ?? []).map((tag) => (
                              <span key={tag} className="rf-ai-badge" title={`Auto-tagged by AI: ${tag}`}>
                                <Sparkles size={9} />
                                {tag === "transcribed" ? "CC" : tag === "scene_split" ? "Scenes" : "Faces"}
                              </span>
                            ))}
                          </div>
                          <div className="rf-media-actions">
                            {asset.kind === "video" && !asset.proxy_path && (
                              <IconButton
                                label="Generate 720p Proxy"
                                size="xs"
                                disabled={proxyBusyAssetId === asset.id}
                                onClick={() => generateProxy(asset.id)}
                              >
                                <Layers size={12} />
                              </IconButton>
                            )}
                            <IconButton
                              label="Insert at Playhead"
                              size="xs"
                              onClick={() => addAssetToTimeline(asset)}
                            >
                              <Plus size={12} />
                            </IconButton>
                          </div>
                        </>
                      )}
                    </div>
                  </div>
                </div>
              );
            })}
            {assets.length === 0 && (
              <div className="rf-empty-inline">No media matches your filter.</div>
            )}
          </div>
        )}

        {tab === "effects" && (
          <div className="rf-lib-list">
            {EFFECTS_LIBRARY.filter((e) => e.name.toLowerCase().includes(query.toLowerCase())).map((fx) => (
              <div key={fx.id} className="rf-lib-row">
                <Wand2 size={13} className="rf-muted-icon" />
                <div className="rf-lib-text">
                  <span>{fx.name}</span>
                  <span className="rf-muted-text">{fx.category}</span>
                </div>
                <Button
                  variant="ghost"
                  size="xs"
                  disabled={!selectedClipId}
                  disabledReason="Select a clip on the timeline first"
                  onClick={() => selectedClipId && dispatch({ type: "add_effect", clip_id: selectedClipId, kind: fx.name })}
                >
                  Apply
                </Button>
              </div>
            ))}
          </div>
        )}

        {tab === "transitions" && (
          <div className="rf-lib-list">
            {TRANSITIONS_LIBRARY.map((tr) => (
              <div key={tr.id} className="rf-lib-row">
                <Layers size={13} className="rf-muted-icon" />
                <div className="rf-lib-text">
                  <span>{tr.name}</span>
                  <span className="rf-mono-val">{tr.dur}</span>
                </div>
                <Button
                  variant="ghost"
                  size="xs"
                  onClick={() => pushToast({ kind: "info", title: `Applied ${tr.name}`, detail: "Added to active cut point." })}
                >
                  Add
                </Button>
              </div>
            ))}
          </div>
        )}

        {tab === "titles" && (
          <div className="rf-lib-list">
            {TITLES_LIBRARY.map((ti) => (
              <div key={ti.id} className="rf-lib-row">
                <Type size={13} className="rf-muted-icon" />
                <div className="rf-lib-text">
                  <span>{ti.name}</span>
                  <span className="rf-muted-text">{ti.text}</span>
                </div>
                <Button
                  variant="ghost"
                  size="xs"
                  onClick={() => {
                    const s1 = project.tracks.find((t) => t.kind === "subtitle") ?? project.tracks[0];
                    if (s1) {
                      dispatch({
                        type: "add_clip",
                        track_id: s1.id,
                        asset_id: ti.id,
                        name: ti.name,
                        category: "title",
                        timeline_start_us: playheadUs,
                        duration_us: 3_500_000,
                        text: ti.text,
                      });
                    }
                  }}
                >
                  Insert
                </Button>
              </div>
            ))}
          </div>
        )}

        {tab === "stock" && (
          <div className="rf-lib-list">
            {STOCK_LIBRARY.map((st) => (
              <div key={st.id} className="rf-lib-row">
                <Film size={13} className="rf-muted-icon" />
                <div className="rf-lib-text">
                  <span>{st.name}</span>
                  <span className="rf-muted-text">
                    {st.dur} · {st.tag}
                  </span>
                </div>
                <Button
                  variant="ghost"
                  size="xs"
                  onClick={() => pushToast({ kind: "success", title: "Stock Clip Added", detail: `${st.name} downloaded to Media Bin.` })}
                >
                  Import
                </Button>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
};

import {
  Bookmark,
  Check,
  ChevronRight,
  Clock3,
  Command,
  Film,
  FolderOpen,
  History,
  Keyboard,
  Monitor,
  Moon,
  Plus,
  Search,
  Settings2,
  Sun,
  Trash2,
} from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";
import { isTauriRuntime } from "../../engine/commandBus";
import { createDemoProject, duration, emptyProject, formatSeconds, id } from "../../engine/demoProject";
import { validateProject } from "../../engine/media";
import { readRecent, type Recent } from "../../engine/recent";
import { commands } from "../../shortcuts";
import { Guide } from "./Guide";
import { patch, studio, useStudioStore as useStudio } from "../../store/useStudioStore";
import { Modal, Select, Switch } from "../ui/Controls";
import { AgentControl } from "./AgentControl";
import { Assistant, Review } from "./Assistant";
import { ExportModal } from "./Export";
import { MulticamModal } from "./Multicam";
import { HardwareDriversModal } from "./HardwareDriversModal";

const close = () => studio().setDialog(null);
function Footer({ children }: { children: ReactNode }) {
  return (
    <>
      <button className="ghost-button" onClick={close}>
        Cancel
      </button>
      {children}
    </>
  );
}
function Sequence({ create }: { create: boolean }) {
  const p = useStudio((s) => s.project!);
  const [name, rename] = useState(create ? "Untitled project" : p.name);
  const [settings, update] = useState(create ? emptyProject().settings : p.settings);
  const { width, height, fps } = settings;
  const ratios = [
    ["Landscape", 16, 9],
    ["Portrait", 9, 16],
    ["Square", 1, 1],
    ["Social", 4, 5],
    ["Classic", 4, 3],
  ] as const;
  const valid = !!name.trim() && [width, height].every((n) => n >= 16 && n <= 8192 && n % 2 === 0);
  async function save() {
    if (!valid) return;
    try {
      if (create) await studio().load(emptyProject(name.trim(), settings));
      else if (await studio().dispatch({ type: "update_project_settings", name: name.trim(), settings }))
        close();
    } catch (e) {
      studio().error("Could not save settings", e);
    }
  }
  return (
    <Modal
      title={create ? "New project" : "Sequence settings"}
      onClose={close}
      icon={create ? Plus : Settings2}
      footer={
        <Footer>
          <button type="submit" form="sequence" disabled={!valid} className="primary">
            {create ? "Create project" : "Save changes"}
          </button>
        </Footer>
      }
    >
      <form
        id="sequence"
        className="stack"
        onSubmit={(e) => {
          e.preventDefault();
          void save();
        }}
      >
        <label className="field">
          Project name
          <input
            className="field-input"
            autoFocus
            onFocus={(e) => e.target.select()}
            value={name}
            maxLength={120}
            onChange={(e) => rename(e.target.value)}
          />
        </label>
        <div className="field">
          Aspect ratio
          <div className="ratio-row">
            {ratios.map(([label, w, h]) => {
              const selected = Math.abs(width / height - w / h) < 0.001;
              return (
                <button
                  type="button"
                  key={label}
                  title={label}
                  className={selected ? "selected" : ""}
                  onClick={() =>
                    update({
                      ...settings,
                      width: Math.round((w / Math.min(w, h)) * 540) * 2,
                      height: Math.round((h / Math.min(w, h)) * 540) * 2,
                    })
                  }
                >
                  <span style={{ aspectRatio: w + "/" + h, ...(w > h ? { width: 31 } : { height: 24 }) }} />
                  {w}∶{h}
                </button>
              );
            })}
          </div>
        </div>
        <div className="form-row">
          {(["width", "height"] as const).map((k) => (
            <label className="field" key={k}>
              {k === "width" ? "Width" : "Height"}
              <input
                type="number"
                className="field-input"
                min={16}
                max={8192}
                step={2}
                value={settings[k] || ""}
                onChange={(e) => update({ ...settings, [k]: +e.target.value })}
              />
            </label>
          ))}
          <label className="field">
            Frame rate
            <Select
              value={String(fps)}
              label="Frame rate"
              options={[...new Set([23.976, 24, 25, 29.97, 30, 50, 59.94, 60, 120, fps])].map((v) => [
                String(v),
                v + " fps",
              ])}
              onChange={(v) => update({ ...settings, fps: +v })}
            />
          </label>
        </div>
        {!valid && <p className="warning">Enter a name and even dimensions between 16 and 8192 pixels.</p>}
        {create && <p>Your current cut will stay in Recent projects on this device.</p>}
      </form>
    </Modal>
  );
}
function SearchCommands({ shortcuts }: { shortcuts: boolean }) {
  const [filter, setFilter] = useState("");
  const list = commands.filter(
    (c) => (c.keys || !shortcuts) && (c.label + " " + c.keys).toLowerCase().includes(filter.toLowerCase()),
  );
  const [cursor, setCursor] = useState(0);
  const run = (i: number) => {
    if (list[i]) {
      close();
      void list[i].run();
    }
  };
  useEffect(() => {
    document.getElementById("command-" + cursor)?.scrollIntoView({ block: "nearest" });
  }, [cursor]);
  return (
    <Modal
      title={shortcuts ? "Keyboard shortcuts" : "Find a command"}
      onClose={close}
      icon={shortcuts ? Keyboard : Command}
    >
      <label className="command-search">
        <Search size={17} />
        <input
          placeholder="Search actions and shortcuts"
          aria-label="Search actions and shortcuts"
          autoFocus
          value={filter}
          onChange={(e) => {
            setFilter(e.target.value);
            setCursor(0);
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter") run(cursor);
            if (e.key === "ArrowDown" || e.key === "ArrowUp") {
              e.preventDefault();
              setCursor(Math.max(0, Math.min(list.length - 1, cursor + (e.key === "ArrowDown" ? 1 : -1))));
            }
          }}
        />
      </label>
      <div className="command-list scroll">
        {list.map((c, i) => (
          <button
            id={"command-" + i}
            className={i === cursor ? "current" : ""}
            key={c.label}
            onClick={() => run(i)}
            onPointerMove={() => setCursor(i)}
          >
            {c.label}
            {c.keys && <kbd>{c.keys}</kbd>}
          </button>
        ))}
        {!list.length && <p className="empty">No matching commands.</p>}
      </div>
    </Modal>
  );
}
function HistoryModal() {
  const history = useStudio((s) => s.history);
  return (
    <Modal title="Edit history" icon={History} onClose={close}>
      <p>Select an edit to return to that point in this session.</p>
      <div className="list-row-group">
        {[...history].reverse().map((h) => (
          <button
            key={h.index}
            className={"list-row" + (h.current ? " current" : "")}
            onClick={() => {
              void studio().jumpToHistory(h.index);
              close();
            }}
          >
            <span className="mono">{String(h.index + 1).padStart(2, "0")}</span>
            <span>{h.label}</span>
            <small>{h.actor_name ?? "You"}</small>
            {h.current ? <Check size={16} /> : <ChevronRight size={16} />}
          </button>
        ))}
      </div>
    </Modal>
  );
}
function RecentModal() {
  const [items, set] = useState<Recent[] | null>(null);
  const p = useStudio((s) => s.project!);
  useEffect(() => {
    readRecent()
      .then(set)
      .catch(() => set([]));
  }, []);
  const rows = items?.filter((row) => row.project.id !== p.id || row.projectPath !== studio().projectPath);
  return (
    <Modal
      title="Recent projects"
      icon={Clock3}
      onClose={close}
      footer={
        <button className="secondary" onClick={() => studio().openProject()}>
          <FolderOpen size={15} />
          Open from file
        </button>
      }
    >
      <p>Recovery copies of the last 12 projects closed on this device.</p>
      <div className="list-row-group">
        {rows?.map((r) => (
          <button
            className="list-row"
            key={r.modified}
            onClick={async () => {
              try {
                await studio().load(validateProject(r.project), r.projectPath);
              } catch (e) {
                studio().error("Open failed", e);
              }
            }}
          >
            <Film size={16} />
            <span>{r.project.name}</span>
            <small>
              {formatSeconds(duration(r.project))} · {new Date(r.modified).toLocaleDateString()}
            </small>
            <ChevronRight size={16} />
          </button>
        ))}
        {!rows?.length && (
          <p className="empty">{items ? "No other projects yet." : "Looking for projects…"}</p>
        )}
      </div>
    </Modal>
  );
}
function Preferences() {
  const [theme, setTheme] = useState(document.documentElement.dataset.theme);
  const snap = useStudio((s) => s.snapping);
  const q = useStudio((s) => s.qualityDivisor);
  const proxies = useStudio((s) => s.project!.use_proxies);
  return (
    <Modal title="Preferences" icon={Settings2} onClose={close}>
      <div className="stack">
        <div className="pref">
          <h3>Appearance</h3>
          <div className="pill-options">
            {(["dark", "light"] as const).map((t) => (
              <button
                key={t}
                className={t === theme ? "selected" : ""}
                onClick={() => {
                  document.documentElement.dataset.theme = t;
                  setTheme(t);
                  try {
                    localStorage.setItem("refilm.theme", t);
                  } catch {
                    /* Session only */
                  }
                }}
              >
                {t === "dark" ? <Moon size={15} /> : <Sun size={15} />}
                {t === "dark" ? "Dark" : "Light"}
              </button>
            ))}
          </div>
        </div>
        <div className="pref">
          <h3>Preview resolution</h3>
          <Select
            label="Preview resolution"
            value={String(q)}
            onChange={(v) => studio().setQuality(+v)}
            options={[
              ["1", "Full"],
              ["2", "Half"],
              ["4", "Quarter"],
            ]}
          />
        </div>
        <div className="pref">
          <h3>Snap to clips and markers</h3>
          <Switch
            label="Snap to clips and markers"
            checked={snap}
            onChange={(snapping) => patch({ snapping })}
          />
        </div>
        {isTauriRuntime() && (
          <>
            <div className="pref">
              <h3>Use proxies for playback</h3>
              <Switch
                label="Use proxies"
                checked={!!proxies}
                onChange={(enabled) => studio().dispatch({ type: "set_use_proxies", enabled })}
              />
            </div>
            <button
              className="secondary"
              onClick={() => {
                close();
                studio().setHardwareModalOpen(true);
              }}
            >
              <Monitor size={16} />
              Hardware & drivers
            </button>
          </>
        )}
        <button className="secondary" onClick={() => studio().setDialog("shortcuts")}>
          <Keyboard size={16} />
          Keyboard shortcuts
        </button>
      </div>
    </Modal>
  );
}
function Marker() {
  const m = useStudio((s) => s.project?.markers.find((a) => a.id === s.editingMarker));
  const [label, rename] = useState(m?.label ?? "");
  const [color, pick] = useState(m?.color ?? "#ffc179");
  if (!m) return null;
  const remove = { type: "remove_marker", marker_id: m.id };
  return (
    <Modal
      title="Edit marker"
      icon={Bookmark}
      onClose={close}
      footer={
        <>
          <button
            className="ghost-button"
            onClick={() => {
              void studio().dispatch(remove);
              close();
            }}
          >
            <Trash2 size={15} />
            Remove
          </button>
          <div className="spacer" />
          <button
            className="primary"
            disabled={!label.trim()}
            onClick={() => {
              void studio().dispatch({
                type: "batch",
                label: "Edit marker",
                commands: [remove, { type: "add_marker", label, color, time_us: m.time_us }],
              });
              close();
            }}
          >
            Save marker
          </button>
        </>
      }
    >
      <div className="form-row">
        <input type="color" aria-label="Marker color" value={color} onChange={(e) => pick(e.target.value)} />
        <input
          className="field-input"
          aria-label="Label"
          style={{ flex: 1 }}
          value={label}
          onChange={(e) => rename(e.target.value)}
        />
      </div>
    </Modal>
  );
}
function DeleteMedia() {
  const p = useStudio((s) => s.project!),
    asset = useStudio((s) => s.removingAsset);
  const a = p.assets.find((a) => a.id === asset);
  const count = p.tracks.flatMap((t) => t.clips).filter((c) => c.asset_id === asset).length;
  return (
    <Modal
      title="Remove media?"
      onClose={close}
      footer={
        <Footer>
          <button
            className="destructive"
            onClick={async () => {
              if (await studio().dispatch({ type: "remove_media", asset_id: asset })) {
                if (studio().sourceAssetId === asset) studio().openInSource(null);
                close();
              }
            }}
          >
            Remove
          </button>
        </Footer>
      }
    >
      <p>
        This removes {a?.name} from the project
        {count ? " and " + count + " linked clip" + (count !== 1 ? "s" : "") + " from the timeline" : ""}. The
        original file stays on disk.
      </p>
    </Modal>
  );
}
function Sample() {
  return (
    <Modal
      title="Open Alpine Escape?"
      onClose={close}
      footer={
        <Footer>
          <button
            className="primary"
            onClick={() =>
              studio()
                .load({ ...createDemoProject(), id: id("sample") })
                .catch((e) => studio().error("Open failed", e))
            }
          >
            Open sample
          </button>
        </Footer>
      }
    >
      <p>
        Explore the 28-second sample cut with its video, titles, music, and ambient sound. Your current
        project will stay in Recent projects.
      </p>
    </Modal>
  );
}
export function StudioModals() {
  const dialog = useStudio((s) => s.dialog);
  const hardware = useStudio((s) => s.hardwareModalOpen);
  if (hardware) return <HardwareDriversModal />;
  switch (dialog) {
    case "multicam":
      return <MulticamModal />;
    case "new":
    case "sequence":
      return <Sequence create={dialog === "new"} />;
    case "confirm":
      return <Sample />;
    case "open":
      return <RecentModal />;
    case "commands":
    case "shortcuts":
      return <SearchCommands shortcuts={dialog === "shortcuts"} />;
    case "guide":
      return <Guide />;
    case "history":
      return <HistoryModal />;
    case "deleteMedia":
      return <DeleteMedia />;
    case "marker":
      return <Marker />;
    case "settings":
      return <Preferences />;
    case "export":
      return <ExportModal />;
    case "review":
      return <Review />;
    case "agents":
      return <AgentControl />;
    case "assistant":
      return <Assistant />;
    default:
      return null;
  }
}

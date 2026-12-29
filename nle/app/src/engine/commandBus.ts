import { invoke } from "@tauri-apps/api/core";
import {
  AgentLock,
  BlendMode,
  Clip,
  ClipTransition,
  CropProps,
  Easing,
  Keyframe,
  Mask,
  Project,
  TextStyle,
  Track,
  TrackEq,
} from "../types";
import { DEFAULT_COLOR, DEFAULT_TRANSFORM, id as newId } from "./demoProject";
import * as edits from "./edits";

export function isTauriRuntime(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

export interface CommandResult {
  ok: boolean;
  project?: Project;
  error?: {
    code: "LOCKED_TARGET" | "NOT_FOUND" | "INVALID_RANGE" | "PERMISSION_DENIED" | "ENGINE_ERROR";
    message: string;
    details?: Record<string, unknown>;
  };
  summary: string;
  touchedClipIds: string[];
}

function cloneProject(p: Project): Project {
  return structuredClone(p);
}

function findClipInProject(p: Project, clipId: string): { track: Track; clip: Clip; index: number } | null {
  for (const track of p.tracks) {
    const index = track.clips.findIndex((c) => c.id === clipId);
    if (index !== -1) return { track, clip: track.clips[index], index };
  }
  return null;
}

function checkAgentLock(
  locks: AgentLock[],
  actorKind: "human" | "agent",
  trackId?: string,
  clipId?: string,
  startUs?: number,
  endUs?: number,
): AgentLock | null {
  if (actorKind === "human") return null;
  for (const lock of locks) {
    if (lock.scope === "track" && trackId && lock.target_id === trackId) return lock;
    if (lock.scope === "clip" && clipId && lock.target_id === clipId) return lock;
    if (
      lock.scope === "range" &&
      lock.start_us !== undefined &&
      lock.end_us !== undefined &&
      startUs !== undefined
    ) {
      const e = endUs ?? startUs;
      if (startUs < lock.end_us && e > lock.start_us) return lock;
    }
  }
  return null;
}

const UPDATED: Record<string, "transform" | "color" | "audio" | "crop" | "mask"> = {
  set_clip_mask: "mask",
  update_transform: "transform",
  update_color: "color",
  update_audio: "audio",
  update_clip_crop: "crop",
};
const withSection = (p: Project, clipId: string, section: string, value: unknown): Project => ({
  ...p,
  tracks: p.tracks.map((t) => ({
    ...t,
    clips: t.clips.map((c) => (c.id === clipId ? { ...c, [section]: value } : c)),
  })),
});

/**
 * Translate rich frontend/UI command objects into exact Rust `refilm_core::Command`
 * serde payloads so EVERY edit executes natively in Rust `ProjectStore`, GPU Compositor,
 * and PipeWire AudioEngine.
 */
export function toRustCommand(
  current: Project,
  command: Record<string, unknown>,
): Record<string, unknown> | null {
  const type = String(command.type ?? "");

  if (type === "batch" && Array.isArray(command.commands)) {
    // Partial updates are merged with the clip. Later ones in a batch must see
    // what earlier ones changed, or they would put the old values back.
    let working = current;
    const mapped = (command.commands as Record<string, unknown>[])
      .map((c) => {
        const result = toRustCommand(working, c);
        const section = UPDATED[String(c.type)];
        if (section && result) working = withSection(working, String(c.clip_id), section, result[section]);
        return result;
      })
      .filter((c): c is Record<string, unknown> => c !== null);
    if (!mapped.length || mapped.length !== command.commands.length) return null;
    return {
      type: "batch",
      label: String(command.label ?? "Batch Edit"),
      commands: mapped,
    };
  }

  switch (type) {
    case "rename_project":
      return {
        type: "update_project_settings",
        name: String(command.name ?? current.name),
        settings: null,
      };

    case "update_project_settings":
      return command;

    case "select_clips":
    case "set_selection":
      return {
        type: "set_selection",
        clip_ids: Array.isArray(command.clip_ids) ? command.clip_ids : [],
      };

    case "set_in_out":
      return {
        type: "set_in_out",
        in_point_us: "in_point_us" in command ? (command.in_point_us ?? null) : (current.in_point_us ?? null),
        out_point_us:
          "out_point_us" in command ? (command.out_point_us ?? null) : (current.out_point_us ?? null),
      };

    case "set_use_proxies":
      return { type: "set_use_proxies", enabled: Boolean(command.enabled) };

    case "add_marker":
      return {
        type: "add_marker",
        time_us: Math.max(0, Math.round(Number(command.time_us ?? current.playhead_us))),
        label: String(command.label ?? "Marker"),
        color: command.color ? String(command.color) : "#6C7CFF",
      };

    case "remove_marker":
      return { type: "remove_marker", marker_id: String(command.marker_id ?? "") };

    case "add_track": {
      const kind = (command.kind as Track["kind"]) ?? "video";
      const count = current.tracks.filter((t) => t.kind === kind).length + 1;
      const prefix = kind === "video" ? "V" : kind === "audio" ? "A" : "T";
      return {
        type: "add_track",
        name: String(command.name ?? `${prefix}${count}`),
        kind,
      };
    }

    case "update_track": {
      const trackId = String(command.track_id ?? "");
      const hasFlag = "muted" in command || "solo" in command || "locked" in command || "visible" in command;
      const hasAudio =
        "gain" in command || "pan" in command || "targeted" in command || "sync_lock" in command;
      const hasName = typeof command.name === "string" && command.name.trim().length > 0;
      const parts: Record<string, unknown>[] = [];
      if (hasName) {
        parts.push({ type: "rename_track", track_id: trackId, name: String(command.name).trim() });
      }
      if (hasFlag) {
        parts.push({
          type: "set_track_flags",
          track_id: trackId,
          muted: typeof command.muted === "boolean" ? command.muted : null,
          solo: typeof command.solo === "boolean" ? command.solo : null,
          locked: typeof command.locked === "boolean" ? command.locked : null,
          visible: typeof command.visible === "boolean" ? command.visible : null,
        });
      }
      if (hasAudio) {
        parts.push({
          type: "set_track_audio",
          track_id: trackId,
          gain: typeof command.gain === "number" ? command.gain : null,
          pan: typeof command.pan === "number" ? command.pan : null,
          targeted: typeof command.targeted === "boolean" ? command.targeted : null,
          sync_lock: typeof command.sync_lock === "boolean" ? command.sync_lock : null,
        });
      }
      if (parts.length === 1) return parts[0];
      if (parts.length > 1) return { type: "batch", label: "Update track", commands: parts };
      return null;
    }

    case "remove_track":
      return { type: "remove_track", track_id: String(command.track_id ?? "") };

    case "rename_track":
      return {
        type: "rename_track",
        track_id: String(command.track_id ?? ""),
        name: String(command.name ?? "").trim(),
      };

    case "reorder_track":
      return {
        type: "reorder_track",
        track_id: String(command.track_id ?? ""),
        new_index: Math.max(0, Math.round(Number(command.new_index ?? 0))),
      };

    case "rename_clip":
      return {
        type: "rename_clip",
        clip_id: String(command.clip_id ?? ""),
        name: String(command.name ?? "").trim(),
      };

    case "set_clip_label":
      return {
        type: "set_clip_label",
        clip_id: String(command.clip_id ?? ""),
        label_color: typeof command.label_color === "string" ? command.label_color : null,
      };

    case "set_track_flags":
    case "set_track_audio":
    case "set_track_eq":
      return command;

    case "add_clip": {
      const rawAssetId = String(command.asset_id ?? "");
      const assetId =
        rawAssetId.startsWith("ti-") || rawAssetId === "title-custom"
          ? "title"
          : rawAssetId === "adjustment"
            ? "adjustment"
            : rawAssetId;
      return {
        type: "add_clip",
        track_id: String(command.track_id ?? current.tracks[0]?.id ?? ""),
        asset_id: assetId,
        name: command.name ? String(command.name) : null,
        timeline_start_us: Math.max(0, Math.round(Number(command.timeline_start_us ?? 0))),
        source_in_us:
          command.source_in_us !== undefined ? Math.max(0, Math.round(Number(command.source_in_us))) : 0,
        duration_us:
          command.duration_us !== undefined
            ? Math.max(16_666, Math.round(Number(command.duration_us)))
            : null,
        text: typeof command.text === "string" ? command.text : null,
        text_style: command.text_style ?? null,
        audio: command.audio ?? null,
      };
    }

    case "insert_clip":
      return {
        type: "insert_clip",
        track_id: String(command.track_id ?? current.tracks[0]?.id ?? ""),
        asset_id: String(command.asset_id ?? ""),
        timeline_start_us: Math.max(0, Math.round(Number(command.timeline_start_us ?? 0))),
        source_in_us:
          command.source_in_us !== undefined ? Math.max(0, Math.round(Number(command.source_in_us))) : null,
        duration_us:
          command.duration_us !== undefined
            ? Math.max(16_666, Math.round(Number(command.duration_us)))
            : null,
        ripple: Boolean(command.ripple),
      };

    case "move_clip":
      return {
        type: "move_clip",
        clip_id: String(command.clip_id ?? ""),
        target_track_id: command.target_track_id ? String(command.target_track_id) : null,
        new_timeline_start_us: Math.max(
          0,
          Math.round(Number(command.new_timeline_start_us ?? command.new_start_us ?? 0)),
        ),
      };

    case "trim_clip": {
      const clipId = String(command.clip_id ?? "");
      const loc = findClipInProject(current, clipId);
      if (!loc) return null;
      const deltaIn =
        command.delta_in_us !== undefined
          ? Math.round(Number(command.delta_in_us))
          : command.new_start_us !== undefined
            ? Math.round(Number(command.new_start_us)) - loc.clip.timeline_start_us
            : null;
      return {
        type: "trim_clip",
        clip_id: clipId,
        delta_in_us: deltaIn && deltaIn !== 0 ? deltaIn : null,
        new_duration_us:
          command.new_duration_us !== undefined
            ? Math.max(16_666, Math.round(Number(command.new_duration_us)))
            : null,
        ripple: Boolean(command.ripple),
      };
    }

    case "split_clip":
      return {
        type: "split_clip",
        clip_id: String(command.clip_id ?? ""),
        at_timeline_us: Math.round(
          Number(command.at_timeline_us ?? command.split_time_us ?? current.playhead_us),
        ),
      };

    case "remove_clip":
    case "delete_clip":
      return {
        type: "remove_clip",
        clip_id: String(command.clip_id ?? ""),
        ripple: Boolean(command.ripple),
      };

    case "update_transform": {
      const clipId = String(command.clip_id ?? "");
      const loc = findClipInProject(current, clipId);
      if (!loc) return null;
      const merged = {
        ...DEFAULT_TRANSFORM,
        ...loc.clip.transform,
        ...(command.transform as Partial<Clip["transform"]>),
      };
      return { type: "update_transform", clip_id: clipId, transform: merged };
    }

    case "update_color": {
      const clipId = String(command.clip_id ?? "");
      const loc = findClipInProject(current, clipId);
      if (!loc) return null;
      const merged = {
        ...DEFAULT_COLOR,
        ...loc.clip.color,
        ...(command.color as Partial<Clip["color"]>),
      };
      return { type: "update_color", clip_id: clipId, color: merged };
    }

    case "update_audio": {
      const clipId = String(command.clip_id ?? "");
      const loc = findClipInProject(current, clipId);
      if (!loc) return null;
      const merged = {
        ...loc.clip.audio,
        ...(command.audio as Partial<Clip["audio"]>),
      };
      return { type: "update_audio", clip_id: clipId, audio: merged };
    }

    case "update_clip_crop": {
      const clipId = String(command.clip_id ?? "");
      const loc = findClipInProject(current, clipId);
      if (!loc) return null;
      const base: CropProps = loc.clip.crop ?? {
        left: 0,
        right: 0,
        top: 0,
        bottom: 0,
        feather: 0,
      };
      return {
        type: "update_clip_crop",
        clip_id: clipId,
        crop: { ...base, ...(command.crop as Partial<CropProps>) },
      };
    }

    case "set_clip_mask": {
      const clipId = String(command.clip_id ?? "");
      const loc = findClipInProject(current, clipId);
      if (!loc) return null;
      const mask = command.mask as Partial<Mask> | null | undefined;
      return {
        type: "set_clip_mask",
        clip_id: clipId,
        mask: mask ? { ...edits.DEFAULT_MASK, ...loc.clip.mask, ...mask } : null,
      };
    }

    case "set_clip_transition":
      return {
        type: "set_clip_transition",
        clip_id: String(command.clip_id ?? ""),
        edge: String(command.edge ?? "in"),
        transition: command.transition ?? null,
      };

    case "set_clip_text":
    case "update_clip_text":
      return {
        type: "update_clip_text",
        clip_id: String(command.clip_id ?? ""),
        text: "text" in command ? (command.text as string | null) : null,
        style: "style" in command ? (command.style as TextStyle | null) : null,
      };

    case "set_clip_speed":
      return {
        type: "set_clip_speed",
        clip_id: String(command.clip_id ?? ""),
        speed: Number(command.speed ?? 1),
      };

    case "set_clip_enabled":
      return {
        type: "set_clip_enabled",
        clip_id: String(command.clip_id ?? ""),
        enabled: Boolean(command.enabled),
      };

    case "set_clip_blend_mode":
      return {
        type: "set_clip_blend_mode",
        clip_id: String(command.clip_id ?? ""),
        blend_mode: String(command.blend_mode ?? "normal"),
      };

    case "add_effect":
      return {
        type: "add_effect",
        clip_id: String(command.clip_id ?? ""),
        kind: String(command.kind ?? "Gaussian Blur"),
        params: (command.params as Record<string, unknown>) ?? {},
      };

    case "update_effect":
    case "remove_effect":
    case "paste_clip":
    case "freeze_frame":
    case "slip_clip":
    case "slide_clip":
    case "roll_edit":
    case "rate_stretch_clip":
    case "duplicate_clip":
    case "set_clip_reverse":
    case "set_speed_ramp":
    case "set_keyframes":
    case "create_multicam":
    case "switch_angle":
    case "install_plugin":
    case "remove_plugin":
    case "link_clips":
    case "unlink_clip":
    case "lift_range":
    case "extract_range":
    case "relink_media":
    case "set_transcript":
      return command;

    case "set_keyframe":
      return {
        type: "set_keyframe",
        clip_id: String(command.clip_id ?? ""),
        property: String(command.property ?? "transform.opacity"),
        local_time_us: Math.max(0, Math.round(Number(command.local_time_us ?? command.time_us ?? 0))),
        value: Number(command.value ?? 1),
        easing: String(command.easing ?? "ease_in_out"),
      };

    case "remove_keyframe":
      return {
        type: "remove_keyframe",
        clip_id: String(command.clip_id ?? ""),
        property: String(command.property ?? ""),
        local_time_us: Math.max(0, Math.round(Number(command.local_time_us ?? command.time_us ?? 0))),
      };

    default:
      return command;
  }
}

/**
 * Pure local OTIO-like command reducer — used in browser mode AND for
 * lock validation & live proposal previewing.
 */
export function applyLocalCommand(
  current: Project,
  command: Record<string, unknown>,
  locks: AgentLock[],
  actorKind: "human" | "agent" = "human",
): CommandResult {
  const selection = ["select_clips", "set_selection"].includes(String(command.type));
  const next = selection ? { ...current } : cloneProject(current);
  let res: CommandResult;
  try {
    res = reduce(next, command, locks, actorKind);
  } catch (e) {
    if (!(e instanceof edits.EditError)) throw e;
    return {
      ok: false,
      summary: e.message,
      error: { message: e.message, code: e.code },
      touchedClipIds: [],
    };
  }
  if (res.project && !selection) {
    edits.repairLinks(next);
    next.revision = current.revision + 1;
    for (const track of next.tracks) track.clips.sort((a, b) => a.timeline_start_us - b.timeline_start_us);
    next.selected_clip_ids = next.selected_clip_ids.filter((id) => findClipInProject(next, id));
  }
  return res;
}

// Mutate a single private working copy across the batch. No partially edited
// project is published when one of its commands fails.
function reduce(
  next: Project,
  command: Record<string, unknown>,
  locks: AgentLock[],
  actorKind: "human" | "agent",
): CommandResult {
  const type = String(command.type ?? "");
  const touched: string[] = [];
  const findClipLoc = (id: string) => findClipInProject(next, id);
  const fail = (
    message: string,
    code: NonNullable<CommandResult["error"]>["code"] = "INVALID_RANGE",
  ): CommandResult => ({ ok: false, summary: message, error: { message, code }, touchedClipIds: [] });
  const done = (summary: string): CommandResult => ({
    ok: true,
    summary,
    project: next,
    touchedClipIds: touched,
  });
  // Agents can hold a clip, a track or a time range for themselves.
  const guard = (trackId: unknown, clipId?: string, start?: number, end?: number) => {
    const lock = checkAgentLock(locks, actorKind, String(trackId), clipId, start, end);
    if (lock) throw new edits.EditError(`Locked by ${lock.owner_name}: "${lock.reason}"`, "LOCKED_TARGET");
  };
  const guardClip = (clipId: unknown) => {
    const { track, clip } = edits.locate(next, clipId);
    guard(track.id, clip.id, clip.timeline_start_us, clip.timeline_start_us + clip.duration_us);
  };
  if (type === "batch" && Array.isArray(command.commands)) {
    if (!command.commands.length) return fail("No edits to apply");
    for (const sub of command.commands as Record<string, unknown>[]) {
      const result = reduce(next, sub, locks, actorKind);
      if (!result.ok) return result;
      touched.push(...result.touchedClipIds);
    }
    return done(String(command.label ?? "Batch edit"));
  }
  for (const track of next.tracks) {
    if (!track.locked) continue;
    const touches = track.clips.some(
      (c) =>
        c.id === command.clip_id ||
        c.id === command.left_clip_id ||
        c.id === command.right_clip_id ||
        (type === "remove_media" && c.asset_id === command.asset_id),
    );
    if (
      touches ||
      command.target_track_id === track.id ||
      (command.track_id === track.id && ["add_clip", "insert_clip", "remove_track"].includes(type))
    )
      return fail("Unlock " + track.name + " to edit this track.", "LOCKED_TARGET");
  }
  switch (type) {
    case "update_project_settings": {
      if (typeof command.name === "string" && command.name.trim()) next.name = command.name.trim();
      if (command.settings) {
        const v = command.settings as Project["settings"];
        if (!(
          v.fps >= 1 &&
          v.fps <= 240 &&
          v.width >= 1 &&
          v.width <= 8192 &&
          v.height >= 1 &&
          v.height <= 8192
        ))
          return fail("Invalid sequence settings");
        next.settings = { ...v };
      }
      return done("Updated project settings");
    }
    case "import_media": {
      const asset = command.asset as Project["assets"][number];
      if (!asset?.id) return fail("Invalid media");
      next.assets = next.assets.filter((a) => a.id !== asset.id).concat(asset);
      return done("Imported " + asset.name);
    }
    case "remove_media":
      next.assets = next.assets.filter((a) => a.id !== command.asset_id);
      for (const t of next.tracks) t.clips = t.clips.filter((c) => c.asset_id !== command.asset_id);
      return done("Removed media");
    case "remove_track": {
      if (next.tracks.length <= 1) return fail("Cannot remove the last remaining track");
      const before = next.tracks.length;
      next.tracks = next.tracks.filter((t) => t.id !== command.track_id);
      if (next.tracks.length === before) return fail("Track not found", "NOT_FOUND");
      return done("Removed track");
    }
    case "rename_track": {
      const name = String(command.name ?? "").trim();
      if (!name) return fail("Track name cannot be empty");
      const track = next.tracks.find((t) => t.id === command.track_id);
      if (!track) return fail("Track not found", "NOT_FOUND");
      track.name = name;
      return done(`Renamed track to "${name}"`);
    }
    case "reorder_track": {
      const idx = next.tracks.findIndex((t) => t.id === command.track_id);
      if (idx === -1) return fail("Track not found", "NOT_FOUND");
      const [track] = next.tracks.splice(idx, 1);
      const target = Math.max(0, Math.min(next.tracks.length, Math.round(Number(command.new_index ?? idx))));
      next.tracks.splice(target, 0, track);
      return done(`Moved track ${track.name}`);
    }
    case "rename_clip": {
      const name = String(command.name ?? "").trim();
      if (!name) return fail("Clip name cannot be empty");
      const loc = findClipLoc(String(command.clip_id ?? ""));
      if (!loc) return fail("Clip not found", "NOT_FOUND");
      loc.clip.name = name;
      touched.push(loc.clip.id);
      return done(`Renamed clip to "${name}"`);
    }
    case "set_clip_label": {
      const loc = findClipLoc(String(command.clip_id ?? ""));
      if (!loc) return fail("Clip not found", "NOT_FOUND");
      loc.clip.label_color = typeof command.label_color === "string" ? command.label_color : null;
      touched.push(loc.clip.id);
      return done(`Updated label on "${loc.clip.name}"`);
    }
    case "set_transcript":
      next.transcripts = command.segments as Project["transcripts"];
      return done("Updated transcript");
    case "remove_marker":
      if (!next.markers.some((m) => m.id === command.marker_id)) return fail("Marker not found", "NOT_FOUND");
      next.markers = next.markers.filter((m) => m.id !== command.marker_id);
      return done("Removed marker");
    case "rename_project": {
      const name = String(command.name ?? "").trim();
      if (!name)
        return {
          ok: false,
          error: { code: "INVALID_RANGE", message: "Project name cannot be empty" },
          summary: "Rename failed",
          touchedClipIds: [],
        };
      next.name = name;
      next.revision += 1;
      return { ok: true, project: next, summary: `Renamed project to "${name}"`, touchedClipIds: [] };
    }

    case "select_clips":
    case "set_selection": {
      next.selected_clip_ids = Array.isArray(command.clip_ids) ? (command.clip_ids as string[]) : [];
      return {
        ok: true,
        project: next,
        summary: "Updated selection",
        touchedClipIds: next.selected_clip_ids,
      };
    }

    case "set_in_out": {
      if ("in_point_us" in command) next.in_point_us = command.in_point_us as number | null;
      if ("out_point_us" in command) next.out_point_us = command.out_point_us as number | null;
      next.revision += 1;
      return { ok: true, project: next, summary: "Updated In/Out range", touchedClipIds: [] };
    }

    case "set_use_proxies": {
      next.use_proxies = Boolean(command.enabled);
      next.revision += 1;
      return {
        ok: true,
        project: next,
        summary: next.use_proxies ? "Enabled proxies" : "Disabled proxies",
        touchedClipIds: [],
      };
    }

    case "add_marker": {
      const time_us = Math.max(0, Math.round(Number(command.time_us ?? next.playhead_us)));
      const label = String(command.label ?? "Marker");
      const color = String(command.color ?? (actorKind === "agent" ? "#E8A94A" : "#6C7CFF"));
      next.markers.push({
        id: `m-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        time_us,
        label,
        color,
      });
      next.revision += 1;
      return { ok: true, project: next, summary: `Added marker "${label}"`, touchedClipIds: [] };
    }

    case "add_track": {
      const kind = (command.kind as Track["kind"]) ?? "video";
      const count = next.tracks.filter((t) => t.kind === kind).length + 1;
      const prefix = kind === "video" ? "V" : kind === "audio" ? "A" : "T";
      const track: Track = {
        id: `t-${prefix.toLowerCase()}${count}-${Date.now().toString(36)}`,
        name: String(command.name ?? `${prefix}${count}`),
        kind,
        muted: false,
        solo: false,
        locked: false,
        visible: true,
        targeted: false,
        sync_lock: true,
        gain: 1,
        pan: 0,
        eq: { low_db: 0, mid_db: 0, high_db: 0 },
        height_preset: kind === "subtitle" ? "compact" : "normal",
        clips: [],
      };
      next.tracks.push(track);
      next.revision += 1;
      return { ok: true, project: next, summary: `Added track ${track.name}`, touchedClipIds: [] };
    }

    case "update_track":
    case "set_track_flags":
    case "set_track_audio": {
      const track = next.tracks.find((t) => t.id === command.track_id);
      if (!track)
        return {
          ok: false,
          error: { code: "NOT_FOUND", message: "Track not found" },
          summary: "Track not found",
          touchedClipIds: [],
        };
      if (typeof command.muted === "boolean") track.muted = command.muted;
      if (typeof command.solo === "boolean") track.solo = command.solo;
      if (typeof command.locked === "boolean") track.locked = command.locked;
      if (typeof command.visible === "boolean") track.visible = command.visible;
      if (typeof command.targeted === "boolean") track.targeted = command.targeted;
      if (typeof command.sync_lock === "boolean") track.sync_lock = command.sync_lock;
      if (typeof command.gain === "number") track.gain = command.gain;
      if (typeof command.pan === "number") track.pan = command.pan;
      if (typeof command.collapsed === "boolean") track.collapsed = command.collapsed;
      if (typeof command.height_preset === "string")
        track.height_preset = command.height_preset as Track["height_preset"];
      if (typeof command.name === "string") track.name = command.name;
      next.revision += 1;
      return { ok: true, project: next, summary: `Updated track ${track.name}`, touchedClipIds: [] };
    }

    case "set_track_eq": {
      const track = next.tracks.find((t) => t.id === command.track_id);
      if (!track)
        return {
          ok: false,
          error: { code: "NOT_FOUND", message: "Track not found" },
          summary: "Track not found",
          touchedClipIds: [],
        };
      track.eq = {
        ...(track.eq ?? { low_db: 0, mid_db: 0, high_db: 0 }),
        ...(command.eq as Partial<TrackEq>),
      };
      next.revision += 1;
      return { ok: true, project: next, summary: `Updated EQ on ${track.name}`, touchedClipIds: [] };
    }

    case "add_clip":
    case "insert_clip": {
      const start = Math.max(0, Math.round(Number(command.timeline_start_us ?? 0)));
      guard(command.track_id, undefined, start, start + Number(command.duration_us ?? 0));
      const { clip, track } = edits.add(next, command);
      next.selected_clip_ids = [clip.id];
      touched.push(clip.id);
      return done(`Added "${clip.name}" on ${track.name}`);
    }

    case "paste_clip": {
      guard(command.track_id);
      const clip = edits.paste(next, command);
      next.selected_clip_ids = [clip.id];
      touched.push(clip.id);
      return done(`Pasted "${clip.name}"`);
    }

    case "move_clip": {
      const { track, clip } = edits.locate(next, command.clip_id);
      const start = Number(command.new_timeline_start_us ?? command.new_start_us ?? clip.timeline_start_us);
      guard(command.target_track_id ?? track.id, clip.id, start, start + clip.duration_us);
      touched.push(...edits.move(next, command).map((c) => c.id));
      return done(`Moved "${clip.name}"`);
    }

    case "trim_clip": {
      guardClip(command.clip_id);
      const clip = edits.trim(next, command);
      touched.push(clip.id);
      return done(`Trimmed "${clip.name}"`);
    }

    case "slip_clip": {
      guardClip(command.clip_id);
      const clip = edits.slip(next, command.clip_id, Number(command.delta_source_in_us ?? 0));
      touched.push(clip.id);
      return done(`Slipped "${clip.name}"`);
    }

    case "slide_clip": {
      guardClip(command.clip_id);
      const clip = edits.slide(next, command.clip_id, Number(command.delta_us ?? 0));
      touched.push(clip.id);
      return done(`Slid "${clip.name}"`);
    }

    case "roll_edit": {
      guardClip(command.left_clip_id);
      guardClip(command.right_clip_id);
      const pair = edits.roll(
        next,
        command.left_clip_id,
        command.right_clip_id,
        Number(command.delta_us ?? 0),
      );
      touched.push(...pair.map((c) => c.id));
      return done("Moved the cut");
    }

    case "duplicate_clip": {
      const copy = edits.duplicate(next, command);
      next.selected_clip_ids = [copy.id];
      touched.push(copy.id);
      return done(`Duplicated "${copy.name}"`);
    }

    case "split_clip": {
      const at = Math.round(Number(command.at_timeline_us ?? command.split_time_us ?? next.playhead_us));
      guard(edits.locate(next, command.clip_id).track.id, String(command.clip_id), at, at);
      const { left, right } = edits.split(next, command.clip_id, at);
      next.selected_clip_ids = [right.id];
      touched.push(left.id, right.id);
      return done(`Split "${left.name}"`);
    }

    case "freeze_frame": {
      guardClip(command.clip_id);
      const still = edits.freeze(
        next,
        command.clip_id,
        Math.round(Number(command.at_timeline_us ?? next.playhead_us)),
        Number(command.duration_us ?? 2_000_000),
      );
      next.selected_clip_ids = [still.id];
      touched.push(still.id);
      return done(`Froze a frame of "${still.name}"`);
    }

    case "rate_stretch_clip": {
      guardClip(command.clip_id);
      const clip = edits.rateStretch(next, command.clip_id, Number(command.new_duration_us));
      touched.push(clip.id);
      return done(`Set speed ${clip.speed.toFixed(2)}x on "${clip.name}"`);
    }

    case "link_clips":
      edits.link(next, command.clip_a_id, command.clip_b_id);
      touched.push(String(command.clip_a_id), String(command.clip_b_id));
      return done("Linked clips");

    case "unlink_clip": {
      const { clip } = edits.locate(next, command.clip_id);
      clip.linked_clip_id = null;
      // The partner's side is cleared with the other one-sided links.
      touched.push(clip.id);
      return done(`Unlinked "${clip.name}"`);
    }

    case "remove_clip":
    case "delete_clip": {
      guardClip(command.clip_id);
      const gone = edits.removeClip(next, command.clip_id, !!command.ripple);
      next.selected_clip_ids = next.selected_clip_ids.filter((id) => id !== gone.id);
      touched.push(gone.id);
      return done(`${command.ripple ? "Ripple deleted" : "Deleted"} "${gone.name}"`);
    }

    case "lift_range":
    case "extract_range":
      edits.cutRange(next, command);
      return done(type === "extract_range" ? "Extracted range" : "Lifted range");

    case "update_transform": {
      const loc = findClipLoc(String(command.clip_id ?? ""));
      if (!loc)
        return {
          ok: false,
          error: { code: "NOT_FOUND", message: "Clip not found" },
          summary: "Transform failed",
          touchedClipIds: [],
        };
      loc.clip.transform = { ...loc.clip.transform, ...(command.transform as Partial<Clip["transform"]>) };
      next.revision += 1;
      return {
        ok: true,
        project: next,
        summary: `Updated transform on "${loc.clip.name}"`,
        touchedClipIds: [loc.clip.id],
      };
    }

    case "update_clip_crop": {
      const loc = findClipLoc(String(command.clip_id ?? ""));
      if (!loc)
        return {
          ok: false,
          error: { code: "NOT_FOUND", message: "Clip not found" },
          summary: "Crop failed",
          touchedClipIds: [],
        };
      const base: CropProps = loc.clip.crop ?? { left: 0, right: 0, top: 0, bottom: 0, feather: 0 };
      loc.clip.crop = { ...base, ...(command.crop as Partial<CropProps>) };
      next.revision += 1;
      return {
        ok: true,
        project: next,
        summary: `Cropped "${loc.clip.name}"`,
        touchedClipIds: [loc.clip.id],
      };
    }

    case "set_clip_transition": {
      const { clip } = edits.locate(next, command.clip_id);
      edits.setTransition(
        clip,
        command.edge === "out",
        (command.transition ?? null) as ClipTransition | null,
      );
      touched.push(clip.id);
      return done(`Updated transition on "${clip.name}"`);
    }

    case "set_clip_blend_mode": {
      const loc = findClipLoc(String(command.clip_id ?? ""));
      if (!loc)
        return {
          ok: false,
          error: { code: "NOT_FOUND", message: "Clip not found" },
          summary: "Blend mode failed",
          touchedClipIds: [],
        };
      loc.clip.blend_mode = (command.blend_mode as BlendMode) ?? "normal";
      next.revision += 1;
      return {
        ok: true,
        project: next,
        summary: `Set blend mode on "${loc.clip.name}"`,
        touchedClipIds: [loc.clip.id],
      };
    }

    case "update_color": {
      const loc = findClipLoc(String(command.clip_id ?? ""));
      if (!loc)
        return {
          ok: false,
          error: { code: "NOT_FOUND", message: "Clip not found" },
          summary: "Color failed",
          touchedClipIds: [],
        };
      loc.clip.color = { ...loc.clip.color, ...(command.color as Partial<Clip["color"]>) };
      next.revision += 1;
      return { ok: true, project: next, summary: `Graded "${loc.clip.name}"`, touchedClipIds: [loc.clip.id] };
    }

    case "update_audio": {
      const loc = findClipLoc(String(command.clip_id ?? ""));
      if (!loc)
        return {
          ok: false,
          error: { code: "NOT_FOUND", message: "Clip not found" },
          summary: "Audio failed",
          touchedClipIds: [],
        };
      loc.clip.audio = { ...loc.clip.audio, ...(command.audio as Partial<Clip["audio"]>) };
      next.revision += 1;
      return {
        ok: true,
        project: next,
        summary: `Adjusted audio on "${loc.clip.name}"`,
        touchedClipIds: [loc.clip.id],
      };
    }

    case "set_clip_speed": {
      guardClip(command.clip_id);
      const clip = edits.setSpeed(next, command.clip_id, Number(command.speed ?? 1));
      touched.push(clip.id);
      return done(`Set speed ${clip.speed.toFixed(2)}x on "${clip.name}"`);
    }

    case "set_clip_reverse": {
      guardClip(command.clip_id);
      const clip = edits.setReverse(next, command.clip_id, !!command.reverse);
      touched.push(clip.id);
      return done(`${clip.reverse ? "Reversed" : "Played forwards"} "${clip.name}"`);
    }

    case "set_speed_ramp": {
      guardClip(command.clip_id);
      const clip = edits.setRamp(next, command.clip_id, (command.points ?? []) as edits.RampPoint[]);
      touched.push(clip.id);
      return done(`Changed the speed of "${clip.name}"`);
    }

    case "set_keyframes": {
      guardClip(command.clip_id);
      const clip = edits.setKeys(
        next,
        command.clip_id,
        String(command.property),
        (command.keyframes ?? []) as Keyframe[],
      );
      touched.push(clip.id);
      return done(`Animated "${clip.name}"`);
    }

    case "set_clip_mask": {
      guardClip(command.clip_id);
      const mask = command.mask as Partial<Mask> | null | undefined;
      const current = edits.locate(next, command.clip_id).clip.mask;
      const clip = edits.setMask(next, command.clip_id, mask ? { ...current, ...mask } : null);
      touched.push(clip.id);
      return done(`${mask ? "Masked" : "Removed the mask from"} "${clip.name}"`);
    }

    case "create_multicam": {
      guard(command.track_id);
      const clip = edits.createMulticam(next, command);
      next.selected_clip_ids = [clip.id];
      touched.push(clip.id);
      return done(`Created "${clip.name}"`);
    }

    case "switch_angle": {
      guardClip(command.clip_id);
      const clip = edits.switchAngle(
        next,
        command.clip_id,
        command.asset_id,
        command.at_timeline_us as number | null | undefined,
      );
      next.selected_clip_ids = [clip.id];
      touched.push(clip.id);
      return done("Switched camera");
    }

    case "install_plugin":
      return done(`Added "${edits.installPlugin(next, command.plugin).name}"`);

    case "remove_plugin":
      edits.removePlugin(next, command.plugin_id);
      return done("Removed plugin");

    case "set_clip_enabled": {
      const loc = findClipLoc(String(command.clip_id ?? ""));
      if (!loc)
        return {
          ok: false,
          error: { code: "NOT_FOUND", message: "Clip not found" },
          summary: "Toggle failed",
          touchedClipIds: [],
        };
      loc.clip.enabled = Boolean(command.enabled);
      next.revision += 1;
      return {
        ok: true,
        project: next,
        summary: `${loc.clip.enabled ? "Enabled" : "Disabled"} "${loc.clip.name}"`,
        touchedClipIds: [loc.clip.id],
      };
    }

    case "set_clip_text":
    case "update_clip_text": {
      const loc = findClipLoc(String(command.clip_id ?? ""));
      if (!loc)
        return {
          ok: false,
          error: { code: "NOT_FOUND", message: "Clip not found" },
          summary: "Text failed",
          touchedClipIds: [],
        };
      if ("text" in command && command.text !== undefined && command.text !== null) {
        loc.clip.text = String(command.text);
        loc.clip.name = loc.clip.text.slice(0, 26) || "Title";
      }
      if ("style" in command && command.style) {
        loc.clip.text_style = command.style as TextStyle;
      }
      next.revision += 1;
      return {
        ok: true,
        project: next,
        summary: `Edited text on "${loc.clip.name}"`,
        touchedClipIds: [loc.clip.id],
      };
    }

    case "add_effect": {
      const loc = findClipLoc(String(command.clip_id ?? ""));
      if (!loc)
        return {
          ok: false,
          error: { code: "NOT_FOUND", message: "Clip not found" },
          summary: "Effect failed",
          touchedClipIds: [],
        };
      const kind = String(command.kind ?? "Effect");
      loc.clip.effects.push({
        id: newId("fx"),
        kind,
        enabled: true,
        params: (command.params as Record<string, unknown>) ?? {},
      });
      next.revision += 1;
      return {
        ok: true,
        project: next,
        summary: `Added ${kind} to "${loc.clip.name}"`,
        touchedClipIds: [loc.clip.id],
      };
    }

    case "update_effect": {
      const loc = findClipLoc(String(command.clip_id ?? ""));
      if (!loc)
        return {
          ok: false,
          error: { code: "NOT_FOUND", message: "Clip not found" },
          summary: "Effect update failed",
          touchedClipIds: [],
        };
      const fx = loc.clip.effects.find((e) => e.id === command.effect_id);
      if (!fx) return fail("Effect not found", "NOT_FOUND");
      if (typeof command.enabled === "boolean") fx.enabled = command.enabled;
      if (command.params) fx.params = { ...fx.params, ...(command.params as Record<string, unknown>) };
      next.revision += 1;
      return {
        ok: true,
        project: next,
        summary: `Updated effect on "${loc.clip.name}"`,
        touchedClipIds: [loc.clip.id],
      };
    }

    case "remove_effect": {
      const loc = findClipLoc(String(command.clip_id ?? ""));
      if (!loc)
        return {
          ok: false,
          error: { code: "NOT_FOUND", message: "Clip not found" },
          summary: "Effect remove failed",
          touchedClipIds: [],
        };
      if (!loc.clip.effects.some((e) => e.id === command.effect_id))
        return fail("Effect not found", "NOT_FOUND");
      loc.clip.effects = loc.clip.effects.filter((e) => e.id !== command.effect_id);
      next.revision += 1;
      return {
        ok: true,
        project: next,
        summary: `Removed effect from "${loc.clip.name}"`,
        touchedClipIds: [loc.clip.id],
      };
    }

    case "set_keyframe": {
      const loc = findClipLoc(String(command.clip_id ?? ""));
      if (!loc)
        return {
          ok: false,
          error: { code: "NOT_FOUND", message: "Clip not found" },
          summary: "Keyframe failed",
          touchedClipIds: [],
        };
      const prop = String(command.property ?? "transform.opacity");
      edits.checkAnimatable(prop);
      const time_us = Math.max(0, Math.round(Number(command.local_time_us ?? command.time_us ?? 0)));
      const value = Number(command.value ?? 1);
      const easing = (command.easing ?? "ease_in_out") as Easing;
      const list = loc.clip.keyframes[prop] ? [...loc.clip.keyframes[prop]] : [];
      const idx = list.findIndex((k) => Math.abs(k.time_us - time_us) < 20_000);
      if (idx >= 0) list[idx] = { time_us, value, easing };
      else list.push({ time_us, value, easing });
      list.sort((a, b) => a.time_us - b.time_us);
      loc.clip.keyframes[prop] = list;
      next.revision += 1;
      return {
        ok: true,
        project: next,
        summary: `Keyframed ${prop} on "${loc.clip.name}"`,
        touchedClipIds: [loc.clip.id],
      };
    }

    case "remove_keyframe": {
      const loc = findClipLoc(String(command.clip_id ?? ""));
      if (!loc)
        return {
          ok: false,
          error: { code: "NOT_FOUND", message: "Clip not found" },
          summary: "Keyframe remove failed",
          touchedClipIds: [],
        };
      const prop = String(command.property ?? "");
      edits.checkAnimatable(prop);
      const time_us = Math.round(Number(command.local_time_us ?? command.time_us ?? 0));
      if (loc.clip.keyframes[prop]) {
        loc.clip.keyframes[prop] = loc.clip.keyframes[prop].filter(
          (k) => Math.abs(k.time_us - time_us) > 20_000,
        );
        if (loc.clip.keyframes[prop].length === 0) delete loc.clip.keyframes[prop];
      }
      next.revision += 1;
      return { ok: true, project: next, summary: `Removed keyframe ${prop}`, touchedClipIds: [loc.clip.id] };
    }

    case "relink_media": {
      const asset = next.assets.find((a) => a.id === command.asset_id);
      if (!asset)
        return {
          ok: false,
          error: { code: "NOT_FOUND", message: "Asset not found" },
          summary: "Relink failed",
          touchedClipIds: [],
        };
      asset.path = String(command.new_path ?? asset.path);
      asset.offline = false;
      asset.missing = false;
      next.revision += 1;
      return { ok: true, project: next, summary: `Relinked "${asset.name}"`, touchedClipIds: [] };
    }

    default:
      return {
        ok: false,
        error: { code: "ENGINE_ERROR", message: `Unsupported command type: ${type}` },
        summary: `Unknown command ${type}`,
        touchedClipIds: [],
      };
  }
}

/**
 * Dispatches translated commands natively to the Rust Tauri `ProjectStore` + GPU Compositor +
 * AudioEngine when running in Tauri desktop mode, or to the local reducer in browser mode.
 */
export async function executeCommandBus(
  current: Project,
  command: Record<string, unknown>,
  locks: AgentLock[],
  actorKind: "human" | "agent" = "human",
): Promise<CommandResult> {
  if (!isTauriRuntime()) return applyLocalCommand(current, command, locks, actorKind);
  // Desktop failures are authoritative. Never let a rejected command appear to
  // succeed in the renderer while the saved project and export stay unchanged.

  const rustCmd = toRustCommand(current, command);
  try {
    if (!rustCmd) throw new Error("This edit is no longer available.");
    const project = await invoke<Project>("dispatch_command", { command: rustCmd });
    return {
      ok: true,
      project,
      summary: String(command.label ?? command.type).replaceAll("_", " "),
      touchedClipIds: command.clip_id ? [String(command.clip_id)] : [],
    };
  } catch (error) {
    return {
      ok: false,
      summary: String(error),
      error: { code: "ENGINE_ERROR", message: String(error) },
      touchedClipIds: [],
    };
  }
}

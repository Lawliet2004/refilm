import { invoke } from "@tauri-apps/api/core";
import { AgentLock, Clip, Project, Track } from "../types";
import { createDefaultClip } from "./demoProject";

export function isTauriRuntime(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

export interface CommandResult {
  ok: boolean;
  project?: Project;
  error?: {
    code:
      | "LOCKED_TARGET"
      | "NOT_FOUND"
      | "INVALID_RANGE"
      | "PERMISSION_DENIED"
      | "ENGINE_ERROR";
    message: string;
    details?: Record<string, unknown>;
  };
  summary: string;
  touchedClipIds: string[];
}

function cloneProject(p: Project): Project {
  return JSON.parse(JSON.stringify(p)) as Project;
}

function checkAgentLock(
  locks: AgentLock[],
  actorKind: "human" | "agent",
  trackId?: string,
  clipId?: string,
  startUs?: number,
  endUs?: number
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

/**
 * Pure local OTIO-like command reducer — used in browser mode AND for
 * local validation/previewing of proposals.
 * In Tauri mode, standard commands are also forwarded to Rust `dispatch_command`.
 */
export function applyLocalCommand(
  current: Project,
  command: Record<string, unknown>,
  locks: AgentLock[],
  actorKind: "human" | "agent" = "human"
): CommandResult {
  const next = cloneProject(current);
  const type = String(command.type ?? "");
  const touched: string[] = [];

  const findClipLoc = (clipId: string): { track: Track; clip: Clip; index: number } | null => {
    for (const track of next.tracks) {
      const index = track.clips.findIndex((c) => c.id === clipId);
      if (index !== -1) return { track, clip: track.clips[index], index };
    }
    return null;
  };

  if (type === "batch" && Array.isArray(command.commands)) {
    let working = current;
    const allTouched = new Set<string>();
    for (const sub of command.commands as Record<string, unknown>[]) {
      const res = applyLocalCommand(working, sub, locks, actorKind);
      if (!res.ok || !res.project) return res;
      working = res.project;
      res.touchedClipIds.forEach((id) => allTouched.add(id));
    }
    return {
      ok: true,
      project: working,
      summary: String(command.label ?? `Batch (${command.commands.length} edits)`),
      touchedClipIds: Array.from(allTouched),
    };
  }

  switch (type) {
    case "rename_project": {
      const name = String(command.name ?? "").trim();
      if (!name) return { ok: false, error: { code: "INVALID_RANGE", message: "Project name cannot be empty" }, summary: "Rename failed", touchedClipIds: [] };
      next.name = name;
      next.revision += 1;
      return { ok: true, project: next, summary: `Renamed project to "${name}"`, touchedClipIds: [] };
    }

    case "select_clips": {
      next.selected_clip_ids = Array.isArray(command.clip_ids)
        ? (command.clip_ids as string[])
        : [];
      return { ok: true, project: next, summary: "Updated selection", touchedClipIds: next.selected_clip_ids };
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
      return { ok: true, project: next, summary: next.use_proxies ? "Enabled proxies" : "Disabled proxies", touchedClipIds: [] };
    }

    case "add_marker": {
      const time_us = Math.max(0, Math.round(Number(command.time_us ?? next.playhead_us)));
      const label = String(command.label ?? "Marker");
      const color = String(command.color ?? (actorKind === "agent" ? "#E5A04B" : "#6C7CFF"));
      next.markers.push({ id: `m-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`, time_us, label, color });
      next.revision += 1;
      return { ok: true, project: next, summary: `Added marker "${label}"`, touchedClipIds: [] };
    }

    case "add_track": {
      const kind = (command.kind as Track["kind"]) ?? "video";
      const count = next.tracks.filter((t) => t.kind === kind).length + 1;
      const prefix = kind === "video" ? "V" : kind === "audio" ? "A" : "S";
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
        height_preset: kind === "subtitle" ? "compact" : "normal",
        clips: [],
      };
      if (kind === "video") next.tracks.unshift(track);
      else next.tracks.push(track);
      next.revision += 1;
      return { ok: true, project: next, summary: `Added track ${track.name}`, touchedClipIds: [] };
    }

    case "update_track": {
      const track = next.tracks.find((t) => t.id === command.track_id);
      if (!track) return { ok: false, error: { code: "NOT_FOUND", message: "Track not found" }, summary: "Track not found", touchedClipIds: [] };
      if (typeof command.muted === "boolean") track.muted = command.muted;
      if (typeof command.solo === "boolean") track.solo = command.solo;
      if (typeof command.locked === "boolean") track.locked = command.locked;
      if (typeof command.visible === "boolean") track.visible = command.visible;
      if (typeof command.targeted === "boolean") track.targeted = command.targeted;
      if (typeof command.sync_lock === "boolean") track.sync_lock = command.sync_lock;
      if (typeof command.gain === "number") track.gain = command.gain;
      if (typeof command.pan === "number") track.pan = command.pan;
      if (typeof command.collapsed === "boolean") track.collapsed = command.collapsed;
      if (typeof command.height_preset === "string") track.height_preset = command.height_preset as Track["height_preset"];
      if (typeof command.name === "string") track.name = command.name;
      next.revision += 1;
      return { ok: true, project: next, summary: `Updated track ${track.name}`, touchedClipIds: [] };
    }

    case "add_clip":
    case "insert_clip": {
      const trackId = String(command.track_id ?? "");
      const track = next.tracks.find((t) => t.id === trackId) ?? next.tracks[0];
      if (!track) return { ok: false, error: { code: "NOT_FOUND", message: "No track available" }, summary: "Add clip failed", touchedClipIds: [] };
      const startUs = Math.max(0, Math.round(Number(command.timeline_start_us ?? 0)));
      const durUs = Math.max(100_000, Math.round(Number(command.duration_us ?? 4_000_000)));
      const locked = checkAgentLock(locks, actorKind, track.id, undefined, startUs, startUs + durUs);
      if (locked) {
        return {
          ok: false,
          error: { code: "LOCKED_TARGET", message: `Locked by ${locked.owner_name}: "${locked.reason}"` },
          summary: "Blocked by lock",
          touchedClipIds: [],
        };
      }
      const asset = next.assets.find((a) => a.id === command.asset_id);
      const id = String(command.clip_id ?? `c-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 5)}`);
      const category =
        (command.category as Clip["category"]) ??
        (track.kind === "subtitle" ? "title" : track.kind === "audio" ? "audio" : "video");
      const newClip = createDefaultClip({
        id,
        asset_id: String(command.asset_id ?? asset?.id ?? "generated"),
        name: String(command.name ?? asset?.name ?? (category === "title" ? "Caption" : "Clip")),
        timeline_start_us: startUs,
        source_in_us: Math.max(0, Math.round(Number(command.source_in_us ?? 0))),
        duration_us: durUs,
        category,
        text: typeof command.text === "string" ? command.text : null,
      });
      if (command.ripple) {
        for (const c of track.clips) {
          if (c.timeline_start_us >= startUs) c.timeline_start_us += durUs;
        }
      }
      track.clips.push(newClip);
      track.clips.sort((a, b) => a.timeline_start_us - b.timeline_start_us);
      next.selected_clip_ids = [id];
      next.revision += 1;
      touched.push(id);
      return { ok: true, project: next, summary: `Added "${newClip.name}" on ${track.name}`, touchedClipIds: touched };
    }

    case "move_clip": {
      const clipId = String(command.clip_id ?? "");
      const loc = findClipLoc(clipId);
      if (!loc) return { ok: false, error: { code: "NOT_FOUND", message: "Clip not found" }, summary: "Move failed", touchedClipIds: [] };
      const newStart = Math.max(0, Math.round(Number(command.new_start_us ?? loc.clip.timeline_start_us)));
      const targetTrackId = String(command.target_track_id ?? loc.track.id);
      const locked = checkAgentLock(locks, actorKind, targetTrackId, clipId, newStart, newStart + loc.clip.duration_us);
      if (locked) {
        return { ok: false, error: { code: "LOCKED_TARGET", message: `Locked by ${locked.owner_name}: "${locked.reason}"` }, summary: "Blocked by lock", touchedClipIds: [] };
      }
      const delta = newStart - loc.clip.timeline_start_us;
      loc.clip.timeline_start_us = newStart;
      if (targetTrackId !== loc.track.id) {
        const dst = next.tracks.find((t) => t.id === targetTrackId);
        if (dst) {
          loc.track.clips.splice(loc.index, 1);
          dst.clips.push(loc.clip);
        }
      }
      if (!command.unlink && loc.clip.linked_clip_id) {
        const linked = findClipLoc(loc.clip.linked_clip_id);
        if (linked) {
          linked.clip.timeline_start_us = Math.max(0, linked.clip.timeline_start_us + delta);
          touched.push(linked.clip.id);
        }
      }
      next.revision += 1;
      touched.push(clipId);
      return { ok: true, project: next, summary: `Moved "${loc.clip.name}"`, touchedClipIds: touched };
    }

    case "trim_clip": {
      const clipId = String(command.clip_id ?? "");
      const loc = findClipLoc(clipId);
      if (!loc) return { ok: false, error: { code: "NOT_FOUND", message: "Clip not found" }, summary: "Trim failed", touchedClipIds: [] };
      const locked = checkAgentLock(locks, actorKind, loc.track.id, clipId, loc.clip.timeline_start_us, loc.clip.timeline_start_us + loc.clip.duration_us);
      if (locked) {
        return { ok: false, error: { code: "LOCKED_TARGET", message: `Locked by ${locked.owner_name}: "${locked.reason}"` }, summary: "Blocked by lock", touchedClipIds: [] };
      }
      const prevEnd = loc.clip.timeline_start_us + loc.clip.duration_us;
      const newStart = command.new_start_us !== undefined ? Math.max(0, Math.round(Number(command.new_start_us))) : loc.clip.timeline_start_us;
      const newDur = command.new_duration_us !== undefined ? Math.max(100_000, Math.round(Number(command.new_duration_us))) : loc.clip.duration_us;
      const startDelta = newStart - loc.clip.timeline_start_us;
      loc.clip.timeline_start_us = newStart;
      loc.clip.source_in_us = Math.max(0, loc.clip.source_in_us + startDelta);
      loc.clip.duration_us = newDur;
      const endDelta = newStart + newDur - prevEnd;
      if (command.ripple && endDelta !== 0) {
        for (const c of loc.track.clips) {
          if (c.id !== clipId && c.timeline_start_us >= prevEnd - 5000) {
            c.timeline_start_us = Math.max(0, c.timeline_start_us + endDelta);
          }
        }
      }
      next.revision += 1;
      touched.push(clipId);
      return { ok: true, project: next, summary: `Trimmed "${loc.clip.name}"`, touchedClipIds: touched };
    }

    case "split_clip": {
      const clipId = String(command.clip_id ?? "");
      const loc = findClipLoc(clipId);
      if (!loc) return { ok: false, error: { code: "NOT_FOUND", message: "Clip not found" }, summary: "Split failed", touchedClipIds: [] };
      const splitUs = Math.round(Number(command.split_time_us ?? next.playhead_us));
      const c = loc.clip;
      if (splitUs <= c.timeline_start_us + 50_000 || splitUs >= c.timeline_start_us + c.duration_us - 50_000) {
        return { ok: false, error: { code: "INVALID_RANGE", message: "Split time must be inside clip bounds" }, summary: "Split out of range", touchedClipIds: [] };
      }
      const locked = checkAgentLock(locks, actorKind, loc.track.id, clipId, splitUs, splitUs);
      if (locked) {
        return { ok: false, error: { code: "LOCKED_TARGET", message: `Locked by ${locked.owner_name}: "${locked.reason}"` }, summary: "Blocked by lock", touchedClipIds: [] };
      }
      const leftDur = splitUs - c.timeline_start_us;
      const rightDur = c.duration_us - leftDur;
      const rightId = `${c.id}-r-${Date.now().toString(36).slice(-3)}`;
      const rightClip: Clip = {
        ...JSON.parse(JSON.stringify(c)),
        id: rightId,
        timeline_start_us: splitUs,
        source_in_us: c.source_in_us + leftDur,
        duration_us: rightDur,
        linked_clip_id: null,
      };
      c.duration_us = leftDur;
      loc.track.clips.splice(loc.index + 1, 0, rightClip);
      next.selected_clip_ids = [rightId];
      next.revision += 1;
      touched.push(c.id, rightId);
      return { ok: true, project: next, summary: `Split "${c.name}"`, touchedClipIds: touched };
    }

    case "remove_clip":
    case "delete_clip": {
      const clipId = String(command.clip_id ?? "");
      const loc = findClipLoc(clipId);
      if (!loc) return { ok: false, error: { code: "NOT_FOUND", message: "Clip not found" }, summary: "Delete failed", touchedClipIds: [] };
      const locked = checkAgentLock(locks, actorKind, loc.track.id, clipId, loc.clip.timeline_start_us, loc.clip.timeline_start_us + loc.clip.duration_us);
      if (locked) {
        return { ok: false, error: { code: "LOCKED_TARGET", message: `Locked by ${locked.owner_name}: "${locked.reason}"` }, summary: "Blocked by lock", touchedClipIds: [] };
      }
      const removed = loc.clip;
      loc.track.clips.splice(loc.index, 1);
      if (command.ripple) {
        for (const c of loc.track.clips) {
          if (c.timeline_start_us > removed.timeline_start_us) {
            c.timeline_start_us = Math.max(0, c.timeline_start_us - removed.duration_us);
          }
        }
      }
      next.selected_clip_ids = next.selected_clip_ids.filter((id) => id !== clipId);
      next.revision += 1;
      return { ok: true, project: next, summary: `${command.ripple ? "Ripple deleted" : "Deleted"} "${removed.name}"`, touchedClipIds: [clipId] };
    }

    case "update_transform": {
      const loc = findClipLoc(String(command.clip_id ?? ""));
      if (!loc) return { ok: false, error: { code: "NOT_FOUND", message: "Clip not found" }, summary: "Transform failed", touchedClipIds: [] };
      loc.clip.transform = { ...loc.clip.transform, ...(command.transform as Partial<Clip["transform"]>) };
      next.revision += 1;
      return { ok: true, project: next, summary: `Updated transform on "${loc.clip.name}"`, touchedClipIds: [loc.clip.id] };
    }

    case "update_color": {
      const loc = findClipLoc(String(command.clip_id ?? ""));
      if (!loc) return { ok: false, error: { code: "NOT_FOUND", message: "Clip not found" }, summary: "Color failed", touchedClipIds: [] };
      loc.clip.color = { ...loc.clip.color, ...(command.color as Partial<Clip["color"]>) };
      next.revision += 1;
      return { ok: true, project: next, summary: `Graded "${loc.clip.name}"`, touchedClipIds: [loc.clip.id] };
    }

    case "update_audio": {
      const loc = findClipLoc(String(command.clip_id ?? ""));
      if (!loc) return { ok: false, error: { code: "NOT_FOUND", message: "Clip not found" }, summary: "Audio failed", touchedClipIds: [] };
      loc.clip.audio = { ...loc.clip.audio, ...(command.audio as Partial<Clip["audio"]>) };
      next.revision += 1;
      return { ok: true, project: next, summary: `Adjusted audio on "${loc.clip.name}"`, touchedClipIds: [loc.clip.id] };
    }

    case "set_clip_speed": {
      const loc = findClipLoc(String(command.clip_id ?? ""));
      if (!loc) return { ok: false, error: { code: "NOT_FOUND", message: "Clip not found" }, summary: "Speed failed", touchedClipIds: [] };
      loc.clip.speed = Math.max(0.1, Math.min(8, Number(command.speed ?? 1)));
      next.revision += 1;
      return { ok: true, project: next, summary: `Set speed ${loc.clip.speed.toFixed(2)}x on "${loc.clip.name}"`, touchedClipIds: [loc.clip.id] };
    }

    case "set_clip_enabled": {
      const loc = findClipLoc(String(command.clip_id ?? ""));
      if (!loc) return { ok: false, error: { code: "NOT_FOUND", message: "Clip not found" }, summary: "Toggle failed", touchedClipIds: [] };
      loc.clip.enabled = Boolean(command.enabled);
      next.revision += 1;
      return { ok: true, project: next, summary: `${loc.clip.enabled ? "Enabled" : "Disabled"} "${loc.clip.name}"`, touchedClipIds: [loc.clip.id] };
    }

    case "set_clip_text": {
      const loc = findClipLoc(String(command.clip_id ?? ""));
      if (!loc) return { ok: false, error: { code: "NOT_FOUND", message: "Clip not found" }, summary: "Text failed", touchedClipIds: [] };
      loc.clip.text = String(command.text ?? "");
      loc.clip.name = loc.clip.text.slice(0, 26) || "Title";
      next.revision += 1;
      return { ok: true, project: next, summary: `Edited text on "${loc.clip.name}"`, touchedClipIds: [loc.clip.id] };
    }

    case "add_effect": {
      const loc = findClipLoc(String(command.clip_id ?? ""));
      if (!loc) return { ok: false, error: { code: "NOT_FOUND", message: "Clip not found" }, summary: "Effect failed", touchedClipIds: [] };
      const kind = String(command.kind ?? "Effect");
      loc.clip.effects.push({
        id: `fx-${Date.now().toString(36)}`,
        kind,
        enabled: true,
        params: (command.params as Record<string, unknown>) ?? {},
      });
      next.revision += 1;
      return { ok: true, project: next, summary: `Added ${kind} to "${loc.clip.name}"`, touchedClipIds: [loc.clip.id] };
    }

    case "set_keyframe": {
      const loc = findClipLoc(String(command.clip_id ?? ""));
      if (!loc) return { ok: false, error: { code: "NOT_FOUND", message: "Clip not found" }, summary: "Keyframe failed", touchedClipIds: [] };
      const prop = String(command.property ?? "opacity");
      const time_us = Math.max(0, Math.round(Number(command.time_us ?? 0)));
      const value = Number(command.value ?? 1);
      const list = loc.clip.keyframes[prop] ? [...loc.clip.keyframes[prop]] : [];
      const idx = list.findIndex((k) => Math.abs(k.time_us - time_us) < 20_000);
      if (idx >= 0) list[idx] = { time_us, value, easing: "linear" };
      else list.push({ time_us, value, easing: "linear" });
      list.sort((a, b) => a.time_us - b.time_us);
      loc.clip.keyframes[prop] = list;
      next.revision += 1;
      return { ok: true, project: next, summary: `Keyframed ${prop} on "${loc.clip.name}"`, touchedClipIds: [loc.clip.id] };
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
 * Dispatches to Rust Tauri backend when running inside Tauri,
 * otherwise executes through the local OTIO-like command reducer.
 */
export async function executeCommandBus(
  current: Project,
  command: Record<string, unknown>,
  locks: AgentLock[],
  actorKind: "human" | "agent" = "human"
): Promise<CommandResult> {
  // Always enforce locks first so agents respect locks even in Tauri mode
  const localCheck = applyLocalCommand(current, command, locks, actorKind);
  if (!localCheck.ok && localCheck.error?.code === "LOCKED_TARGET") {
    return localCheck;
  }

  if (isTauriRuntime()) {
    try {
      const updated = await invoke<Project>("dispatch_command", { command });
      return {
        ok: true,
        project: updated,
        summary: localCheck.summary || String(command.type ?? "Edit"),
        touchedClipIds: localCheck.touchedClipIds,
      };
    } catch (err) {
      // Fall back to local state for UI-only commands not yet in Rust enum (e.g. rename_project, set_clip_text)
      if (localCheck.ok && localCheck.project) {
        return localCheck;
      }
      return {
        ok: false,
        error: { code: "ENGINE_ERROR", message: String(err) },
        summary: String(err),
        touchedClipIds: [],
      };
    }
  }

  return localCheck;
}

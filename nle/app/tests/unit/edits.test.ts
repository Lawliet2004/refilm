import { describe, expect, it } from "vitest";
import { applyLocalCommand, toRustCommand } from "../../src/engine/commandBus";
import { emptyProject, SECOND as S } from "../../src/engine/demoProject";
import { duckEdit, normalizeEdit } from "../../src/engine/audioEdits";
import { layers, moment, overhang, property, textMotion } from "../../src/engine/frame";
import { localFor, sourceAt, sourceRange } from "../../src/engine/timing";
import type { Clip, ClipTransition, Project, Track } from "../../src/types";

// Mirrors crates/refilm-core/tests/editing.rs, so both engines cut alike.
class Desk {
  p: Project;
  constructor() {
    this.p = emptyProject();
    const asset = { path: "", width: 1920, height: 1080, fps: 30, has_audio: true, sample_rate: 48000 };
    this.p.assets = [
      { ...asset, id: "vid", name: "vid.mp4", kind: "video", duration_us: 10 * S },
      { ...asset, id: "vid2", name: "vid2.mp4", kind: "video", duration_us: 20 * S },
      { ...asset, id: "mus", name: "mus.mp3", kind: "audio", duration_us: 60 * S },
    ];
    const base = structuredClone(this.p.tracks[0]);
    const track = (id: string, kind: Track["kind"]): Track => ({
      ...structuredClone(base),
      id,
      name: id,
      kind,
      sync_lock: true,
      locked: false,
      clips: [],
    });
    this.p.tracks = [track("V1", "video"), track("V2", "video"), track("A1", "audio"), track("A2", "audio")];
  }
  try(command: Record<string, unknown>) {
    return applyLocalCommand(this.p, command, []);
  }
  run(command: Record<string, unknown>) {
    const r = this.try(command);
    expect(r.ok, r.error?.message).toBe(true);
    this.p = r.project!;
    return this.p.selected_clip_ids[0];
  }
  add(track_id: string, asset_id: string, start: number, source: number, len: number) {
    return this.run({
      type: "add_clip",
      track_id,
      asset_id,
      timeline_start_us: start * S,
      source_in_us: source * S,
      duration_us: len * S,
    });
  }
  clip(id: string): Clip {
    return this.p.tracks.flatMap((t) => t.clips).find((c) => c.id === id)!;
  }
  starts(track: number) {
    return this.p.tracks[track].clips.map((c) => c.timeline_start_us / S);
  }
}

describe("editing rules", () => {
  it("moves linked clips together and splits them into two pairs", () => {
    const d = new Desk();
    const v = d.add("V1", "vid", 0, 0, 4),
      a = d.add("A1", "vid", 0, 0, 4);
    d.run({ type: "link_clips", clip_a_id: v, clip_b_id: a });
    d.run({ type: "move_clip", clip_id: v, new_timeline_start_us: S });
    expect(d.clip(a).timeline_start_us).toBe(S);
    d.run({
      type: "batch",
      commands: [v, a].map((clip_id) => ({ type: "split_clip", clip_id, at_timeline_us: 3 * S })),
    });
    const vr = d.p.tracks[0].clips[1],
      ar = d.p.tracks[2].clips[1];
    expect([vr.linked_clip_id, ar.linked_clip_id]).toEqual([ar.id, vr.id]);
    expect(d.clip(v).linked_clip_id).toBe(a);
    d.run({ type: "remove_clip", clip_id: v });
    expect(d.clip(a).linked_clip_id).toBeNull();
    d.run({ type: "unlink_clip", clip_id: vr.id });
    expect(d.clip(ar.id).linked_clip_id).toBeNull();
  });
  it("keeps animation unchanged across a cut and a trim", () => {
    const d = new Desk();
    const c = d.add("V1", "vid", 0, 0, 8);
    for (const [t, value] of [
      [0, 1],
      [8 * S, 2],
    ])
      d.run({
        type: "set_keyframe",
        clip_id: c,
        property: "transform.scale_x",
        local_time_us: t,
        value,
        easing: "ease_out",
      });
    expect(d.clip(c).keyframes["transform.scale_x"][0].easing).toBe("ease_out");
    const before = property(d.clip(c), "transform.scale_x", 5 * S, 1);
    const right = d.run({ type: "split_clip", clip_id: c, at_timeline_us: 3 * S });
    expect(property(d.clip(right), "transform.scale_x", 2 * S, 1)).toBeCloseTo(before);
    d.run({ type: "trim_clip", clip_id: right, delta_in_us: S });
    expect(property(d.clip(right), "transform.scale_x", S, 1)).toBeCloseTo(before);
  });
  it("stops trims at the end of the media", () => {
    const d = new Desk();
    const c = d.add("V1", "vid", 0, 6, 2);
    d.run({ type: "trim_clip", clip_id: c, new_duration_us: 30 * S });
    expect(d.clip(c).duration_us).toBe(4 * S);
  });
  it("closes the gap when the start is ripple trimmed", () => {
    const d = new Desk();
    const a = d.add("V1", "vid", 0, 0, 4);
    d.add("V1", "vid", 4, 0, 4);
    d.run({ type: "trim_clip", clip_id: a, delta_in_us: S, ripple: true });
    expect(d.clip(a).source_in_us).toBe(S);
    expect(d.starts(0)).toEqual([0, 3]);
  });
  it("carries sync-locked tracks with a ripple on the main track", () => {
    const d = new Desk();
    const a = d.add("V1", "vid", 0, 0, 4);
    d.add("V1", "vid", 4, 0, 4);
    d.add("V2", "title", 5, 0, 1);
    d.add("A1", "mus", 0, 0, 5);
    d.add("A1", "mus", 6, 0, 1);
    d.add("A2", "mus", 5, 0, 1);
    d.run({ type: "update_track", track_id: "A2", sync_lock: false });
    d.run({ type: "remove_clip", clip_id: a, ripple: true });
    expect([0, 1, 2, 3].map((i) => d.starts(i))).toEqual([[0], [1], [0, 5], [5]]);
  });
  it("moves nothing on other tracks when a clip is appended", () => {
    const d = new Desk();
    d.add("V1", "vid", 0, 0, 2);
    d.add("A1", "mus", 3, 0, 1);
    d.run({
      type: "insert_clip",
      track_id: "V1",
      asset_id: "vid",
      timeline_start_us: 2 * S,
      duration_us: S,
      ripple: true,
    });
    expect(d.starts(2)).toEqual([3]);
  });
  it("counts source time at the speed of the clip when rolling", () => {
    const d = new Desk();
    const a = d.add("V1", "vid", 0, 0, 2),
      b = d.add("V1", "vid", 2, 4, 6);
    d.run({ type: "set_clip_speed", clip_id: b, speed: 2 });
    d.run({ type: "roll_edit", left_clip_id: a, right_clip_id: b, delta_us: S });
    expect([d.clip(b).source_in_us, d.clip(b).duration_us]).toEqual([6 * S, 2 * S]);
  });
  it("pushes later clips instead of covering them when a clip slows down", () => {
    const d = new Desk();
    const a = d.add("V1", "vid", 0, 0, 2);
    d.add("V1", "vid", 3, 0, 2);
    d.run({ type: "set_clip_speed", clip_id: a, speed: 0.5 });
    expect(d.starts(0)).toEqual([0, 4]);
    d.run({ type: "rate_stretch_clip", clip_id: a, new_duration_us: 10 });
    expect([d.clip(a).speed, d.clip(a).duration_us]).toEqual([16, (2 * S) / 16]);
  });
  it("holds one moment and pushes the rest", () => {
    const d = new Desk();
    const a = d.add("V1", "vid", 0, 1, 4);
    const still = d.run({ type: "freeze_frame", clip_id: a, at_timeline_us: 2 * S, duration_us: 3 * S });
    expect(d.starts(0)).toEqual([0, 2, 5]);
    expect(d.clip(still)).toMatchObject({ freeze: true, source_in_us: 3 * S });
    expect(d.p.tracks[0].clips[2].source_in_us).toBe(3 * S);
  });
  it("treats a linked pair as one clip", () => {
    const d = new Desk();
    const v = d.add("V1", "vid", 0, 1, 4),
      a = d.add("A1", "vid", 0, 1, 4);
    d.add("V1", "vid", 4, 0, 1);
    d.add("A1", "mus", 4, 0, 1);
    d.run({ type: "link_clips", clip_a_id: v, clip_b_id: a });
    d.run({ type: "trim_clip", clip_id: v, delta_in_us: S, ripple: true });
    expect([d.starts(0), d.starts(2)]).toEqual([
      [0, 3],
      [0, 3],
    ]);
    expect([d.clip(a).source_in_us, d.clip(a).duration_us]).toEqual([2 * S, 3 * S]);
    d.run({ type: "slip_clip", clip_id: a, delta_source_in_us: S });
    expect(d.clip(v).source_in_us).toBe(3 * S);
    d.run({ type: "freeze_frame", clip_id: v, at_timeline_us: S, duration_us: S });
    expect([d.starts(0), d.starts(2)]).toEqual([
      [0, 1, 2, 4],
      [0, 2, 4],
    ]);
    d.run({ type: "set_clip_speed", clip_id: v, speed: 0.5 });
    expect(d.clip(a).speed).toBe(0.5);
  });
  it("keeps everything set on a clip that is cut and pasted", () => {
    const d = new Desk();
    const c = d.add("V1", "vid", 0, 1, 4);
    d.run({ type: "set_clip_speed", clip_id: c, speed: 2 });
    d.run({ type: "add_effect", clip_id: c, kind: "blur", params: { amount: 20 } });
    const clip = d.clip(c);
    d.run({ type: "remove_clip", clip_id: c });
    const pasted = d.run({ type: "paste_clip", track_id: "V1", timeline_start_us: S, clip });
    expect(pasted).not.toBe(c);
    expect(d.clip(pasted)).toMatchObject({ speed: 2, source_in_us: S, effects: [{ kind: "blur" }] });
    expect(d.try({ type: "paste_clip", track_id: "A1", clip: { ...clip, asset_id: "gone" } }).ok).toBe(false);
  });
  it("refuses impossible edits", () => {
    const d = new Desk();
    const c = d.add("V1", "vid", 0, 0, 1);
    for (const command of [
      { type: "move_clip", clip_id: c, target_track_id: "A1", new_timeline_start_us: 0 },
      { type: "insert_clip", track_id: "V1", asset_id: "mus", timeline_start_us: 0 },
      { type: "update_effect", clip_id: c, effect_id: "nope", enabled: true },
      { type: "remove_effect", clip_id: c, effect_id: "nope" },
      { type: "remove_marker", marker_id: "nope" },
      { type: "link_clips", clip_a_id: c, clip_b_id: "nope" },
    ])
      expect(d.try(command).ok, command.type).toBe(false);
  });
  it("keeps every partial update of one clip in a desktop batch", () => {
    const d = new Desk();
    const clip_id = d.add("V1", "vid", 0, 0, 1);
    const batch = toRustCommand(d.p, {
      type: "batch",
      commands: [
        { type: "update_transform", clip_id, transform: { x: 0.5 } },
        { type: "update_transform", clip_id, transform: { y: 0.25 } },
      ],
    });
    expect((batch!.commands as { transform: object }[])[1].transform).toMatchObject({ x: 0.5, y: 0.25 });
  });
});

describe("sound tools", () => {
  it("brings the loudest moment of the part that plays to just under full scale", () => {
    const d = new Desk();
    const c = d.add("V1", "vid", 0, 5, 5);
    // Loud only in the first half, which this clip does not play.
    const waves = { vid: [...Array(50).fill(1), ...Array(50).fill(0.5)] };
    d.run(normalizeEdit(d.p, [d.clip(c)], waves));
    expect(d.clip(c).audio.gain).toBeCloseTo(1.78);
    expect(() => normalizeEdit(d.p, [d.clip(c)], {})).toThrow(/waveform/);
  });
  it("lowers music only while something else is audible", () => {
    const d = new Desk();
    d.add("V1", "vid", 10, 0, 10);
    const m = d.add("A1", "mus", 0, 0, 40);
    const waves = { vid: Array(100).fill(0.6), mus: Array(100).fill(0.9) };
    d.run(duckEdit(d.p, d.clip(m), waves));
    d.run(duckEdit(d.p, d.clip(m), waves));
    const gain = (t: number) => property(d.clip(m), "audio.gain", t * S, 1);
    expect([5, 15, 30].map(gain)).toEqual([1, 0.3, 1]);
    expect(d.clip(m).keyframes["audio.gain"]).toHaveLength(4);
  });
});

describe("transitions", () => {
  const tr = (kind: ClipTransition["kind"]): ClipTransition => ({ kind, duration_us: S });
  it("shows the other shot beneath a transition at a cut, and nothing across a gap", () => {
    const d = new Desk();
    const a = d.add("V1", "vid", 0, 0, 2),
      b = d.add("V1", "vid", 2, 3, 2);
    d.run({ type: "set_clip_transition", clip_id: b, edge: "in", transition: tr("push_left") });
    const at = layers(d.p, 2.25 * S);
    expect(at.map((l) => l.clip.id)).toEqual([a, b]);
    expect(at[0]).toMatchObject({ time: 2.25, under: { x: -0.25 } });
    expect(moment(d.clip(b), 0.25 * S).x).toBeCloseTo(0.75);
    expect(overhang(d.p.tracks[0], d.clip(a))).toBeGreaterThanOrEqual(S);
    d.run({ type: "move_clip", clip_id: b, new_timeline_start_us: 3 * S });
    expect(layers(d.p, 3.25 * S)).toHaveLength(1);
  });
  it("animates titles in and out", () => {
    expect(textMotion("fade", 0, 3 * S).opacity).toBe(0);
    expect(textMotion("pop", 1.5 * S, 3 * S)).toMatchObject({ opacity: 1, scale: 1 });
    expect(textMotion("typewriter", 0.75 * S, 3 * S).reveal).toBeCloseTo(0.5);
    expect(textMotion(undefined, 0, S).opacity).toBe(1);
  });
});

describe("time and cameras", () => {
  const close = (a: number, b: number) => expect(Math.abs(a - b)).toBeLessThanOrEqual(40);
  it("plays the same media over a new duration on a speed ramp", () => {
    const d = new Desk();
    const c = d.add("V1", "vid", 0, 5, 4);
    const points = [
      { at: 0, speed: 1 },
      { at: 0.5, speed: 0.25 },
      { at: 1, speed: 1 },
    ];
    d.run({ type: "set_speed_ramp", clip_id: c, points });
    const clip = d.clip(c);
    close(clip.duration_us, (4 * S) / 0.625);
    const [from, to] = sourceRange(clip);
    close(from, 5 * S);
    close(to, 9 * S);
    close(localFor(clip, 2 * S), clip.duration_us / 2);
    const whole = sourceAt(clip, 3 * S),
      next = sourceAt(clip, 2 * S);
    const right = d.run({ type: "split_clip", clip_id: c, at_timeline_us: 2 * S });
    close(d.clip(right).source_in_us, next);
    close(sourceAt(d.clip(right), S), whole);
    d.run({ type: "set_speed_ramp", clip_id: c, points: [] });
    close(d.clip(c).duration_us, next - 5 * S);
    expect(d.try({ type: "set_keyframe", clip_id: c, property: "speed", value: 2 }).ok).toBe(false);
  });
  it("runs a reversed clip down from the end and keeps edits exact", () => {
    const d = new Desk();
    const c = d.add("V1", "vid", 0, 5, 4);
    d.run({ type: "set_clip_reverse", clip_id: c, reverse: true });
    expect(d.clip(c).source_in_us).toBe(9 * S);
    expect(sourceAt(d.clip(c), S)).toBe(8 * S);
    d.run({ type: "trim_clip", clip_id: c, new_duration_us: 60 * S });
    expect(d.clip(c).duration_us).toBe(9 * S);
    d.run({ type: "trim_clip", clip_id: c, delta_in_us: 2 * S });
    expect(d.clip(c)).toMatchObject({ source_in_us: 7 * S, duration_us: 7 * S });
    d.run({ type: "slip_clip", clip_id: c, delta_source_in_us: -5 * S });
    expect(sourceRange(d.clip(c))).toEqual([0, 7 * S]);
    const right = d.run({ type: "split_clip", clip_id: c, at_timeline_us: 5 * S });
    expect(d.clip(right).source_in_us).toBe(4 * S);
    const r = d.add("V2", "vid", 0, 0, 4);
    d.run({
      type: "set_speed_ramp",
      clip_id: r,
      points: [
        { at: 0, speed: 2 },
        { at: 1, speed: 0.5 },
      ],
    });
    const before = structuredClone(d.clip(r));
    d.run({ type: "set_clip_reverse", clip_id: r, reverse: true });
    close(sourceAt(d.clip(r), S), sourceAt(before, before.duration_us - S));
    d.run({ type: "set_clip_reverse", clip_id: r, reverse: false });
    close(d.clip(r).source_in_us, before.source_in_us);
    expect(d.clip(r).keyframes).toEqual(before.keyframes);
  });
  it("keeps every camera of a multicam clip in sync", () => {
    const d = new Desk();
    const make = (offset: number) => ({
      type: "create_multicam",
      name: "Talk",
      track_id: "V1",
      audio_track_id: "A1",
      audio_asset_id: "vid",
      timeline_start_us: 0,
      angles: [
        { asset_id: "vid", name: "Wide", offset_us: 0 },
        { asset_id: "vid2", name: "Close", offset_us: offset * S },
      ],
    });
    expect(d.try(make(500)).ok).toBe(false);
    const c = d.run(make(3));
    const whole = d.clip(c).duration_us;
    const right = d.run({ type: "switch_angle", clip_id: c, asset_id: "vid2", at_timeline_us: 2 * S });
    expect(d.clip(right)).toMatchObject({
      asset_id: "vid2",
      source_in_us: 5 * S,
      duration_us: whole - 2 * S,
    });
    expect(d.p.tracks[2].clips.map((c) => c.duration_us)).toEqual([whole]);
    d.run({ type: "switch_angle", clip_id: right, asset_id: "vid" });
    expect(d.clip(right).source_in_us).toBe(2 * S);
  });
  it("keeps a tracked mask on its subject when the timing changes", () => {
    const d = new Desk();
    const c = d.add("V1", "vid", 0, 2, 6);
    const keyframes = [0, 1.5, 6].map((t) => ({ time_us: t * S, value: t / 10, easing: "linear" }));
    d.run({ type: "set_clip_mask", clip_id: c, mask: {} });
    d.run({ type: "set_keyframes", clip_id: c, property: "mask.x", keyframes });
    const moments = () =>
      d.clip(c).keyframes["mask.x"].map((k) => [sourceAt(d.clip(c), k.time_us), k.value] as const);
    const check = () => {
      const now = [...moments()].sort((a, b) => a[0] - b[0]);
      [2, 3.5, 8].forEach((t, i) => close(now[i][0], t * S));
      expect(now.map((m) => m[1])).toEqual([0, 0.15, 0.6]);
    };
    d.run({
      type: "set_speed_ramp",
      clip_id: c,
      points: [
        { at: 0, speed: 3 },
        { at: 1, speed: 0.4 },
      ],
    });
    check();
    d.run({ type: "set_clip_reverse", clip_id: c, reverse: true });
    check();
    d.run({ type: "set_clip_speed", clip_id: c, speed: 2 });
    check();
    const [from, to] = sourceRange(d.clip(c));
    close(from, 2 * S);
    close(to, 8 * S);
  });
  it("stores and cleans up masks and plugins", () => {
    const d = new Desk();
    const c = d.add("V1", "vid", 0, 0, 4);
    d.run({ type: "set_clip_mask", clip_id: c, mask: { shape: "rectangle", width: 0.2 } });
    const keyframes = [S, 0].map((time_us) => ({ time_us, value: 0.1, easing: "linear" }));
    d.run({ type: "set_keyframes", clip_id: c, property: "mask.x", keyframes });
    expect(d.clip(c).keyframes["mask.x"][0].time_us).toBe(0);
    expect(d.clip(c).mask).toMatchObject({ shape: "rectangle", width: 0.2, height: 0.5 });
    d.run({ type: "set_clip_mask", clip_id: c, mask: null });
    expect(d.clip(c).keyframes).toEqual({});
    d.run({
      type: "install_plugin",
      plugin: { id: "tint", name: "Tint", code: "vec4 effect(vec2 uv) { return pick(uv); }" },
    });
    d.run({ type: "add_effect", clip_id: c, kind: "plugin:tint" });
    d.run({ type: "remove_plugin", plugin_id: "tint" });
    expect(d.clip(c).effects).toEqual([]);
    expect(d.try({ type: "install_plugin", plugin: { id: "bad id", name: "x", code: "x" } }).ok).toBe(false);
  });
});

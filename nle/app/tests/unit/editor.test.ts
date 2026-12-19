import { describe, expect, it } from "vitest";
import { parseCaptions } from "../../src/components/panels/CaptionsPanel";
import { compactBrief, cutPlan, localPlan, parsePlan, quickEdit } from "../../src/engine/assistant";
import { applyLocalCommand, toRustCommand } from "../../src/engine/commandBus";
import { createDemoProject, duration, emptyProject, endOf, SECOND } from "../../src/engine/demoProject";
import { layers, level, property } from "../../src/engine/frame";
import { validateProject } from "../../src/engine/media";
import { propertyEdit } from "../../src/engine/properties";
import type { Project } from "../../src/types";
import { formatSmpteTimecode, parseSmpteTimecode } from "../../src/types";

function dispatch(p: Project, cmd: Record<string, unknown>) {
  const result = applyLocalCommand(p, cmd, []);
  expect(result.ok, result.error?.message).toBe(true);
  return result.project!;
}

describe("timeline", () => {
  it("splits the exact source frame at a non-unit speed and preserves duration", () => {
    const p = createDemoProject();
    const clip = p.tracks[0].clips[0];
    clip.source_in_us = 200000;
    clip.speed = 1.25;
    const result = dispatch(p, { type: "split_clip", clip_id: clip.id, at_timeline_us: 2 * SECOND });
    expect(result.tracks[0].clips[1].source_in_us).toBe(2700000);
    expect(result.tracks[0].clips[1].duration_us).toBe(2500000);
    expect(duration(result)).toBe(duration(p));
    expect(p.tracks[0].clips).toHaveLength(6);
  });
  it("does not publish any part of a failed batch", () => {
    const p = createDemoProject();
    const c = p.tracks[0].clips[0];
    const result = applyLocalCommand(
      p,
      {
        type: "batch",
        commands: [
          { type: "remove_clip", clip_id: c.id },
          { type: "remove_clip", clip_id: "missing" },
        ],
      },
      [],
    );
    expect(result.ok).toBe(false);
    expect(p.tracks[0].clips).toHaveLength(6);
    expect(p.tracks[0].clips[0]).toBe(c);
    expect(p.revision).toBe(0);
  });
  it("blocks edits on locked tracks but allows selection without a revision", () => {
    const p = createDemoProject(),
      t = p.tracks[0],
      c = t.clips[1];
    t.locked = true;
    expect(applyLocalCommand(p, { type: "update_color", clip_id: c.id, color: { exposure: 1 } }, []).ok).toBe(
      false,
    );
    const selected = dispatch(p, { type: "select_clips", clip_ids: [c.id] });
    expect(selected.revision).toBe(p.revision);
    expect(selected.tracks).toBe(p.tracks);
  });
  it("inserts inside a clip without losing either side of it", () => {
    const p = createDemoProject(),
      t = p.tracks[0];
    const n = dispatch(p, {
      type: "insert_clip",
      track_id: t.id,
      asset_id: p.assets[1].id,
      timeline_start_us: SECOND,
      source_in_us: SECOND,
      duration_us: 2 * SECOND,
      ripple: true,
    });
    const [left, added, right] = n.tracks[0].clips;
    expect([
      left.duration_us,
      added.timeline_start_us,
      added.duration_us,
      right.timeline_start_us,
      right.source_in_us,
    ]).toEqual([SECOND, SECOND, 2 * SECOND, 3 * SECOND, SECOND]);
    expect(n.revision).toBe(p.revision + 1);
  });
  it("edits the animated value without changing the fallback", () => {
    const p = createDemoProject(),
      c = p.tracks[0].clips[0];
    c.keyframes["transform.x"] = [
      { time_us: 0, value: 0, easing: "linear" },
      { time_us: 2 * SECOND, value: 1, easing: "linear" },
    ];
    expect(property(c, "transform.x", SECOND, 0)).toBe(0.5);
    const { preview, command } = propertyEdit(c, "transform", { x: 0.25, y: 0.2 }, SECOND);
    expect(property(preview, "transform.x", SECOND, 0)).toBe(0.25);
    const edited = dispatch(p, command).tracks[0].clips[0];
    expect(edited.keyframes).toEqual(preview.keyframes);
    expect(edited.transform.y).toBe(0.2);
    expect(edited.transform.x).toBe(0);
    expect(c.keyframes["transform.x"]).toHaveLength(2);
  });
  it("evaluates visibility, mute and crossfade gain", () => {
    const p = createDemoProject(),
      a = p.tracks[2],
      c = a.clips[0];
    expect(layers(p, 0).find((l) => l.track === p.tracks[0])?.asset?.name).toBe("Ridgeline.mp4");
    p.tracks[0].visible = false;
    expect(layers(p, 0).some((l) => l.track === p.tracks[0])).toBe(false);
    c.audio.fade_in_us = SECOND;
    expect(level(c, a, SECOND / 2)).toBeCloseTo(c.audio.gain * 0.5);
    a.muted = true;
    expect(level(c, a, SECOND)).toBe(0);
  });
  it("groups ripple edits into a single history revision", () => {
    const p = createDemoProject();
    const result = dispatch(p, {
      type: "batch",
      commands: p.tracks[0].clips
        .slice(0, 2)
        .map((c) => ({ type: "remove_clip", clip_id: c.id, ripple: true })),
    });
    expect(result.tracks[0].clips[0].timeline_start_us).toBe(0);
    expect(result.revision).toBe(1);
  });
});
describe("planner", () => {
  it("makes a 15-second rough cut with no black tail in one batch", () => {
    const p = createDemoProject();
    const edit = cutPlan(p, localPlan(p, 15), "", false);
    expect(toRustCommand(p, edit)?.type).toBe("batch");
    const n = dispatch(p, edit);
    expect(n.revision).toBe(1);
    expect(duration(n)).toBe(15 * SECOND);
    expect(n.tracks[0].clips).toHaveLength(8);
    expect(n.tracks[2].clips[0].audio.fade_out_us).toBeGreaterThan(0);
    let cursor = 0;
    for (const c of n.tracks[0].clips) {
      expect(c.timeline_start_us).toBe(cursor);
      cursor = endOf(c);
    }
    expect(cursor).toBe(duration(n));
    expect(duration(p)).toBe(28 * SECOND);
  });
  it("preserves locked clips and can leave timing alone", () => {
    const p = createDemoProject();
    p.tracks[3].locked = true;
    const n = dispatch(p, cutPlan(p, localPlan(p, 10), "", true));
    expect(n.tracks[3]).toEqual(p.tracks[3]);
    expect(n.tracks[1].clips).toHaveLength(1);
    const full = dispatch(p, cutPlan(p, localPlan(p, 10), "", false, false));
    expect(full.tracks[1]).toEqual(p.tracks[1]);
    expect(full.tracks[2]).toEqual(p.tracks[2]);
  });
  it("excludes paths and project metadata from a short shot list", () => {
    const p = createDemoProject();
    p.assets[0].path = "/private/path.mov";
    const brief = compactBrief(p, "Build suspense.", 15);
    for (const key of ["/private", "transform", "keyframes", p.id, p.assets[0].id])
      expect(brief).not.toContain(key);
    expect(brief).toContain("Ridgeline.mp4");
    expect(brief.length).toBeLessThan(JSON.stringify(p).length / 8);
  });
  it("handles a fenced response without executing model-supplied operations", () => {
    const p = createDemoProject();
    const plan = parsePlan('```json\n{"shots":[[0,0,2],[3,1,3]],"commands":[{"type":"remove_media"}]}\n```');
    const n = dispatch(p, cutPlan(p, plan, "", false));
    expect(n.assets).toEqual(p.assets);
    expect(duration(n)).toBe(5 * SECOND);
  });
  it("rejects malformed, excessive and out-of-range plans", () => {
    for (const text of [
      "no",
      "{}",
      '{"shots":[]}',
      '{"shots":[["0",0,1]]}',
      '{"shots":[[0,-1,1]]}',
      '{"shots":[[0,0,1e990]]}',
    ])
      expect(() => parsePlan(text)).toThrow();
    expect(() => cutPlan(createDemoProject(), { shots: [[0, 2, 6]] }, "", false)).toThrow();
    expect(() => cutPlan(createDemoProject(), { shots: [[90, 0, 1]] }, "", false)).toThrow();
    expect(() => localPlan(emptyProject(), 20)).toThrow();
  });
  it("removes gaps while preserving other lanes", () => {
    const p = createDemoProject();
    p.tracks[0].clips.splice(2, 1);
    const n = dispatch(p, quickEdit(p, "gaps"));
    expect(n.tracks[0].clips[2].timeline_start_us).toBe(8500000);
    expect(n.tracks.slice(1)).toEqual(p.tracks.slice(1));
  });
});
describe("interchange", () => {
  it("round trips frame time", () => {
    for (const fps of [23.976, 24, 25, 29.97, 30, 59.94, 60, 120]) {
      const t = Math.round((131 * SECOND) / fps);
      expect(parseSmpteTimecode(formatSmpteTimecode(t, fps), fps)).toBeCloseTo(t, 0);
    }
  });
  it("reads cues from both common subtitle formats", () => {
    const cues = parseCaptions(
      "WEBVTT\\n\\n1\\n00:00:01.250 --> 00:00:02.500\\nHello\\nworld\\n\\n2\\n00:00:03,005 --> 00:00:05,000\\nLast line".replaceAll(
        "\\n",
        "\n",
      ),
    );
    expect(cues).toHaveLength(2);
    expect(cues[0].start_us).toBe(1250000);
    expect(cues[1].start_us).toBe(3005000);
  });
  it("does not accept incomplete project files", () => {
    expect(validateProject(createDemoProject())).toBeDefined();
    expect(() => validateProject({})).toThrow();
    expect(() => validateProject({ ...createDemoProject(), settings: { width: -3 } })).toThrow();
  });
});

import { reviewRows } from "../../src/engine/review";
import { alignToMusic } from "../../src/engine/rhythm";

describe("Assistant previews", () => {
  it("explains track changes without raw command IDs", () => {
    const p = createDemoProject();
    const draft = dispatch(p, cutPlan(p, localPlan(p, 15), "reel-Altitude", true));
    const diff = reviewRows(p, draft);
    expect(diff.find((r) => r.label === "V1")?.detail).toEqual("8 added · 6 removed");
    expect(diff.find((r) => r.label === "T1")?.detail).toContain("1 added");
    expect(diff.find((r) => r.label === "A1")?.detail).toContain("1 removed");
    expect(diff.find((r) => r.label === "A2")?.detail).toContain("removed");
  });
  it("pulls a cut to a nearby musical accent while keeping both sources in bounds", () => {
    const p = createDemoProject(),
      music = p.assets[8];
    const plan = parsePlan('{"shots":[[0,0,3],[1,1,2]]}');
    const peaks = new Array(2800).fill(0.01);
    peaks[317] = 1;
    const timed = alignToMusic(p, plan, music, peaks);
    expect(timed.shots[0][2]).toBeCloseTo(76 / 24);
    expect(timed.shots[0][2] + timed.shots[1][2]).toBeCloseTo(5);
    expect(timed.shots[1][1] + timed.shots[1][2]).toBeCloseTo(3);
    expect(plan.shots[0][2]).toBe(3);
    const cut = dispatch(p, cutPlan(p, timed, music.id, false));
    expect(duration(cut)).toBe(5 * SECOND);
    expect(cut.tracks[2].clips[0].audio.fade_out_us).toBe(900000);
    const limited = parsePlan('{"shots":[[0,3,3],[1,1,2]]}');
    expect(alignToMusic(p, limited, music, peaks)).toEqual(limited);
  });
  it("sends style and audio with newly created clips in one desktop transaction", () => {
    const p = createDemoProject();
    const cmd = toRustCommand(p, cutPlan(p, localPlan(p, 15), "reel-Altitude", true))!;
    const edits = cmd.commands as Record<string, unknown>[];
    expect(edits.find((c) => c.asset_id === "title")?.text_style).toMatchObject({ position_y: 0.5 });
    expect(edits.find((c) => c.asset_id === "reel-Altitude")?.audio).toMatchObject({ fade_out_us: 900000 });
  });
});

import { timelineCaptions } from "../../src/components/panels/CaptionsPanel";
it("maps source speech into a trimmed, retimed clip", () => {
  const p = createDemoProject();
  const c = p.tracks[2].clips[0];
  Object.assign(c, { timeline_start_us: 2000000, source_in_us: 4000000, duration_us: 3000000, speed: 2 });
  p.transcripts = [
    { id: "s", speaker: "A", asset_id: c.asset_id, text: "First line", start_us: 3000000, end_us: 6000000 },
    { id: "t", speaker: "A", asset_id: c.asset_id, text: "Second line", start_us: 9000000, end_us: 12000000 },
  ];
  expect(timelineCaptions(p)).toEqual([
    { start_us: 2000000, end_us: 3000000, text: "First line" },
    { start_us: 4500000, end_us: 5000000, text: "Second line" },
  ]);
});

it("does not report reordered native JSON fields or f32 rounding as edits", () => {
  const p = createDemoProject();
  const native = JSON.parse(
    JSON.stringify(p, (_key, value) =>
      value && typeof value === "object" && !Array.isArray(value)
        ? Object.fromEntries(Object.entries(value).reverse())
        : value,
    ),
  );
  native.tracks[2].clips[0].audio.gain = Math.fround(p.tracks[2].clips[0].audio.gain);
  expect(reviewRows(p, native)).toEqual([]);
  native.tracks[2].clips[0].duration_us -= 1;
  expect(reviewRows(p, native)).toEqual([{ label: "A1", detail: "Altitude.mp3 · trim" }]);
});

describe("track management, clip rename, and desktop bindings", () => {
  it("supports renaming, reordering, and safely removing tracks", () => {
    const p = createDemoProject();
    const first = p.tracks[0];
    const renamed = dispatch(p, { type: "rename_track", track_id: first.id, name: "Main Video" });
    expect(renamed.tracks[0].name).toBe("Main Video");

    const reordered = dispatch(renamed, { type: "reorder_track", track_id: first.id, new_index: 1 });
    expect(reordered.tracks[1].id).toBe(first.id);

    const removed = dispatch(reordered, { type: "remove_track", track_id: first.id });
    expect(removed.tracks.some((t) => t.id === first.id)).toBe(false);

    // Guard: cannot delete the last remaining track
    const singleTrack = { ...removed, tracks: [removed.tracks[0]] };
    expect(applyLocalCommand(singleTrack, { type: "remove_track", track_id: singleTrack.tracks[0].id }, []).ok).toBe(
      false,
    );
  });

  it("supports renaming clips and translating combined update_track payloads to Rust", () => {
    const p = createDemoProject();
    const clip = p.tracks[0].clips[0];
    const renamed = dispatch(p, { type: "rename_clip", clip_id: clip.id, name: "Opening Shot" });
    expect(renamed.tracks[0].clips[0].name).toBe("Opening Shot");

    const rustCombined = toRustCommand(p, {
      type: "update_track",
      track_id: p.tracks[0].id,
      name: "V1 Edited",
      muted: true,
      gain: 0.5,
    });
    expect(rustCombined?.type).toBe("batch");
    const sub = rustCombined?.commands as Record<string, unknown>[];
    expect(sub.map((c) => c.type)).toEqual(["rename_track", "set_track_flags", "set_track_audio"]);
  });
});

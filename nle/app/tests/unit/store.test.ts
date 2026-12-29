import { beforeEach, describe, expect, it, vi } from "vitest";
import { applyLocalCommand } from "../../src/engine/commandBus";
import { createDemoProject, SECOND } from "../../src/engine/demoProject";
import { share } from "../../src/engine/share";
import { studio, useStudioStore } from "../../src/store/useStudioStore";
import type { ExportProgress } from "../../src/types";

const fresh = <T>(value: T): T => JSON.parse(JSON.stringify(value));

describe("structural sharing", () => {
  it("keeps the previous project when an identical copy arrives", () => {
    const p = createDemoProject();
    expect(share(p, fresh(p))).toBe(p);
  });
  it("replaces only the edited clip and its parents", () => {
    const p = createDemoProject();
    const next = fresh(p);
    next.tracks[0].clips[2].transform.x = 40;
    const out = share(p, fresh(next));
    expect(out).toEqual(next);
    expect(out.tracks[0].clips[2]).not.toBe(p.tracks[0].clips[2]);
    expect(out.tracks[0].clips[1]).toBe(p.tracks[0].clips[1]);
    expect(out.tracks[1]).toBe(p.tracks[1]);
    expect(out.assets).toBe(p.assets);
  });
  it("matches rows by id after a clip is removed, added or reordered", () => {
    const p = createDemoProject();
    const next = fresh(p);
    const [first] = next.tracks[0].clips.splice(0, 1);
    const removed = share(p, fresh(next));
    expect(removed.tracks[0].clips).toHaveLength(5);
    expect(removed.tracks[0].clips[0]).toBe(p.tracks[0].clips[1]);
    next.tracks[0].clips.push(first);
    const moved = share(p, fresh(next));
    expect(moved).toEqual(next);
    expect(moved.tracks[0].clips[5]).toBe(p.tracks[0].clips[0]);
  });
  it("notices removed keys, null values and changes between arrays and objects", () => {
    expect(share({ a: 1, b: 2 }, { a: 1 } as { a: number; b?: number })).toEqual({ a: 1 });
    expect(share<unknown>({ a: { b: 1 } }, { a: null })).toEqual({ a: null });
    expect(share<unknown>([1], { 0: 1 })).toEqual({ 0: 1 });
    expect(share<unknown>({ a: undefined }, { b: undefined })).toEqual({ b: undefined });
  });
  it("never changes the previous value", () => {
    const p = createDemoProject();
    const before = fresh(p);
    const result = applyLocalCommand(p, { type: "remove_clip", clip_id: p.tracks[0].clips[0].id }, []);
    share(p, fresh(result.project!));
    expect(fresh(p)).toEqual(before);
  });
});

describe("workspace and agent control", () => {
  beforeEach(() => {
    useStudioStore.setState({
      project: createDemoProject(),
      sourceAssetId: null,
      heldSource: null,
      agentCalls: [],
      exportJobs: [],
      toasts: [],
    });
    studio().setWorkspace("editing");
  });
  it("holds the source clip and its range while another panel is open", () => {
    const { id } = studio().project!.assets[0];
    studio().openInSource(id);
    useStudioStore.setState({ sourceInUs: SECOND, sourceOutUs: 3 * SECOND, sourceTimeUs: 2 * SECOND });
    studio().showPanel("controls");
    expect(studio().sourceAssetId).toBeNull();
    studio().showPanel("source");
    expect(studio()).toMatchObject({
      sourceAssetId: id,
      sourceInUs: SECOND,
      sourceOutUs: 3 * SECOND,
      sourceTimeUs: 2 * SECOND,
    });
  });
  it("arranges panels, selects clips and opens a source for an agent", () => {
    const p = studio().project!;
    studio().applyAgentView({
      workspace: "color",
      select_clip_ids: [p.tracks[0].clips[1].id],
      fit_timeline: true,
    });
    expect(studio()).toMatchObject({ workspace: "color", upper: "scopes", controlsDocked: true, fit: true });
    expect(studio().project!.selected_clip_ids).toEqual([p.tracks[0].clips[1].id]);
    studio().applyAgentView({ source_asset_id: p.assets[2].id });
    expect(studio()).toMatchObject({ upper: "source", sourceAssetId: p.assets[2].id });
    studio().yieldSource();
    expect(studio().sourceAssetId).toBeNull();
    expect(studio().heldSource?.assetId).toBe(p.assets[2].id);
  });
  it("logs a bounded number of agent calls", () => {
    for (let i = 0; i < 75; i++)
      studio().recordAgentCall({ client: "Test", tool: "playback", time_ms: i, took_ms: 1, ok: true });
    expect(studio().agentCalls).toHaveLength(60);
    expect(studio().agentCalls[59].time_ms).toBe(74);
    expect(studio().assistant.last_request).toEqual({ client: "Test", time_ms: 74 });
  });
  it("shows an agent's export once and keeps progress that arrived first", () => {
    // Notifications use the browser's timers.
    vi.stubGlobal("window", globalThis);
    const job = {
      id: "job",
      label: "cut.mp4",
      preset: "h264",
      output_path: "/tmp/cut.mp4",
      encoder: "libx264",
      status: "queued" as const,
      percent: 0,
    };
    const progress: ExportProgress = {
      ...{ job_id: "job", status: "rendering", percent: 42, fps: 90, eta_secs: 3 },
      ...{ encoder: "libx264", output_path: job.output_path, frame: 42, total_frames: 100 },
    };
    studio().applyExportProgress(progress);
    studio().adoptExport({ job, resolution: "1920x1080", fps: 24 });
    expect(studio().exportJobs).toHaveLength(1);
    expect(studio().exportJobs[0]).toMatchObject({ filename: "cut.mp4", progress: 42, status: "rendering" });
    vi.unstubAllGlobals();
  });
});

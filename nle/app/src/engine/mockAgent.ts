import {
  AgentMessage,
  AgentPlanStep,
  AgentProposal,
  AgentToolCall,
  Project,
  ProposalHunk,
} from "../types";

export interface MockAgentCallbacks {
  onStatus: (status: "reading" | "planning" | "editing" | "waiting_approval" | "idle", detail: string, playheadUs?: number) => void;
  onUpdateMessage: (msgId: string, updater: (prev: AgentMessage) => AgentMessage) => void;
  onCreateProposal: (proposal: AgentProposal) => void;
  onApplyDirect: (label: string, commands: Record<string, unknown>[]) => Promise<void>;
  onAddComment: (timeUs: number, text: string) => void;
  isCancelled: () => boolean;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function buildHunksForPrompt(prompt: string, project: Project): { title: string; summary: string; hunks: ProposalHunk[] } {
  const lower = prompt.toLowerCase();
  const v1 = project.tracks.find((t) => t.kind === "video") ?? project.tracks[0];
  const s1 = project.tracks.find((t) => t.kind === "subtitle") ?? project.tracks[0];

  if (lower.includes("caption") || lower.includes("subtitle")) {
    const hunks: ProposalHunk[] = [
      {
        id: `hunk-cap-1-${Date.now()}`,
        kind: "add_caption",
        title: "Caption 00:00:05:00 — Command bus line",
        description: "Add synced lower-third caption on S1",
        track_id: s1.id,
        start_us: 7_000_000,
        duration_us: 3_800_000,
        status: "pending",
        label: "Every edit goes through the same command bus.",
        text: "Every edit goes through the same command bus.",
        command: {
          type: "add_clip",
          track_id: s1.id,
          asset_id: "caption-auto",
          name: "Cap: Command bus",
          category: "title",
          timeline_start_us: 7_000_000,
          duration_us: 3_800_000,
          text: "Every edit goes through the same command bus.",
        },
      },
      {
        id: `hunk-cap-2-${Date.now() + 1}`,
        kind: "add_caption",
        title: "Caption 00:00:11:06 — Proposals line",
        description: "Add synced lower-third caption on S1",
        track_id: s1.id,
        start_us: 11_200_000,
        duration_us: 4_800_000,
        status: "pending",
        label: "Agent edits appear as amber ghost proposals.",
        text: "Agent edits appear as amber ghost proposals.",
        command: {
          type: "add_clip",
          track_id: s1.id,
          asset_id: "caption-auto",
          name: "Cap: Ghost proposals",
          category: "title",
          timeline_start_us: 11_200_000,
          duration_us: 4_800_000,
          text: "Agent edits appear as amber ghost proposals.",
        },
      },
      {
        id: `hunk-cap-3-${Date.now() + 2}`,
        kind: "add_caption",
        title: "Caption 00:00:19:00 — Lock intro line",
        description: "Add synced lower-third caption on S1",
        track_id: s1.id,
        start_us: 19_000_000,
        duration_us: 4_100_000,
        status: "pending",
        label: "Lock your intro while agents draft captions.",
        text: "Lock your intro while agents draft captions.",
        command: {
          type: "add_clip",
          track_id: s1.id,
          asset_id: "caption-auto",
          name: "Cap: Lock intro",
          category: "title",
          timeline_start_us: 19_000_000,
          duration_us: 4_100_000,
          text: "Lock your intro while agents draft captions.",
        },
      },
    ];
    return {
      title: "Auto-synced Captions (3 segments)",
      summary: "Generated 3 time-aligned captions on S1 from transcript while respecting the locked intro range (00:00–00:05).",
      hunks,
    };
  }

  if (lower.includes("rough") || lower.includes("assemble") || lower.includes("cut")) {
    const firstAsset = project.assets.find((a) => a.kind === "video" && !a.missing);
    const secondAsset = project.assets.find((a) => a.kind === "video" && !a.missing && a.id !== firstAsset?.id) ?? firstAsset;
    const endUs = v1.clips.reduce((m, c) => Math.max(m, c.timeline_start_us + c.duration_us), 0);
    const hunks: ProposalHunk[] = [
      {
        id: `hunk-rough-1-${Date.now()}`,
        kind: "add_clip",
        title: `Insert ${firstAsset?.name ?? "B-Roll"} at ${Math.round(endUs / 1e6)}s`,
        description: "Append clean A-roll assembly clip to V1",
        track_id: v1.id,
        start_us: endUs,
        duration_us: 4_500_000,
        status: "pending",
        label: firstAsset?.name ?? "Rough Cut Shot 1",
        command: {
          type: "add_clip",
          track_id: v1.id,
          asset_id: firstAsset?.id ?? "asset-broll-desk",
          name: `Rough: ${firstAsset?.name ?? "Shot 01"}`,
          timeline_start_us: endUs,
          duration_us: 4_500_000,
        },
      },
      {
        id: `hunk-rough-2-${Date.now() + 1}`,
        kind: "add_clip",
        title: `Insert ${secondAsset?.name ?? "Cutaway"} at ${Math.round((endUs + 4_500_000) / 1e6)}s`,
        description: "Follow with product cutaway to keep pacing brisk",
        track_id: v1.id,
        start_us: endUs + 4_500_000,
        duration_us: 3_800_000,
        status: "pending",
        label: secondAsset?.name ?? "Rough Cut Shot 2",
        command: {
          type: "add_clip",
          track_id: v1.id,
          asset_id: secondAsset?.id ?? "asset-demo-ui",
          name: `Rough: ${secondAsset?.name ?? "Shot 02"}`,
          timeline_start_us: endUs + 4_500_000,
          duration_us: 3_800_000,
        },
      },
    ];
    return {
      title: "Rough Cut Assembly (2 clips)",
      summary: "Assembled 2 sequenced shots on V1 based on scene splits and pacing markers.",
      hunks,
    };
  }

  // Default: tighten pauses / remove filler words + add caption
  const demoClip = v1.clips.find((c) => c.timeline_start_us >= 10_000_000) ?? v1.clips[v1.clips.length - 1];
  const hunks: ProposalHunk[] = [];
  if (demoClip && demoClip.duration_us > 4_000_000) {
    hunks.push({
      id: `hunk-trim-1-${Date.now()}`,
      kind: "trim_clip",
      title: `Tighten filler pause in "${demoClip.name}"`,
      description: "Trim 1.4s hesitation at tail with ripple enabled",
      track_id: v1.id,
      target_clip_id: demoClip.id,
      start_us: demoClip.timeline_start_us,
      duration_us: Math.max(1_500_000, demoClip.duration_us - 1_400_000),
      status: "pending",
      label: `${demoClip.name} (-1.4s tightened)`,
      command: {
        type: "trim_clip",
        clip_id: demoClip.id,
        new_start_us: demoClip.timeline_start_us,
        new_duration_us: Math.max(1_500_000, demoClip.duration_us - 1_400_000),
        ripple: true,
      },
    });
  }
  hunks.push({
    id: `hunk-cap-auto-${Date.now() + 2}`,
    kind: "add_caption",
    title: "Add punch-in caption on S1",
    description: "Highlight key product beat after filler removal",
    track_id: s1.id,
    start_us: 11_400_000,
    duration_us: 4_200_000,
    status: "pending",
    label: "Review agent proposals hunk-by-hunk.",
    text: "Review agent proposals hunk-by-hunk.",
    command: {
      type: "add_clip",
      track_id: s1.id,
      asset_id: "caption-auto",
      name: "Cap: Review proposals",
      category: "title",
      timeline_start_us: 11_400_000,
      duration_us: 4_200_000,
      text: "Review agent proposals hunk-by-hunk.",
    },
  });

  return {
    title: "Tighten Pauses & Add Captions",
    summary: "Skipped locked intro (00:00–00:05). Proposed filler trim on V1 and a synced caption on S1.",
    hunks,
  };
}

export async function runMockAgentTurn(
  prompt: string,
  project: Project,
  agentId: string,
  agentName: string,
  mode: "propose" | "direct",
  msgId: string,
  cb: MockAgentCallbacks
): Promise<void> {
  const steps: AgentPlanStep[] = [
    { id: "st-1", label: "Inspect timeline tracks, locks, and transcript", status: "running" },
    { id: "st-2", label: "Identify filler segments and safe cut windows", status: "pending" },
    { id: "st-3", label: mode === "direct" ? "Apply grouped edit via Command Bus" : "Stage reviewable proposal hunks", status: "pending" },
  ];

  const tools: AgentToolCall[] = [];

  cb.onStatus("reading", "Reading timeline & locks...", 6_400_000);
  cb.onUpdateMessage(msgId, (m) => ({
    ...m,
    plan: [...steps],
    tool_calls: [...tools],
    estimate: { tokens: 1840, cost_usd: 0.014, eta_sec: 3 },
  }));

  await sleep(550);
  if (cb.isCancelled()) return cancelPlan(msgId, steps, cb);

  tools.push({
    id: `tc-1-${Date.now()}`,
    tool: "get_timeline",
    args: { include_locks: true },
    result_summary: `${project.tracks.length} tracks · rev ${project.revision} · 1 active lock (00:00–00:05)`,
    duration_ms: 14,
    ok: true,
  });
  steps[0].status = "done";
  steps[1].status = "running";
  cb.onStatus("planning", "Scanning transcript & audio peaks...", 12_800_000);
  cb.onUpdateMessage(msgId, (m) => ({ ...m, plan: [...steps], tool_calls: [...tools] }));

  await sleep(650);
  if (cb.isCancelled()) return cancelPlan(msgId, steps, cb);

  tools.push({
    id: `tc-2-${Date.now()}`,
    tool: "get_transcript",
    args: { detect_fillers: true },
    result_summary: "7 segments · 2 filler phrases detected outside locked intro",
    duration_ms: 28,
    ok: true,
  });
  steps[1].status = "done";
  steps[2].status = "running";
  cb.onStatus("editing", mode === "direct" ? "Applying direct edits..." : "Building proposal...", 16_500_000);
  cb.onUpdateMessage(msgId, (m) => ({ ...m, plan: [...steps], tool_calls: [...tools] }));

  await sleep(600);
  if (cb.isCancelled()) return cancelPlan(msgId, steps, cb);

  const built = buildHunksForPrompt(prompt, project);
  steps[2].status = "done";

  if (mode === "direct") {
    tools.push({
      id: `tc-3-${Date.now()}`,
      tool: "apply_proposal",
      args: { hunks: built.hunks.length, grouped_undo: true },
      result_summary: `Applied ${built.hunks.length} edit(s) directly as 1 undo step`,
      duration_ms: 19,
      ok: true,
    });
    await cb.onApplyDirect(
      `${agentName}: ${built.title}`,
      built.hunks.map((h) => h.command)
    );
    cb.onUpdateMessage(msgId, (m) => ({
      ...m,
      text: `Applied directly in one undoable step: ${built.summary}`,
      plan: [...steps],
      tool_calls: [...tools],
    }));
    cb.onStatus("idle", "Direct edit applied", 16_500_000);
  } else {
    const proposal: AgentProposal = {
      id: `prop-${Date.now().toString(36)}`,
      agent_id: agentId,
      agent_name: agentName,
      title: built.title,
      summary: built.summary,
      created_at_ms: Date.now(),
      hunks: built.hunks,
    };
    tools.push({
      id: `tc-3-${Date.now()}`,
      tool: "create_proposal",
      args: { title: proposal.title, hunks: proposal.hunks.length },
      result_summary: `Staged ${proposal.hunks.length} ghost hunk(s) for review`,
      duration_ms: 16,
      ok: true,
    });
    cb.onCreateProposal(proposal);
    cb.onUpdateMessage(msgId, (m) => ({
      ...m,
      text: `${built.summary} Use the floating Review Bar to A/B compare, accept per hunk, or reject.`,
      plan: [...steps],
      tool_calls: [...tools],
      proposal_id: proposal.id,
    }));
    cb.onStatus("waiting_approval", `Waiting for review (${proposal.hunks.length} hunks)`, 14_000_000);
  }
}

function cancelPlan(msgId: string, steps: AgentPlanStep[], cb: MockAgentCallbacks) {
  const next = steps.map((s) => (s.status === "done" ? s : { ...s, status: "cancelled" as const }));
  cb.onUpdateMessage(msgId, (m) => ({
    ...m,
    text: "Stopped by editor before mutating the timeline.",
    plan: next,
  }));
  cb.onStatus("idle", "Stopped by user");
}

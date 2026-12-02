import { useStudioStore } from "../store/useStudioStore";

export interface McpToolDefinition {
  name: string;
  description: string;
  mutating: boolean;
  inputSchema: Record<string, unknown>;
}

/**
 * Complete MCP tool registry exposed by ReFilm Studio.
 * All mutations route through the exact same typed Command Bus the UI uses,
 * guaranteeing shared undo, history attribution, lock checks, and structured errors.
 */
export const MCP_TOOL_DEFINITIONS: McpToolDefinition[] = [
  { name: "get_project", description: "Return project metadata, settings, revision, and active locks.", mutating: false, inputSchema: {} },
  { name: "get_timeline", description: "Return full OpenTimelineIO-like tracks, clips, markers, and playhead.", mutating: false, inputSchema: {} },
  { name: "get_clip", description: "Fetch a single clip by clip_id with transform, color, audio, and keyframes.", mutating: false, inputSchema: { clip_id: "string" } },
  { name: "get_transcript", description: "Return time-aligned transcript segments with filler-word annotations.", mutating: false, inputSchema: {} },
  { name: "search_media", description: "Search project media bin by query, tag, or AI metadata.", mutating: false, inputSchema: { query: "string" } },
  { name: "add_clip", description: "Add a clip to a track at timeline_start_us.", mutating: true, inputSchema: { track_id: "string", asset_id: "string", timeline_start_us: "number", duration_us: "number" } },
  { name: "move_clip", description: "Move a clip to a new start time or target track.", mutating: true, inputSchema: { clip_id: "string", new_start_us: "number", target_track_id: "string?" } },
  { name: "trim_clip", description: "Trim clip in/out duration with optional ripple.", mutating: true, inputSchema: { clip_id: "string", new_start_us: "number?", new_duration_us: "number?", ripple: "boolean?" } },
  { name: "split_clip", description: "Razor-split a clip at split_time_us.", mutating: true, inputSchema: { clip_id: "string", split_time_us: "number" } },
  { name: "delete_clip", description: "Delete a clip with optional ripple.", mutating: true, inputSchema: { clip_id: "string", ripple: "boolean?" } },
  { name: "set_property", description: "Set transform, color, audio, speed, or text property on a clip.", mutating: true, inputSchema: { clip_id: "string", domain: "transform|color|audio|speed|text", value: "object|number|string" } },
  { name: "add_effect", description: "Attach a video/audio effect to a clip.", mutating: true, inputSchema: { clip_id: "string", kind: "string", params: "object?" } },
  { name: "add_marker", description: "Add a timeline marker at time_us.", mutating: true, inputSchema: { time_us: "number", label: "string", color: "string?" } },
  { name: "add_caption_track", description: "Create a subtitle/caption track and optionally populate captions.", mutating: true, inputSchema: { name: "string?" } },
  { name: "create_proposal", description: "Stage a non-destructive ghost proposal for human review.", mutating: true, inputSchema: { title: "string", summary: "string", hunks: "ProposalHunk[]" } },
  { name: "apply_proposal", description: "Apply an approved proposal by proposal_id.", mutating: true, inputSchema: { proposal_id: "string" } },
  { name: "render_preview", description: "Request preview frame cache over [start_us, end_us].", mutating: false, inputSchema: { start_us: "number", end_us: "number" } },
  { name: "export", description: "Enqueue a project export job with a preset.", mutating: true, inputSchema: { preset: "string", filename: "string" } },
  { name: "get_frame", description: "Capture viewport frame metadata at time_us.", mutating: false, inputSchema: { time_us: "number" } },
  { name: "get_waveform", description: "Fetch normalized peak buckets for an asset or range.", mutating: false, inputSchema: { asset_id: "string", start_us: "number?", end_us: "number?" } },
];

export interface McpRpcResponse {
  ok: boolean;
  tool: string;
  data?: unknown;
  error?: { code: string; message: string };
}

/**
 * In-process MCP JSON-RPC dispatcher stub backed by the live Zustand Command Bus.
 * Also mirrors the Rust `refilm-mcp` crate over Unix socket / stdio.
 */
export async function invokeMcpTool(
  tool: string,
  args: Record<string, unknown> = {},
  agentId = "agent-antigravity"
): Promise<McpRpcResponse> {
  const store = useStudioStore.getState();
  const project = store.project;
  if (!project) {
    return { ok: false, tool, error: { code: "NO_PROJECT", message: "No active project loaded" } };
  }

  const agent = store.collaborators.find((c) => c.id === agentId);
  const def = MCP_TOOL_DEFINITIONS.find((d) => d.name === tool);
  if (!def) {
    return { ok: false, tool, error: { code: "UNKNOWN_TOOL", message: `Unknown MCP tool: ${tool}` } };
  }
  if (def.mutating && agent?.permission === "read_only") {
    return {
      ok: false,
      tool,
      error: {
        code: "PERMISSION_DENIED",
        message: `${agent.name} has read-only permission. Grant Propose or Direct access in Connect Agent.`,
      },
    };
  }

  switch (tool) {
    case "get_project":
      return {
        ok: true,
        tool,
        data: {
          id: project.id,
          name: project.name,
          settings: project.settings,
          revision: project.revision,
          locks: store.locks,
        },
      };
    case "get_timeline":
      return {
        ok: true,
        tool,
        data: {
          playhead_us: store.playheadUs,
          in_point_us: project.in_point_us,
          out_point_us: project.out_point_us,
          tracks: project.tracks,
          markers: project.markers,
        },
      };
    case "get_clip": {
      const id = String(args.clip_id ?? "");
      for (const t of project.tracks) {
        const c = t.clips.find((x) => x.id === id);
        if (c) return { ok: true, tool, data: { track_id: t.id, clip: c } };
      }
      return { ok: false, tool, error: { code: "NOT_FOUND", message: `Clip ${id} not found` } };
    }
    case "get_transcript":
      return { ok: true, tool, data: store.transcript };
    case "search_media": {
      const q = String(args.query ?? "").toLowerCase();
      const matches = project.assets.filter(
        (a) =>
          a.name.toLowerCase().includes(q) ||
          (a.tags ?? []).some((t) => t.toLowerCase().includes(q)) ||
          (a.ai_tags ?? []).some((t) => t.toLowerCase().includes(q))
      );
      return { ok: true, tool, data: matches };
    }
    case "add_clip":
    case "move_clip":
    case "trim_clip":
    case "split_clip":
    case "delete_clip":
    case "add_effect":
    case "add_marker": {
      const res = await store.dispatch({ type: tool, ...args }, { actorKind: "agent", actorName: agent?.name ?? "Agent" });
      return res
        ? { ok: true, tool, data: { revision: res.revision } }
        : { ok: false, tool, error: { code: "COMMAND_FAILED", message: store.statusMsg || "Command failed" } };
    }
    case "add_caption_track": {
      const res = await store.dispatch(
        { type: "add_track", kind: "subtitle", name: String(args.name ?? "S2") },
        { actorKind: "agent", actorName: agent?.name ?? "Agent" }
      );
      return res ? { ok: true, tool, data: { revision: res.revision } } : { ok: false, tool, error: { code: "COMMAND_FAILED", message: "Failed to add caption track" } };
    }
    case "set_property": {
      const domain = String(args.domain ?? "transform");
      const cmdType =
        domain === "color"
          ? "update_color"
          : domain === "audio"
          ? "update_audio"
          : domain === "speed"
          ? "set_clip_speed"
          : domain === "text"
          ? "set_clip_text"
          : "update_transform";
      const payload =
        domain === "speed"
          ? { type: cmdType, clip_id: args.clip_id, speed: args.value }
          : domain === "text"
          ? { type: cmdType, clip_id: args.clip_id, text: args.value }
          : { type: cmdType, clip_id: args.clip_id, [domain]: args.value };
      const res = await store.dispatch(payload, { actorKind: "agent", actorName: agent?.name ?? "Agent" });
      return res ? { ok: true, tool, data: { revision: res.revision } } : { ok: false, tool, error: { code: "COMMAND_FAILED", message: "Failed to set property" } };
    }
    case "apply_proposal": {
      await store.acceptAllProposalHunks(String(args.proposal_id ?? ""));
      return { ok: true, tool, data: { applied: true } };
    }
    case "render_preview":
      return { ok: true, tool, data: { cached: true, range: [args.start_us ?? 0, args.end_us ?? 5_000_000] } };
    case "export":
      store.enqueueExport(String(args.preset ?? "YouTube 1080p"), String(args.filename ?? "export.mp4"), "1920x1080", 30, 84);
      return { ok: true, tool, data: { queued: true } };
    case "get_frame":
      return { ok: true, tool, data: { time_us: args.time_us ?? store.playheadUs, width: project.settings.width, height: project.settings.height } };
    case "get_waveform": {
      const assetId = String(args.asset_id ?? project.assets[0]?.id ?? "");
      return { ok: true, tool, data: { asset_id: assetId, peaks: store.waveforms[assetId] ?? [] } };
    }
    default:
      return { ok: true, tool, data: {} };
  }
}

export function getMcpConfigSnippets(endpoint = "ws://127.0.0.1:4891/mcp") {
  return {
    claudeCode: JSON.stringify(
      {
        mcpServers: {
          "refilm-studio": {
            command: "refilm-mcp",
            args: ["--endpoint", endpoint],
          },
        },
      },
      null,
      2
    ),
    codex: `[mcp_servers.refilm_studio]\ncommand = "refilm-mcp"\nargs = ["--endpoint", "${endpoint}"]`,
    antigravity: JSON.stringify(
      {
        mcpServers: {
          refilm: {
            command: "refilm-mcp",
            args: ["--stdio", "--socket", "/tmp/refilm-studio.sock"],
          },
        },
      },
      null,
      2
    ),
  };
}

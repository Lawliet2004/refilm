import React, { useCallback, useEffect, useRef } from "react";
import {
  DockviewApi,
  DockviewReact,
  DockviewReadyEvent,
  IDockviewPanelProps,
  themeDark,
} from "dockview-react";
import "dockview/dist/styles/dockview.css";
import { WorkspaceId } from "../types";
import { ProgramMonitorPanel } from "./panels/ProgramMonitorPanel";
import { SourceMonitorPanel } from "./panels/SourceMonitorPanel";
import { ProjectBinPanel } from "./panels/ProjectBinPanel";
import { TimelinePanel } from "./panels/TimelinePanel";
import { InspectorPanel } from "./panels/InspectorPanel";
import { CaptionsPanel } from "./panels/CaptionsPanel";
import { LumetriScopesPanel } from "./panels/LumetriScopesPanel";
import { AudioMixerPanel } from "./panels/AudioMixerPanel";

const COMPONENTS: Record<string, React.FunctionComponent<IDockviewPanelProps>> = {
  program: () => <ProgramMonitorPanel />,
  source: () => <SourceMonitorPanel />,
  project: () => <ProjectBinPanel />,
  timeline: () => <TimelinePanel />,
  inspector: () => <InspectorPanel />,
  captions: () => <CaptionsPanel />,
  scopes: () => <LumetriScopesPanel />,
  audio_mixer: () => <AudioMixerPanel />,
};

const STORAGE_PREFIX = "refilm_studio_ws_v3_";

function buildWorkspaceLayout(api: DockviewApi, workspace: WorkspaceId) {
  api.clear();

  // Add full-width bottom Timeline first, then split the top area above it so
  // Timeline always spans 100% width as the hero bottom region.
  const timeline = api.addPanel({
    id: "timeline",
    component: "timeline",
    title: "Timeline",
  });

  if (workspace === "edit" || workspace === "agent") {
    const program = api.addPanel({
      id: "program",
      component: "program",
      title: "Program Monitor",
      position: { referencePanel: timeline, direction: "above" },
    });
    api.addPanel({
      id: "source",
      component: "source",
      title: "Source Monitor",
      position: { referencePanel: program, direction: "within" },
    });
    const bin = api.addPanel({
      id: "project",
      component: "project",
      title: "Media Bin",
      position: { referencePanel: program, direction: "left" },
    });
    const inspector = api.addPanel({
      id: "inspector",
      component: "inspector",
      title: "Inspector",
      position: { referencePanel: program, direction: "right" },
    });

    bin.group.api.setSize({ width: 290 });
    inspector.group.api.setSize({ width: 280 });
    timeline.group.api.setSize({ height: 320 });
    program.api.setActive();
  } else if (workspace === "cut") {
    const program = api.addPanel({
      id: "program",
      component: "program",
      title: "Program Monitor",
      position: { referencePanel: timeline, direction: "above" },
    });
    api.addPanel({
      id: "source",
      component: "source",
      title: "Source Monitor",
      position: { referencePanel: program, direction: "within" },
    });
    const bin = api.addPanel({
      id: "project",
      component: "project",
      title: "Media Bin",
      position: { referencePanel: program, direction: "left" },
    });

    bin.group.api.setSize({ width: 280 });
    timeline.group.api.setSize({ height: 360 });
    program.api.setActive();
  } else if (workspace === "color") {
    const program = api.addPanel({
      id: "program",
      component: "program",
      title: "Program Monitor",
      position: { referencePanel: timeline, direction: "above" },
    });
    const scopes = api.addPanel({
      id: "scopes",
      component: "scopes",
      title: "Scopes",
      position: { referencePanel: program, direction: "left" },
    });
    const inspector = api.addPanel({
      id: "inspector",
      component: "inspector",
      title: "Color Inspector",
      position: { referencePanel: program, direction: "right" },
    });

    scopes.group.api.setSize({ width: 300 });
    inspector.group.api.setSize({ width: 300 });
    timeline.group.api.setSize({ height: 280 });
    program.api.setActive();
  } else if (workspace === "audio") {
    const program = api.addPanel({
      id: "program",
      component: "program",
      title: "Program Monitor",
      position: { referencePanel: timeline, direction: "above" },
    });
    const mixer = api.addPanel({
      id: "audio_mixer",
      component: "audio_mixer",
      title: "Audio Mixer",
      position: { referencePanel: program, direction: "left" },
    });
    const inspector = api.addPanel({
      id: "inspector",
      component: "inspector",
      title: "Audio Inspector",
      position: { referencePanel: program, direction: "right" },
    });

    mixer.group.api.setSize({ width: 340 });
    inspector.group.api.setSize({ width: 280 });
    timeline.group.api.setSize({ height: 320 });
    program.api.setActive();
  } else {
    // Captions (Text-Based Editing)
    const program = api.addPanel({
      id: "program",
      component: "program",
      title: "Program Monitor",
      position: { referencePanel: timeline, direction: "above" },
    });
    const captions = api.addPanel({
      id: "captions",
      component: "captions",
      title: "Transcript & Captions",
      position: { referencePanel: program, direction: "left" },
    });
    const inspector = api.addPanel({
      id: "inspector",
      component: "inspector",
      title: "Inspector",
      position: { referencePanel: program, direction: "right" },
    });

    captions.group.api.setSize({ width: 340 });
    inspector.group.api.setSize({ width: 270 });
    timeline.group.api.setSize({ height: 300 });
    program.api.setActive();
  }
}

interface Props {
  workspace: WorkspaceId;
  resetCounter: number;
}

export const WorkspaceLayout: React.FC<Props> = ({ workspace, resetCounter }) => {
  const apiRef = useRef<DockviewApi | null>(null);
  const wsRef = useRef<WorkspaceId>(workspace);
  wsRef.current = workspace;

  const applyWorkspace = useCallback((api: DockviewApi, ws: WorkspaceId, forceReset: boolean) => {
    const key = STORAGE_PREFIX + ws;
    if (!forceReset) {
      const saved = localStorage.getItem(key);
      if (saved) {
        try {
          api.fromJSON(JSON.parse(saved));
          return;
        } catch {
          // fallback to default preset
        }
      }
    } else {
      localStorage.removeItem(key);
    }
    buildWorkspaceLayout(api, ws);
  }, []);

  const onReady = useCallback(
    (event: DockviewReadyEvent) => {
      apiRef.current = event.api;
      applyWorkspace(event.api, wsRef.current, false);
      event.api.onDidLayoutChange(() => {
        try {
          localStorage.setItem(STORAGE_PREFIX + wsRef.current, JSON.stringify(event.api.toJSON()));
        } catch {
          // ignore quota errors
        }
      });
    },
    [applyWorkspace]
  );

  useEffect(() => {
    if (!apiRef.current) return;
    applyWorkspace(apiRef.current, workspace, false);
  }, [workspace, applyWorkspace]);

  useEffect(() => {
    if (resetCounter === 0 || !apiRef.current) return;
    applyWorkspace(apiRef.current, workspace, true);
  }, [resetCounter, workspace, applyWorkspace]);

  return (
    <div className="rf-dockview-host">
      <DockviewReact theme={themeDark} components={COMPONENTS} onReady={onReady} className="rf-dockview" />
    </div>
  );
};

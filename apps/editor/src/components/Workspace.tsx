import { useRef } from "react";
import { ProjectPanel } from "./ProjectPanel";
import { MediaPanel } from "./MediaPanel";
import { Player } from "./Player";
import { Timeline } from "./timeline/Timeline";
import { TimelineResizer } from "./TimelineResizer";
import { RightPanel } from "./RightPanel";
import { PanelResizer } from "./PanelResizer";

export default function Workspace({
  leftPanelOpen,
  rightPanelOpen,
}: {
  leftPanelOpen: boolean;
  rightPanelOpen: boolean;
}) {
  const workspaceRef = useRef<HTMLDivElement | null>(null);
  return (
    <div className="workspace" ref={workspaceRef}>
      <div className="workspace__deck">
        <aside className={`zone-left${leftPanelOpen ? "" : " zone-left--collapsed"}`}>
          <div className="zone-left__scroll">
            <MediaPanel />
            <ProjectPanel />
          </div>
        </aside>
        {leftPanelOpen ? <PanelResizer side="left" /> : null}
        <main className="zone-center">
          <div className="zone-center__top">
            <div className="zone-center__preview">
              <Player />
            </div>
          </div>
        </main>
        {rightPanelOpen ? <PanelResizer side="right" /> : null}
        <aside className={`zone-right${rightPanelOpen ? "" : " zone-right--collapsed"}`}>
          <RightPanel />
        </aside>
      </div>
      <TimelineResizer containerRef={workspaceRef} />
      <div className="zone-center__timeline">
        <Timeline />
      </div>
    </div>
  );
}

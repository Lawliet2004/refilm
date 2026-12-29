import { BookOpen } from "lucide-react";
import { split } from "../../engine/actions";
import { patch, studio, useStudioStore as useStudio } from "../../store/useStudioStore";
import { Modal } from "../ui/Controls";

type Step = { title: string; text: string; action: string; run: () => unknown };
const steps: Step[] = [
  {
    title: "Bring in your files",
    text: "Import videos, photos and music, or drag them into the Project panel. The originals are never changed.",
    action: "Import media",
    run: () => studio().importMedia(),
  },
  {
    title: "Build the timeline",
    text: "Double-click a file to add it after the last clip, or drag it to the place you want. Upper tracks cover the ones below.",
    action: "Show files",
    run: () => studio().setTab("Media"),
  },
  {
    title: "Cut what you don't need",
    text: "Move the playhead and press Ctrl K to split. Drag the edge of a clip to trim it. Shift Delete removes a clip and closes the gap.",
    action: "Split at playhead",
    run: () => split(),
  },
  {
    title: "Add titles and effects",
    text: "Select a clip, then click an effect, color look or transition. Its settings appear in Effect controls.",
    action: "Browse effects",
    run: () => studio().setTab("Effects"),
  },
  {
    title: "Share the result",
    text: "Export makes one finished video file. Your project stays editable.",
    action: "Export video",
    run: () => studio().setDialog("export"),
  },
];
export function Guide() {
  const empty = useStudio((s) => !s.project?.assets.length);
  const close = () => studio().setDialog(null);
  return (
    <Modal
      title="Getting started"
      icon={BookOpen}
      onClose={close}
      footer={
        <>
          <button className="secondary" onClick={() => studio().setDialog("shortcuts")}>
            Keyboard shortcuts
          </button>
          {empty && (
            <button className="secondary" onClick={() => studio().setDialog("confirm")}>
              Open sample project
            </button>
          )}
          <button className="primary" onClick={close}>
            Start editing
          </button>
        </>
      }
    >
      <ol className="guide">
        {steps.map((step) => (
          <li key={step.title}>
            <div>
              <b>{step.title}</b>
              <p>{step.text}</p>
            </div>
            <button
              className="secondary"
              onClick={() => {
                patch({ dialog: null });
                void step.run();
              }}
            >
              {step.action}
            </button>
          </li>
        ))}
      </ol>
      <p className="guide-foot">Undo with Ctrl Z at any time. Everything you do can be reversed.</p>
    </Modal>
  );
}

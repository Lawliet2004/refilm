import { tr, useLocale } from "../i18n";
/** 时间线编辑工具组（Premiere / Filmora 范式）：选择(V) / 切割(C) + 磁吸开关。
    停靠在时间线操作栏，紧贴轨道工作区。 */

import { MousePointer2, Scissors, Magnet } from "lucide-react";
import { useEditor } from "../store/editor";

export function ToolbarTools() {
  useLocale();
  const { state, dispatch } = useEditor();
  return (
    <div className="toolbar-tools" role="toolbar" aria-label={tr("时间线")}>
      <button
        type="button"
        className={`tool-btn ${state.toolMode === "select" ? "tool-btn--on" : ""}`}
        onClick={() => dispatch({ type: "TOOL_MODE_SET", mode: "select" })}
        title={tr("选择工具 (V)")}
        aria-label={tr("选择工具")}
        aria-pressed={state.toolMode === "select"}
        aria-keyshortcuts="V"
      >
        <MousePointer2 size={14} />
        <span className="tool-btn__key">V</span>
      </button>
      <button
        type="button"
        className={`tool-btn ${state.toolMode === "cut" ? "tool-btn--on" : ""}`}
        onClick={() => dispatch({ type: "TOOL_MODE_SET", mode: "cut" })}
        title={tr("切割工具 (C)：点击时间线在播放头分割")}
        aria-label={tr("切割工具")}
        aria-pressed={state.toolMode === "cut"}
        aria-keyshortcuts="C"
      >
        <Scissors size={14} />
        <span className="tool-btn__key">C</span>
      </button>
      <span className="toolbar-tools__sep" aria-hidden="true" />
      <button
        type="button"
        className={`tool-btn ${state.snapEnabled ? "tool-btn--on" : ""}`}
        onClick={() => dispatch({ type: "SNAP_TOGGLE" })}
        title={tr("磁吸吸附（片段边缘/播放头）")}
        aria-label={tr("磁吸开关")}
        aria-pressed={state.snapEnabled}
      >
        <Magnet size={14} />
      </button>
    </div>
  );
}

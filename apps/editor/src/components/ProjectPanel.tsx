import { msg, tr, useLocale } from "../i18n";
/** 当前工程与制作设置（左区底部停靠区）：紧凑重命名 + 工程目录 + 画布/多机位/互换/性能/预合成。
    返回工程首页已提升至顶部工作室导航栏，主区优先留给创作资源库。 */

import { useEffect, useState } from "react";
import { Pencil } from "lucide-react";
import { Button, Field, Panel, TextInput } from "./ui";
import { useEditor } from "../store/editor";
import { renameProject } from "../store/actions";
import { ProductionTools } from "./ProductionTools";
import { ProjectDirectoryPanel } from "./ProjectDirectoryPanel";
import { CompositionProfiler } from "./CompositionProfiler";
import { CompositionLibrary } from "./CompositionLibrary";

export function ProjectPanel() {
  useLocale();
  const { state, dispatch } = useEditor();
  const [name, setName] = useState(state.projectName);

  // 切换工程 / 名称变化时同步输入框
  useEffect(() => {
    setName(state.projectName || "");
  }, [state.projectName, state.currentId]);

  const dirty = name.trim() !== (state.projectName || "");

  const commit = () => {
    const trimmed = name.trim();
    if (!state.currentId || !trimmed || trimmed === state.projectName) {
      setName(state.projectName || "");
      return;
    }
    if (state.editLock) {
      setName(state.projectName || "");
      dispatch({
        type: "STATUS_SET",
        severity: "warn",
        text: msg("Agent {0} 正在编辑，页面暂时只读", state.editLock.owner),
      });
      return;
    }
    void renameProject(dispatch, state.currentId, trimmed);
  };

  return (
    <Panel title={tr("当前工程")} className="project-panel">
      <Field label={tr("工程名称")}>
        <div className="project-panel__rename-row">
          <TextInput
            value={name}
            onChange={(e) => setName(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") commit();
              if (e.key === "Escape") setName(state.projectName || "");
            }}
            onBlur={commit}
            placeholder={tr("给这个工程起个名字")}
            disabled={!state.currentId || Boolean(state.editLock)}
            aria-label={tr("当前工程名称")}
          />
          <Button
            variant="secondary"
            size="sm"
            onClick={commit}
            disabled={!state.currentId || !dirty || Boolean(state.editLock)}
            aria-label={tr("保存工程名称")}
            title={tr("保存名称")}
          >
            <Pencil size={13} />
            <span className="project-panel__save-label">{tr("保存名称")}</span>
          </Button>
        </div>
      </Field>
      <ProjectDirectoryPanel />
      <ProductionTools />
      <CompositionProfiler />
      <CompositionLibrary />
    </Panel>
  );
}

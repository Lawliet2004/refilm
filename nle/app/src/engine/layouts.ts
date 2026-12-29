import type { Edit } from "../store/useStudioStore";
import type { Clip, CropProps, Project, Transform } from "../types";
import { propertyEdit } from "./properties";

type Layout = {
  name: string;
  /** Where the picture lands in the frame, in percent: left, top, width, height. */
  box: [number, number, number, number];
  transform: Partial<Transform>;
  crop?: Partial<CropProps>;
};
const corner = (name: string, x: number, y: number): Layout => ({
  name,
  box: [x < 0 ? 5 : 57, y < 0 ? 6 : 56, 38, 38],
  transform: { x, y, scale_x: 0.32, scale_y: 0.32 },
});
export const layouts: Layout[] = [
  { name: "Fit in frame", box: [0, 14, 100, 72], transform: {} },
  { name: "Fill frame", box: [0, 0, 100, 100], transform: {} },
  { name: "Left half", box: [0, 0, 49, 100], transform: { x: -0.25 }, crop: { left: 0.25, right: 0.25 } },
  { name: "Right half", box: [51, 0, 49, 100], transform: { x: 0.25 }, crop: { left: 0.25, right: 0.25 } },
  corner("Top left corner", -0.31, -0.31),
  corner("Top right corner", 0.31, -0.31),
  corner("Bottom left corner", -0.31, 0.31),
  corner("Bottom right corner", 0.31, 0.31),
];
export function layoutEdit(p: Project, c: Clip, layout: Layout, at: number): Edit {
  const a = p.assets.find((a) => a.id === c.asset_id);
  let scale = layout.transform.scale_x ?? 1;
  if (layout.name === "Fill frame" && a?.width && a.height) {
    const ratio = a.width / a.height / (p.settings.width / p.settings.height);
    scale = Math.max(ratio, 1 / ratio);
  }
  const { command } = propertyEdit(
    c,
    "transform",
    {
      x: 0,
      y: 0,
      rotation_deg: 0,
      ...layout.transform,
      scale_x: Math.sign(c.transform.scale_x || 1) * scale,
      scale_y: Math.sign(c.transform.scale_y || 1) * scale,
    },
    at,
  );
  return {
    type: "batch",
    label: layout.name,
    commands: [
      ...(command.type === "batch" ? (command.commands as Edit[]) : [command]),
      {
        type: "update_clip_crop",
        clip_id: c.id,
        crop: { left: 0, right: 0, top: 0, bottom: 0, ...layout.crop },
      },
    ],
  };
}

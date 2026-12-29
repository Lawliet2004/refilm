import { createLucideIcon } from "lucide-react";

// 24-unit drawings share Lucide's component contract. Editor-specific tools
// need to stay distinct down to a 16 px button at 1× display scale.
function mark(name: string, ...paths: string[]) {
  return createLucideIcon(
    name,
    paths.map((d, i) => ["path", { d, key: String(i) }]),
  );
}

export const MediaBin = mark("MediaBin", "M3 8h18v12H3z", "M6 4h12", "M10 12l4 2-4 2z");
export const AudioWave = mark("AudioWave", "M2 11v2m4-6v10m4-14v18m4-13v8m4-10v12m4-8v4");
export const Letter = mark("Letter", "M4 8V4h16v4M12 4v16M8 20h8");
export const CaptionBox = mark(
  "CaptionBox",
  "M4 5h16q2 0 2 2v10q0 2-2 2H4q-2 0-2-2V7q0-2 2-2Z",
  "M6 11h6m4 0h2M6 15h2m4 0h6",
);
export const Transition = mark("Transition", "M3 5h18v14H3z", "m9 19 6-14", "M3 5l7 7m11 7-7-7");
export const Effects = mark(
  "Effects",
  "M4 19h2c2 0 2.6-1 3-3l2.2-9c.45-2 1.4-3 3.3-3H17M6.5 10H14",
  "m14 14 6 6m0-6-6 6",
);
export const Grade = mark("Grade", "M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0Z", "M12 3v18m3.5-13V16m3.5-6v4");
export const CutAssist = mark("CutAssist", "M3 6h8L6 18H3ZM11 18l5-12h5l-5 12Z");
export const Insert = mark("Insert", "M3 12v8h7v-8H3Zm11 0v8h7v-8h-7ZM12 3v5M9 6l3 3 3-3");
export const ExportCut = mark("ExportCut", "M12 15V3m-5 5 5-5 5 5", "M4 14v6h16v-6");
export const AddMarker = mark("AddMarker", "M5 4h14v11l-7 6-7-6Z", "M12 7v7m-3.5-3.5h7");
export const SplitCut = mark("SplitCut", "M3 6h5v12H3zM16 6h5v12h-5z", "M12 2v20");
export const Snap = mark("Snap", "M4 4h5v9a3 3 0 0 0 6 0V4h5v9a8 8 0 0 1-16 0V4Z", "M4 8h5m6 0h5");
export const ScreenRatio = mark("ScreenRatio", "M2.5 5.5h19v13h-19z");
export const SafeArea = mark("SafeArea", "M8 3H3v5m13-5h5v5M3 16v5h5m8 0h5v-5", "M7 8h10v8H7z");
export const Layout = mark("Layout", "M3 4h18v16H3Z", "M3 15h18M8 4v11M16 4v11");
export const Sequence = mark("Sequence", "M3 5h18v14H3zM3 9h18M3 15h18M9 9v6");
export const VideoTrack = mark("VideoTrack", "M3 5h18v14H3z", "M9.5 9 15 12l-5.5 3Z");
export const PreviousCut = mark("PreviousCut", "M4 5v14M19 5l-10 7 10 7z");
export const NextCut = mark("NextCut", "M20 5v14M5 5l10 7-10 7z");
export const PreviousFrame = mark("PreviousFrame", "M16 5v14M11 6l-6 6 6 6");
export const NextFrame = mark("NextFrame", "M8 5v14M13 6l6 6-6 6");
export const LocalSave = mark(
  "LocalSave",
  "M20 12a8.5 8.5 0 1 1-17 0 8.5 8.5 0 0 1 17 0Z",
  "m8 12 2.5 2.5L15.5 9",
);
export const MarkIn = mark("MarkIn", "M14 4h-3v6l-3 2 3 2v6h3");
export const MarkOut = mark("MarkOut", "M10 4h3v6l3 2-3 2v6h-3");

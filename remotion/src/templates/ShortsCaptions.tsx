import React from "react";
import { AbsoluteFill, useCurrentFrame, useVideoConfig } from "remotion";

export interface WordTiming {
  word: string;
  start: number;
  end: number;
}

export interface CaptionSegment {
  start: number;
  end: number;
  text: string;
  words?: WordTiming[];
}

export interface ShortsCaptionsProps {
  captions: CaptionSegment[];
  accentColor?: string;
}

export const ShortsCaptions: React.FC<ShortsCaptionsProps> = ({
  captions,
  accentColor = "#f59e0b",
}) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const t = frame / fps;

  const active = captions.find((c) => t >= c.start && t <= c.end);
  if (!active) {
    return <AbsoluteFill style={{ backgroundColor: undefined }} />;
  }

  const words =
    active.words && active.words.length > 0
      ? active.words
      : active.text.split(/\s+/).map((w, i, arr) => {
          const span = (active.end - active.start) / Math.max(1, arr.length);
          return {
            word: w,
            start: active.start + i * span,
            end: active.start + (i + 1) * span,
          };
        });

  return (
    <AbsoluteFill
      style={{
        backgroundColor: undefined,
        justifyContent: "flex-end",
        alignItems: "center",
        paddingBottom: 380,
        paddingLeft: 72,
        paddingRight: 140,
      }}
    >
      <div
        style={{
          display: "flex",
          flexWrap: "wrap",
          justifyContent: "center",
          gap: "10px 14px",
          maxWidth: 860,
          maxHeight: 190,
          overflow: "hidden",
          padding: "18px 26px",
          borderRadius: 18,
          backgroundColor: "rgba(15, 23, 42, 0.78)",
          fontFamily: "Inter, system-ui, sans-serif",
          fontSize: 54,
          fontWeight: 800,
          lineHeight: 1.22,
          textAlign: "center",
        }}
      >
        {words.map((w, idx) => {
          const isActive = t >= w.start && t <= w.end;
          return (
            <span
              key={`${idx}-${w.word}`}
              style={{
                color: isActive ? "#0f172a" : "#f8fafc",
                backgroundColor: isActive ? accentColor : "transparent",
                padding: isActive ? "2px 10px" : "2px 4px",
                borderRadius: 10,
              }}
            >
              {w.word}
            </span>
          );
        })}
      </div>
    </AbsoluteFill>
  );
};

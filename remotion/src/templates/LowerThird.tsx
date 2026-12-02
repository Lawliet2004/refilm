import React from "react";
import { AbsoluteFill, interpolate, spring, useCurrentFrame, useVideoConfig } from "remotion";

export interface LowerThirdProps {
  title: string;
  subtitle: string;
  accentColor?: string;
}

export const LowerThird: React.FC<LowerThirdProps> = ({
  title,
  subtitle,
  accentColor = "#38bdf8",
}) => {
  const frame = useCurrentFrame();
  const { fps, durationInFrames } = useVideoConfig();

  const enter = spring({ frame, fps, config: { damping: 16, stiffness: 120 } });
  const exit = interpolate(
    frame,
    [Math.max(0, durationInFrames - 18), durationInFrames],
    [1, 0],
    { extrapolateLeft: "clamp", extrapolateRight: "clamp" }
  );
  const opacity = Math.min(enter, exit);
  const translateX = interpolate(enter, [0, 1], [-48, 0]);

  return (
    <AbsoluteFill
      style={{
        backgroundColor: undefined,
        justifyContent: "flex-end",
        alignItems: "flex-start",
        paddingLeft: 96,
        paddingBottom: 96,
      }}
    >
      <div
        style={{
          display: "flex",
          alignItems: "stretch",
          opacity,
          transform: `translateX(${translateX}px)`,
          backgroundColor: "rgba(15, 23, 42, 0.88)",
          borderRadius: 14,
          overflow: "hidden",
          fontFamily: "Inter, system-ui, sans-serif",
        }}
      >
        <div style={{ width: 10, backgroundColor: accentColor }} />
        <div style={{ padding: "20px 32px" }}>
          <div style={{ color: "#f8fafc", fontSize: 40, fontWeight: 700, lineHeight: 1.15 }}>
            {title}
          </div>
          <div style={{ color: "#cbd5e1", fontSize: 24, fontWeight: 500, marginTop: 6 }}>
            {subtitle}
          </div>
        </div>
      </div>
    </AbsoluteFill>
  );
};

import React from "react";
import { AbsoluteFill, interpolate, spring, useCurrentFrame, useVideoConfig } from "remotion";

export interface CalloutCardProps {
  label: string;
  body: string;
  accentColor?: string;
}

export const CalloutCard: React.FC<CalloutCardProps> = ({
  label,
  body,
  accentColor = "#10b981",
}) => {
  const frame = useCurrentFrame();
  const { fps, durationInFrames } = useVideoConfig();

  const enter = spring({ frame, fps, config: { damping: 18, stiffness: 130 } });
  const exit = interpolate(
    frame,
    [Math.max(0, durationInFrames - 15), durationInFrames],
    [1, 0],
    { extrapolateLeft: "clamp", extrapolateRight: "clamp" }
  );

  return (
    <AbsoluteFill
      style={{
        backgroundColor: undefined,
        justifyContent: "flex-start",
        alignItems: "center",
        paddingTop: 220,
        paddingLeft: 72,
        paddingRight: 72,
      }}
    >
      <div
        style={{
          opacity: Math.min(enter, exit),
          transform: `translateY(${interpolate(enter, [0, 1], [-24, 0])}px)`,
          maxWidth: 880,
          backgroundColor: "rgba(15, 23, 42, 0.90)",
          border: `3px solid ${accentColor}`,
          borderRadius: 18,
          padding: "24px 32px",
          fontFamily: "Inter, system-ui, sans-serif",
        }}
      >
        <div
          style={{
            color: accentColor,
            fontSize: 24,
            fontWeight: 800,
            letterSpacing: "0.08em",
            textTransform: "uppercase",
          }}
        >
          {label}
        </div>
        <div style={{ color: "#f8fafc", fontSize: 38, fontWeight: 600, marginTop: 10, lineHeight: 1.28 }}>
          {body}
        </div>
      </div>
    </AbsoluteFill>
  );
};

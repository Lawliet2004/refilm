import React from "react";
import { Composition } from "remotion";
import { ShortsCaptions, ShortsCaptionsProps } from "./templates/ShortsCaptions";
import { LowerThird, LowerThirdProps } from "./templates/LowerThird";
import { CalloutCard, CalloutCardProps } from "./templates/CalloutCard";

export const RemotionRoot: React.FC = () => {
  return (
    <>
      <Composition<ShortsCaptionsProps>
        id="ShortsCaptions"
        component={ShortsCaptions}
        durationInFrames={150}
        fps={30}
        width={1080}
        height={1920}
        defaultProps={{
          captions: [
            {
              start: 0.0,
              end: 2.5,
              text: "Local-first agentic video editing",
              words: [
                { word: "Local-first", start: 0.0, end: 0.7 },
                { word: "agentic", start: 0.7, end: 1.3 },
                { word: "video", start: 1.3, end: 1.8 },
                { word: "editing", start: 1.8, end: 2.5 },
              ],
            },
          ],
          accentColor: "#f59e0b",
        }}
      />
      <Composition<LowerThirdProps>
        id="LowerThird"
        component={LowerThird}
        durationInFrames={150}
        fps={30}
        width={1920}
        height={1080}
        defaultProps={{
          title: "ReFilm Engine",
          subtitle: "Non-Destructive Multi-Track MCP Editor",
          accentColor: "#38bdf8",
        }}
      />
      <Composition<CalloutCardProps>
        id="CalloutCard"
        component={CalloutCard}
        durationInFrames={120}
        fps={30}
        width={1080}
        height={1920}
        defaultProps={{
          label: "KEY INSIGHT",
          body: "Two-pass EBU R128 loudness normalization keeps dialogue consistent.",
          accentColor: "#10b981",
        }}
      />
    </>
  );
};

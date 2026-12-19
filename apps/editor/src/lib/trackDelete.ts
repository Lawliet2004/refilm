import type { Track } from "../types/api";

export type DeleteTrackCommand =
  | { type: "track.remove"; payload: { trackId: string } }
  | {
    type: "edit.batch";
    payload: {
      commands: [
        { type: "clip.batch"; payload: { action: "remove"; clipIds: string[]; includeAttached: true } },
        { type: "track.remove"; payload: { trackId: string } },
      ];
    };
  };

/** Build the command to remove an empty track directly or delete a track and its clips atomically. */
export function buildDeleteTrackCommand(track: Pick<Track, "id" | "clips">): DeleteTrackCommand {
  if (track.clips.length === 0) {
    return { type: "track.remove", payload: { trackId: track.id } };
  }
  return {
    type: "edit.batch",
    payload: {
      commands: [
        {
          type: "clip.batch",
          payload: {
            action: "remove",
            clipIds: track.clips.map((clip) => clip.id),
            includeAttached: true,
          },
        },
        {
          type: "track.remove",
          payload: { trackId: track.id },
        },
      ],
    },
  };
}

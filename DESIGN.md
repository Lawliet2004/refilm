---
name: ReFilm Studio
description: A compact editing workspace that keeps footage, time and the current selection easy to read.
colors:
  primary: "#1473e6"
  on-primary: "#fff"
  primary-hover: "#2a86f3"
  accent: "#58a6ff"
  tint: "#1d3f66"
  mint: "#5fd0a8"
  error: "#ff8f8f"
  destructive: "#bd353f"
  destructive-hover: "#a42b35"
  status-warn: "#ffca7e"
  base: "#0e0e0e"
  panel: "#1e1e1e"
  bar: "#262626"
  focus: "#3d8fea"
  playhead: "#4ba3ff"
  raised: "#2b2b2b"
  input: "#151515"
  hover: "#383838"
  stroke: "#111"
  border: "#484848"
  text: "#ededed"
  sub: "#c4c4c4"
  muted: "#9a9a9a"
  light-primary: "#1268d3"
  light-accent: "#0b57b0"
  light-tint: "#cfe2fa"
  light-mint: "#12694f"
  light-error: "#ad252d"
  light-status-warn: "#7d4a08"
  light-base: "#b9b9b9"
  light-panel: "#f0f0f0"
  light-raised: "#fff"
  light-input: "#fff"
  light-hover: "#d2d2d2"
  light-stroke: "#c4c4c4"
  light-border: "#aaa"
  light-text: "#1f1f1f"
  light-sub: "#434343"
  light-muted: "#5c5c5c"
  video: "#4766a9"
  title: "#80559c"
  audio: "#22705c"
  waveform: "#a5ecd2"
  clip-selection: "#fff"
  duration: "#090b0ed9"
  white: "#fff"
typography:
  headline:
    fontFamily: '"Inter Variable", Inter, system-ui, sans-serif'
    fontSize: "14px"
    fontWeight: 600
    lineHeight: 1.4
    letterSpacing: "-0.015em"
  title:
    fontFamily: '"Inter Variable", Inter, system-ui, sans-serif'
    fontSize: "13px"
    fontWeight: 590
    lineHeight: 1.4
    letterSpacing: "-0.01em"
  section:
    fontFamily: '"Inter Variable", Inter, system-ui, sans-serif'
    fontSize: "12px"
    fontWeight: 570
    lineHeight: 1.4
    letterSpacing: "-0.006em"
  body:
    fontFamily: '"Inter Variable", Inter, system-ui, sans-serif'
    fontSize: "12px"
    fontWeight: 450
    lineHeight: 1.4
    letterSpacing: "-0.006em"
  action:
    fontFamily: '"Inter Variable", Inter, system-ui, sans-serif'
    fontSize: "12px"
    fontWeight: 560
    lineHeight: 1.1
    letterSpacing: "-0.006em"
  primary-action:
    fontFamily: '"Inter Variable", Inter, system-ui, sans-serif'
    fontSize: "12px"
    fontWeight: 610
    lineHeight: 1.1
    letterSpacing: "-0.006em"
  label:
    fontFamily: '"Inter Variable", Inter, system-ui, sans-serif'
    fontSize: "12px"
    fontWeight: 450
    lineHeight: 1.4
    letterSpacing: "-0.006em"
  clip-label:
    fontFamily: '"Inter Variable", Inter, system-ui, sans-serif'
    fontSize: "11px"
    fontWeight: 500
    lineHeight: 1.15
    letterSpacing: "-0.006em"
  time:
    fontFamily: '"JetBrains Mono Variable", "SFMono-Regular", monospace'
    fontSize: "11.5px"
    fontWeight: 400
    letterSpacing: "-0.03em"
  ruler:
    fontFamily: '"JetBrains Mono Variable", "SFMono-Regular", monospace'
    fontSize: "10.5px"
    fontWeight: 400
    letterSpacing: "-0.03em"
rounded:
  tag: "2px"
  control: "3px"
  menu: "4px"
  dialog: "6px"
  pill: "999px"
spacing:
  gap: "4px"
  sp-2: "8px"
  pad: "12px"
  dialog-pad: "18px"
components:
  button-primary:
    backgroundColor: "{colors.primary}"
    textColor: "{colors.on-primary}"
    typography: "{typography.primary-action}"
    rounded: "{rounded.control}"
    height: "28px"
    padding: "0 12px"
  button-primary-hover:
    backgroundColor: "{colors.primary-hover}"
    textColor: "{colors.on-primary}"
  button-secondary:
    backgroundColor: "{colors.hover}"
    textColor: "{colors.text}"
    typography: "{typography.action}"
    rounded: "{rounded.control}"
    height: "28px"
    padding: "0 12px"
  button-destructive:
    backgroundColor: "{colors.destructive}"
    textColor: "{colors.white}"
    typography: "{typography.action}"
    rounded: "{rounded.control}"
    height: "28px"
    padding: "0 12px"
  button-icon:
    textColor: "{colors.sub}"
    rounded: "{rounded.control}"
    size: "26px"
  button-icon-active:
    backgroundColor: "{colors.tint}"
    textColor: "{colors.accent}"
  tool-active:
    backgroundColor: "{colors.primary}"
    textColor: "{colors.white}"
    size: "26px"
  panel-tabs:
    backgroundColor: "{colors.bar}"
    textColor: "{colors.muted}"
    height: "28px"
  panel-tab-active:
    backgroundColor: "{colors.panel}"
    textColor: "{colors.text}"
  value:
    textColor: "{colors.accent}"
    height: "22px"
  search:
    backgroundColor: "{colors.input}"
    textColor: "{colors.text}"
    rounded: "{rounded.control}"
    height: "24px"
    padding: "0 8px"
  menu-item:
    textColor: "{colors.text}"
    height: "24px"
  menu-item-highlighted:
    backgroundColor: "{colors.primary}"
    textColor: "{colors.white}"
  clip-label:
    typography: "{typography.clip-label}"
    height: "17px"
    padding: "0 5px"
  dialog:
    backgroundColor: "{colors.panel}"
    textColor: "{colors.text}"
    rounded: "{rounded.dialog}"
    width: "min(465px, 96vw)"
---
# Design System: ReFilm Studio

## Overview

ReFilm Studio follows the working conventions of professional editors such as Premiere Pro and Filmora: two monitors above a timeline, tabbed panels, a tool strip and task workspaces. An editor who knows those applications should find the same work in the same place. The marks, icons and names are ReFilm's own.

The interface stays quiet around the picture. Neutral gray keeps the surroundings from shifting how color is judged. Blue identifies the current edit.

**Key characteristics:**

- Flat, square-edged gray panels with a narrow gutter.
- Dense rows and small type, with stable digits for time and measurements.
- Recognizable frames, waveforms and title strips at every zoom level.
- A monochrome cut R and one set of compact editing icons.

## Layout

One 36px bar holds the menus, the workspaces and Export. Below it:

| Area | Panels |
| :--- | :--- |
| Upper left | Source, Effect Controls, Audio Mixer, Scopes |
| Upper right | Program monitor. Color and Audio workspaces dock clip controls beside it |
| Lower left | Project, Effects, Audio, Text, Captions |
| Lower right | Tool strip, timeline, output meters |

A 22px status bar explains the current tool and shows whether an agent is connected.

**Workspaces** change which panels are in front. They never change the project. Gutters double as resize handles, and a double-click resets one.

**The Focus Rule.** Outline the panel in use with focus blue. Draw the outline over the content so nothing moves.

Below 1240px the menus fold into one button. Below 960px the two left-hand groups open over the monitor. Below 760px the timeline keeps its essential track controls. Monitors respond to their own width, so resizing a panel has the same effect as resizing the window.

## Colors

Dark is the default. The light theme changes the surrounding controls. The picture area and clip colors stay the same.

- **Action blue** fills Export, the current tool, the highlighted menu item and the main choice in a dialog.
- **Accent blue** marks editable values, timecode, the current tab and keyboard focus.
- **Mint** marks audio, success and a connected agent. **Amber** signals a warning and the `fx` badge. **Coral** identifies errors and offline media.
- Clips are **blue** for video, **green** for audio and **purple** for titles. A label color replaces the default for one clip.

**The Selection Rule.** Keep a clip's frames and waveform visible when selected. Lighten its label, draw a white inset edge and expose the trim handles. The light theme adds a dark edge outside the white one.

## Typography

Inter Variable carries the interface. JetBrains Mono Variable carries timecode, ruler marks and technical values. Both ship with the app.

**The Timecode Rule.** Use fixed-width digits for changing values so the surrounding controls stay still during playback.

## Components

**Handles on the picture.** A mask draws a white outline with a dark halo, so it reads on any shot. Its handles are action blue with a white edge and move, turn or resize it. They hide during playback.

**Camera strip.** Cameras sit under the picture while a multicam clip is at the playhead. Each shows its number and name, and the one in use has the accent outline.

### Values

Numbers in Effect Controls are blue. Drag one sideways to change it, hold Shift for larger steps, or click to type. The picture updates during the drag and the edit commits once, as one undo step. Rows without a keyframe button keep its space, so columns line up.

### Menus

Menu bar and context menus share one row style. Checked items show their state on the right and shortcuts follow the label. Moving to a neighbouring menu while one is open switches to it. An item whose result is not obvious from its name carries one short note below it.

### Media and timeline

A widescreen poster carries a duration in its lower corner and a filename below. Clicking opens it in the Source monitor. Hover reveals the add action.

Track headers hold the lock, a target button with the track name, sync lock, and visibility or mute and solo. Clips under 26px wide drop their label, frames and waveform, which keeps long sequences readable and fast.

### Agents

External agents work through MCP, in the same window and history as the editor. The status bar names the connected agent. **Agent control** holds the connection command, the approval mode, the tool list and recent activity. A proposed edit adds Review edits to the top bar and a floating strip with Before, After, Dismiss and Apply edit.

## Elevation & Motion

Docked panels stay flat. Reserve the broad shadow for menus, dialogs, overlaid panels and notifications. Dialogs enter with a short fade (180ms) and buttons change color over 140ms. The reduced-motion preference removes both.

## Performance

Speed is part of the design. Hold these when changing the interface:

- Playback, meters and timecode write to the page directly. They do not render React.
- Clips are memoized. Scrolling moves one layer per track.
- The program monitor composes each sequence frame once while playing.
- Dialogs load after the editor is ready.

## Do's and Don'ts

- **Do** use the same source frames in the project panel and timeline.
- **Do** show the state of a proposed edit with a label and a visible action.
- **Don't** give optional assistance or agents a permanent column in the workspace.
- **Don't** use sparkles, wands or mascots to identify AI tools.
- **Don't** hide a selected clip's frames or waveform behind a solid highlight.
- **Don't** copy another product's logo, icons or trademarked panel names.

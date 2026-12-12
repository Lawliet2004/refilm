---
name: ReFilm Studio
description: A compact editing workspace that keeps footage, time and the current selection easy to read.
colors:
  primary: "#74adff"
  on-primary: "#091627"
  primary-hover: "#94c3ff"
  accent: "#85b9ff"
  tint: "#253a55"
  mint: "#69cbb8"
  error: "#ff9396"
  destructive: "#bd353f"
  destructive-hover: "#a42b35"
  status-warn: "#ffca7e"
  base: "#101114"
  panel: "#1b1d21"
  raised: "#23262b"
  input: "#292c32"
  hover: "#30343b"
  stroke: "#303339"
  border: "#42464f"
  text: "#f2f4f7"
  sub: "#c2c6ce"
  muted: "#9da4b0"
  light-primary: "#87baff"
  light-accent: "#145bb7"
  light-tint: "#dceafa"
  light-mint: "#198169"
  light-error: "#ad252d"
  light-status-warn: "#8b530c"
  light-base: "#dedfe4"
  light-panel: "#f8f9fa"
  light-raised: "#fff"
  light-input: "#e9edf2"
  light-hover: "#e1e1ea"
  light-stroke: "#dddde4"
  light-border: "#c4c4cc"
  light-text: "#23232c"
  light-sub: "#50505e"
  light-muted: "#63636e"
  video: "#3b506d"
  title: "#53456f"
  audio: "#194c45"
  audio-text: "#cef8ec"
  waveform: "#6bc7af"
  audio-alt: "#25465f"
  waveform-alt: "#82b9e1"
  clip-selection: "#bcdcff"
  duration: "#090b0ed9"
  white: "#fff"
typography:
  headline:
    fontFamily: '"Inter Variable", Inter, system-ui, sans-serif'
    fontSize: "16px"
    fontWeight: 600
    lineHeight: 1.4
    letterSpacing: "-0.022em"
  title:
    fontFamily: '"Inter Variable", Inter, system-ui, sans-serif'
    fontSize: "14px"
    fontWeight: 610
    lineHeight: 1.4
    letterSpacing: "-0.024em"
  section:
    fontFamily: '"Inter Variable", Inter, system-ui, sans-serif'
    fontSize: "13px"
    fontWeight: 585
    lineHeight: 1.4
    letterSpacing: "-0.006em"
  body:
    fontFamily: '"Inter Variable", Inter, system-ui, sans-serif'
    fontSize: "13px"
    fontWeight: 450
    lineHeight: 1.4
    letterSpacing: "-0.006em"
  action:
    fontFamily: '"Inter Variable", Inter, system-ui, sans-serif'
    fontSize: "13px"
    fontWeight: 560
    lineHeight: 1.1
    letterSpacing: "-0.006em"
  primary-action:
    fontFamily: '"Inter Variable", Inter, system-ui, sans-serif'
    fontSize: "13px"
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
    fontWeight: 515
    lineHeight: 1.15
    letterSpacing: "-0.006em"
  time:
    fontFamily: '"JetBrains Mono Variable", "SFMono-Regular", monospace'
    fontSize: "11.5px"
    fontWeight: 400
    letterSpacing: "-0.03em"
  ruler:
    fontFamily: '"JetBrains Mono Variable", "SFMono-Regular", monospace'
    fontSize: "11px"
    fontWeight: 400
    letterSpacing: "-0.035em"
rounded:
  tag: "3px"
  sm: "4px"
  control: "5px"
  md: "6px"
  menu: "7px"
  dialog: "10px"
  pill: "999px"
spacing:
  sp-1: "4px"
  gap: "5px"
  sp-2: "8px"
  sp-3: "12px"
  pad: "15px"
  sp-4: "16px"
  sp-5: "20px"
  dialog-pad: "22px"
components:
  button-primary:
    backgroundColor: "{colors.primary}"
    textColor: "{colors.on-primary}"
    typography: "{typography.primary-action}"
    rounded: "{rounded.control}"
    height: "33px"
    padding: "0 13px"
  button-primary-hover:
    backgroundColor: "{colors.primary-hover}"
    textColor: "{colors.on-primary}"
  button-secondary:
    backgroundColor: "{colors.hover}"
    textColor: "{colors.text}"
    typography: "{typography.action}"
    rounded: "{rounded.control}"
    height: "33px"
    padding: "0 13px"
  button-secondary-hover:
    backgroundColor: "{colors.border}"
  button-ghost:
    textColor: "{colors.sub}"
    typography: "{typography.action}"
    rounded: "{rounded.control}"
    height: "33px"
    padding: "0 13px"
  button-ghost-hover:
    backgroundColor: "{colors.hover}"
    textColor: "{colors.text}"
  button-destructive:
    backgroundColor: "{colors.destructive}"
    textColor: "{colors.white}"
    typography: "{typography.action}"
    rounded: "{rounded.control}"
    height: "33px"
    padding: "0 13px"
  button-destructive-hover:
    backgroundColor: "{colors.destructive-hover}"
    textColor: "{colors.white}"
  button-assist:
    backgroundColor: "{colors.panel}"
    textColor: "{colors.text}"
    rounded: "{rounded.control}"
    height: "33px"
    padding: "0 13px"
  button-assist-pending:
    backgroundColor: "{colors.tint}"
  button-icon:
    textColor: "{colors.sub}"
    rounded: "{rounded.control}"
    size: "32px"
  button-icon-active:
    backgroundColor: "{colors.tint}"
    textColor: "{colors.accent}"
  search:
    backgroundColor: "{colors.input}"
    textColor: "{colors.text}"
    typography: "{typography.label}"
    rounded: "{rounded.control}"
    height: "31px"
    padding: "0 10px"
  inspector-tabs:
    backgroundColor: "{colors.panel}"
    textColor: "{colors.muted}"
    height: "47px"
    padding: "0 9px 0 15px"
  inspector-tab-active:
    textColor: "{colors.accent}"
  asset-poster:
    backgroundColor: "{colors.raised}"
    textColor: "{colors.white}"
    rounded: "{rounded.control}"
  duration-tag:
    backgroundColor: "{colors.duration}"
    textColor: "{colors.white}"
    rounded: "{rounded.tag}"
    padding: "1px 4px"
  encoder-badge:
    backgroundColor: "{colors.raised}"
    textColor: "{colors.sub}"
    rounded: "{rounded.pill}"
    padding: "2px 8px"
  audio-clip:
    backgroundColor: "{colors.audio}"
    textColor: "{colors.audio-text}"
    rounded: "{rounded.sm}"
  clip-label:
    typography: "{typography.clip-label}"
    height: "20px"
    padding: "0 9px"
  dialog:
    backgroundColor: "{colors.panel}"
    textColor: "{colors.text}"
    rounded: "{rounded.dialog}"
    width: "min(465px, 96vw)"
---
# Design System: ReFilm Studio

## Overview

**Creative North Star: "The Screening Room"**

ReFilm borrows the order of a record library. Each shot has a cover, a name and a duration. The same footage appears in the monitor and along the cut, so an editor can follow a shot by sight.

The workspace stays quiet around the picture. Small changes in tone separate tools, fields and panels. Blue identifies the current edit. The editor can call up assistance, compare a proposed change with the original and return to the same workspace.

**Key Characteristics:**

- Flat graphite panels around a dark picture area.
- Compact type with stable digits for time and measurements.
- Recognizable frames, waveforms and title strips at every stage of a cut.
- A monochrome cut R and a common set of compact editing icons.

## Colors

Dark is the default. The light theme changes the surrounding controls while the picture area and clip colors stay dark.

### Primary

- **Action blue** fills Export and the main confirmation in a dialog. Deep ink keeps the label readable across themes.
- **Focus blue** marks the current time, keyboard focus, range boundaries and selected tabs. Pair it with blue tint for a persistent tool selection.

### Secondary

- **Mint** marks audio previews, snapping and successful completion. In the timeline, a green waveform sits on deep teal. An adjacent audio lane uses a cooler blue pair.
- **Slate blue** carries video labels above the frames. **Plum** identifies titles and captions.

### Tertiary

- **Amber** signals a warning. **Coral** identifies errors, offline media and destructive menu items. A deeper red marks the final Remove button and darkens on hover.

### Neutral

- **Graphite** separates the workspace into the base, panels, raised surfaces and fields. Hover lightens a control in the dark theme. Fine strokes divide groups, while stronger borders frame floating surfaces.
- **Chalk** carries primary labels. Secondary text names properties and files. Muted text carries units, shortcuts and ruler marks.

**The Selection Rule.** Keep a clip’s media type visible when selected. Draw a pale inset edge around the content and expose the trim handles.

## Typography

Inter Variable carries the interface. JetBrains Mono Variable carries timecode, ruler marks and technical values. Both ship with the app.

### Hierarchy

- **Headline** names a dialog. **Title** names a panel. **Section** gives a property group more weight at the body size.
- **Body** sets the shared reading rhythm. Explanatory paragraphs use looser leading (1.52), rising slightly in dialogs (1.55).
- **Action** gives buttons a firmer label. **Primary action** adds weight to the main choice.
- **Label** identifies an inspector property or search field. **Clip label** fits the strip above a waveform or filmstrip.

**The Timecode Rule.** Use fixed-width digits for changing values so the surrounding controls stay still during playback and scrubbing.

## Layout

The desktop workspace fills the window. Panels scroll independently and share a header height. Narrow gutters double as resize handles. The monitor takes the remaining width between the library and inspector. The timeline spans the window and initially takes about 37% of its height, bounded between 265px and 425px.

The library starts with two columns. Its content area gains a third column at 390px and tightens spacing at 245px or less. A monitor at 600px or less hides cut jumps. At 470px or less it also drops the total time and volume slider. These changes follow the panel width, so resizing the workspace has the same effect as resizing the window.

At window widths up to 960px, the side panels open over the monitor from a compact dock. At 720px or less, the menu replaces the wordmark and AI Assist keeps its icon. Short windows reduce header and transport heights. Keep the ruler and track headers aligned as the available space changes.

## Elevation & Depth

Panel tone and narrow gutters separate the permanent tools. A soft shadow (0 16px 46px rgb(0 0 0 / 40%)) lifts menus, dialogs, overlaid panels, review controls and notifications. Tooltips cast a shorter shadow (0 5px 18px #0005). Small shadows keep marks legible over footage.

**The Overlay Rule.** Reserve broad shadows for surfaces that cover other controls. Keep docked panels flat.

## Shapes

Clip edges and track beds have small corners. Controls, thumbnails and panels share a slightly softer radius. Dialogs have the roundest corners among the main containers. Encoder badges use fully rounded ends. Crop filmstrip cells flush against one another inside the clip.

Draw tools on a 24-unit grid with round caps and joins. Use a consistent stroke at each rendered size. The paired solid cuts identify AI Assist.

## Components

### Buttons

The primary action has a blue fill and dark text. Secondary actions use a neutral fill. Cancel starts transparent. On hover, each gains a lighter surface in the dark theme. Pressing a button dims it briefly. Disabled buttons reduce opacity to 38%. Keyboard focus draws a blue outline (2px) outside the control with an equal offset.

AI Assist uses a thin border and a neutral surface. A pending edit changes the label to Review edits and adds blue emphasis. In preview, a floating strip groups Before, After, Dismiss and Apply edit.

### Fields

The search icon and input share a single inset field. Focus outlines the group (1px). Numeric fields keep their unit beside the value. Standard text inputs and selects use a transparent border that becomes visible on hover.

### Navigation

The library rail stacks a tool icon over its name. Selected tools use a tinted tile. Inspector tabs use a short underline (2px) and a stronger blue label. Their names follow the selected clip’s available properties.

### Media and timeline

A widescreen poster (16:9) carries a duration in its lower corner and a filename below. Hover or keyboard focus reveals the add action. Skimming changes the frame under the pointer without moving the sequence playhead.

The clip label sits above a continuous filmstrip or waveform. Title text sits within the plum strip. A white playhead crosses the ruler and lanes in the dark theme. In the light theme it turns blue. A thinner mint guide marks a snap.

### Dialogs and feedback

Keep headers and actions in place while the dialog body scrolls. Dialogs enter with a short fade and slight scale change (180ms). Buttons change color over 140ms. The reduced-motion preference removes transitions and animations.

## Do's and Don'ts

### Do

- **Do** use the same source frames in the media library and timeline.
- **Do** keep changing time values aligned and readable while the cut plays.
- **Do** show the state of a proposed edit with a label and a visible action.

### Don't

- **Don't** give optional assistance a permanent column in the editing workspace.
- **Don't** use sparkles, wands or mascots to identify AI tools.
- **Don't** hide a selected clip’s frames or waveform behind a solid highlight.

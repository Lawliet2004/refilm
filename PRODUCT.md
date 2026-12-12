# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users

ReFilm Studio is for people editing video by hand, including beginners, and people who want to delegate part or all of a cut to a connected AI tool.

## Product purpose

Make a playable, editable film from local media. Preserve manual control and keep AI out of the way until the editor wants help. Reduce the amount of context a model needs to read and the number of interactions it takes to finish an edit.

## Operating context

The existing studio runs in a Tauri desktop window using React, TypeScript and a local Rust engine. The same UI runs in a browser during development. The native project, CLI and MCP server share a timeline. The separate Python workspace is a related tool.

## Capabilities and constraints

- The user wants coordinated, refined icons and a professional, restrained appearance with no playful AI motifs.
- Manual editing, AI collaboration and automated editing must coexist. The user called out the permanent AI side panel as a problem.
- Antigravity, Codex and Claude Code are relevant client integrations. Treat generated footage like any other editable media.
- The user confirmed preview and approval before external edits land. Automatic mode is optional.
- Inferred priority is the desktop studio in `nle/app`, where the agent panel and recent work live.
- Provider accounts, payment and credentials are outside the project document.

## Product principles

1. Keep the cut and its playback easy to see.
2. Make ordinary edits direct, predictable and undoable.
3. Keep local actions independent of AI availability.
4. Report actual connection and job state.

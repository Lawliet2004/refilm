# ReFilm Remotion Overlay Templates

React 19 + Remotion 4 transparent motion graphic and caption compositions rendered with alpha channels for non-destructive compositing onto upper timeline tracks.

## Included Compositions (`src/Root.tsx`)

| Composition ID | Aspect / Resolution | FPS | Purpose |
| :--- | :--- | :---: | :--- |
| **`ShortsCaptions`** | 9:16 (`1080×1920`) | 30 | Mobile-safe 2-line word-highlighted captions for Shorts / Reels / TikTok (`src/templates/ShortsCaptions.tsx`) |
| **`LowerThird`** | 16:9 (`1920×1080`) | 30 | Editorial speaker/title lower-third overlay (`src/templates/LowerThird.tsx`) |
| **`CalloutCard`** | 9:16 (`1080×1920`) | 30 | Animated key-insight callout card (`src/templates/CalloutCard.tsx`) |

## Setup & Usage

```bash
cd remotion
npm install

# Launch interactive Remotion Studio preview
npm run studio

# Render transparent ProRes 4444 alpha (.mov, yuva444p10le)
npm run render:prores

# Render transparent VP9 alpha (.webm, yuva420p)
npm run render:vp9
```

## Integration with ReFilm MCP

The Python `remotion_render_overlay` MCP tool invokes Remotion when `remotion/node_modules` is installed and transparently falls back to deterministic RGBA ProRes 4444 / VP9 alpha rendering when Node dependencies are not installed.

# NEON DRIFT: NIGHT RUN

Arcade 3D open-city driving & drift game built with pure Vanilla ES Modules and Three.js (`0.170.0` via `importmap`), with procedural Web Audio, AI traffic/police, missions, and touch controls. Zero bundler, zero backend.

## Run Locally

Serve the repository root with any static HTTP server (required for ES modules):

```bash
python3 -m http.server 8080
```

Then open `http://localhost:8080`.

## Controls

| Action                       | Keyboard               |
| ---------------------------- | ---------------------- |
| Accelerate / Brake & Reverse | `W` / `S` or `↑` / `↓` |
| Steer                        | `A` / `D` or `←` / `→` |
| Handbrake / Drift            | `Space`                |
| Nitro Boost                  | `Shift`                |
| Camera                       | `C`                    |
| Reset Car                    | `R`                    |
| Missions                     | `N` or `Tab`           |
| Cycle Time of Day            | `T`                    |
| Interact / Confirm           | `E` or `Enter`         |
| Pause                        | `Esc` or `P`           |
| Mute Audio                   | `M`                    |

On touch devices, on-screen virtual driving controls are available automatically.

## Deploy (Netlify)

Generate the `dist/` folder (containing only runtime assets: `index.html`, `src/`, `styles/`, `_headers`) before uploading via Netlify Drop or CLI:

```bash
./scripts/build-dist.sh
```

The same script is configured in [`netlify.toml`](./netlify.toml) for Git-connected deploys.

## Architecture

See [`ARCHITECTURE.md`](./ARCHITECTURE.md) for module boundaries, coordinate conventions, and engine contracts.

# NEON DRIFT: NIGHT RUN — Architecture

> Zero build step. Pure Vanilla JS (ES Modules) + Three.js `0.170.0` via CDN `importmap`. Target: **60 FPS** in modern desktop and mobile browsers.

---

## 1. File Structure

```text
./
├── index.html                        # Entrypoint, Three.js importmap, fonts, root containers
├── _headers                          # Netlify HTTP security headers (CSP, X-Frame-Options, etc.)
├── netlify.toml                      # Netlify staging config (runs scripts/build-dist.sh -> dist/)
├── scripts/
│   └── build-dist.sh                 # Stages runtime files into dist/ for Netlify Drop / CI
├── ARCHITECTURE.md                   # This architecture reference
├── README.md                         # Quickstart, controls, and deployment guide
├── styles/
│   └── main.css                      # Neon Dusk glassmorphism HUD, menus & touch controls CSS
└── src/
    ├── main.js                       # Application bootstrap, state machine & system wiring
    ├── engine/                       # Core engine systems
    │   ├── eventBus.js               # Pub/Sub event bus
    │   ├── state.js                  # GameState, localStorage sanitization, CITY_CONFIG, CAR_SPECS, TIME_MODES
    │   ├── input.js                  # Keyboard + virtual touch input manager
    │   ├── audio.js                  # 100% procedural Web Audio API synthesizer
    │   └── gameLoop.js               # Clamped rAF loop + smoothed FPS
    ├── world/                        # 3D environment & VFX
    │   ├── sceneSetup.js             # Renderer, dynamic Day/Sunset/Night sky, lighting, bloom & context lifecycle
    │   ├── cityBuilder.js            # Procedural city, roads, colliders, road graph & disposal
    │   ├── particles.js              # Drift smoke, nitro flames, sparks, ambient neon rain
    │   ├── skidMarks.js              # Pooled InstancedMesh tyre skid marks (ring buffer, oldest overwritten)
    │   └── pedestrians.js            # Instanced sidewalk pedestrians, crosswalks & vehicle avoidance
    ├── vehicles/                     # Cars, physics, AI traffic/police, camera
    │   ├── carModels.js              # Procedural low-poly car rigs (6 player + traffic + 3 police types)
    │   ├── playerVehicle.js          # Arcade-drift physics, nitro, collisions, visual wheel/light rig
    │   ├── aiTraffic.js              # Civilian road-graph traffic + Most Wanted pursuit patrols
    │   ├── roadblocks.js             # Police roadblocks, barriers & heat 3+ spike strips
    │   ├── ai/
    │   │   ├── heatSystem.js         # Most Wanted heat (0-5), cooldown/evade & bust state machine
    │   │   └── roadGraph.js          # Road network graph, LOS & steering math helpers
    │   └── cameraController.js       # Smooth chase / hood / cinematic / garage camera + FOV + shake
    ├── missions/                     # Open-city progressive missions (10 contracts: delivery/checkpoint/pickup/escape/drift/gauntlet)
    │   └── missionManager.js         # Mission definitions, preferredTime, 3D beacons, state & scoring
    └── ui/                           # Glassmorphism HUD, minimap, touch controls & menus
        ├── hud.js                    # Speedometer, nitro, drift combo, heat HUD, 2D minimap & mobile touch controls
        └── menus.js                  # Title, Filterable Missions, Showroom Garage + Paint Shop, Pause, Result & Busted overlays
```

### Import Rules

- Always import Three.js as `import * as THREE from 'three';`.
- Three.js addons (if needed, e.g., `EffectComposer`, `UnrealBloomPass`) use `import { ... } from 'three/addons/...'`.
- All local ES module imports **must** include the `.js` extension and use relative paths (e.g., `../engine/state.js`).
- No npm packages, no TypeScript, no JSX, no bundler assumptions.

---

## 2. Coordinate System, Units & City Geometry

Three.js standard right-handed **Y-up** coordinate system (`1 unit ≈ 1 meter`):

| Axis / Property                      | Convention                                                                                        |
| ------------------------------------ | ------------------------------------------------------------------------------------------------- |
| **`+Y`**                             | Up. Road surface is `y = 0`. Sidewalk top is `y = 0.16`. Building bases sit at `y = 0.16`.        |
| **Vehicle Local Forward**            | **`-Z`** (standard Three.js). Local `+X` = right, local `+Y` = up.                                |
| **Vehicle `heading` (yaw, radians)** | `heading = 0` faces `-Z`. `mesh.rotation.y = heading`.                                            |
| **Forward unit vector**              | `fx = -Math.sin(heading)`, `fz = -Math.cos(heading)`                                              |
| **Right unit vector**                | `rx = Math.cos(heading)`, `rz = -Math.sin(heading)`                                               |
| **Steering sign**                    | `steer > 0` turns **left** (increases `heading`, CCW from top-down); `steer < 0` turns **right**. |

### City Grid Constants (`CITY_CONFIG` in `src/engine/state.js`)

All modules **must** import `CITY_CONFIG` from `../engine/state.js` instead of hardcoding dimensions:

```js
export const CITY_CONFIG = {
  GRID_COUNT: 6, // 6 x 6 city blocks -> 7 x 7 road intersections
  BLOCK_SIZE: 44, // Each block footprint: 44m x 44m
  ROAD_WIDTH: 16, // Road width: 16m (2 lanes x 6m + 2m shoulder margins)
  CELL_SIZE: 60, // BLOCK_SIZE + ROAD_WIDTH
  WORLD_HALF_SIZE: 188, // Outer boundary walls at x = ±188, z = ±188
  SIDEWALK_HEIGHT: 0.16,
  LANE_OFFSET: 3.4, // Center of right-hand lane from road centerline
  SPAWN_POINT: { x: 0, y: 0, z: 60, heading: 0 },
  PALETTE: {
    sky: 0x070b18,
    fog: 0x090f24,
    asphalt: 0x101628,
    sidewalk: 0x19223a,
    cyan: 0x00f0ff,
    magenta: 0xff2a85,
    amber: 0xffb800,
    lime: 0x39ff14,
    purple: 0x9b4dff,
    policeRed: 0xff1e42,
    policeBlue: 0x1e90ff,
  },
};
```

#### Exact Grid Math

- **Road centerlines** (`i = 0..6`): `coord(i) = (i - 3) * 60` → `[-180, -120, -60, 0, 60, 120, 180]`.
- **Block centers** (`b = 0..5`): `center(b) = (b - 2.5) * 60` → `[-150, -90, -30, 30, 90, 150]`.
- **Block AABB**: `[centerX - 22, centerX + 22]` × `[centerZ - 22, centerZ + 22]`.
- **Intersection IDs**: `node_${ix}_${iz}` for `ix ∈ [0..6]`, `iz ∈ [0..6]`.

---

## 3. Module API Contracts

### 3.1 `src/world/sceneSetup.js` (`world_3d_artist`)

```js
export function createSceneContext(canvas, options = {})
```

- **Params**: `canvas: HTMLCanvasElement`, `options: { quality?: 'high' | 'medium' }`.
- **Returns**:
  ```js
  {
    renderer,         // THREE.WebGLRenderer (antialias, toneMapping ACESFilmic, pixelRatio capped <= 2)
    scene,            // THREE.Scene (dark dusk sky dome/gradient + FogExp2)
    camera,           // THREE.PerspectiveCamera (fov 62, near 0.3, far 450)
    lights,           // { ambient, hemi, dirLight }
    setQuality(q),    // 'high' | 'medium' — adjusts pixelRatio / shadows / bloom
    render(dt),       // Renders frame (supports optional bloom or direct renderer.render)
    resize(),         // Updates renderer size & camera aspect on window resize
    dispose(),        // Cleans up listeners & GPU resources
  }
  ```

### 3.2 `src/world/cityBuilder.js` (`world_3d_artist`)

```js
export function buildCity(scene)
```

- **Params**: `scene: THREE.Scene`.
- **Returns**:
  ```js
  {
    colliders,          // Array<{ minX, maxX, minZ, maxZ, type: 'block'|'wall' }>
    roadNodes,          // Map<string, { id, ix, iz, x, z, neighbors: string[] }>
    roadIntersections,  // Array<{ id, ix, iz, x, z, neighbors: string[] }>
    spawnPoint,         // { x, y, z, heading } (matches CITY_CONFIG.SPAWN_POINT)
    mapBounds,          // { minX: -188, maxX: 188, minZ: -188, maxZ: 188, halfSize: 188 }
    blocks,             // Array<{ minX, maxX, minZ, maxZ, centerX, centerZ, district: string }>
    getCollision(x, z, radius),
    // Returns null if clear, or:
    // { hit: true, normalX, normalZ, penetration, pushX, pushZ, type }
    getNearestRoadPoint(x, z),
    // Returns { x, z, heading, nodeId } snapped to the nearest road centerline
    update(dt, elapsedTime), // Optional subtle neon sign pulse / beacon animation
  }
  ```
- **Performance rule**: Use `InstancedMesh` or merged geometries for streetlights, windows, and repeated props to keep draw calls low (`< 120` draw calls total).

### 3.3 `src/world/particles.js` (`world_3d_artist`)

```js
export class ParticleSystem {
  constructor(scene, options = {})
  emitDriftSmoke(position, velocity, intensity = 1)   // position: {x,y,z}, velocity: {x,y,z}
  emitNitroFlame(position, forward, intensity = 1)    // position: {x,y,z}, forward: {x,y,z}
  emitSparks(position, normal, count = 12)            // collision sparks
  emitBurst(position, color = 0x00f0ff, count = 20)   // checkpoint / pickup burst
  update(dt, focusPosition = null)                    // updates pooled particles + ambient neon dust around focusPosition
  clear()
  dispose()
}
```

- **Performance rule**: Pre-allocated particle pools (zero per-frame `new THREE.Mesh` / `new THREE.Geometry`).

### 3.4 `src/vehicles/carModels.js` (`vehicle_physics_ai`)

```js
export const CAR_CATALOG = [ ... ]; // Mirrors CAR_SPECS ids: 'specter', 'valkyrie', 'ronin'

export function createCarMesh(carId, options = {})
```

- **Params**:
  - `carId`: `'specter' | 'valkyrie' | 'ronin' | 'traffic' | 'police'`
  - `options`: `{ accentColor?: number, bodyColor?: number, enableHeadlights?: boolean }`
- **Returns**:
  ```js
  {
    root,             // THREE.Group oriented with forward = -Z, wheels resting on y = 0
    wheels,           // { fl, fr, rl, rr } THREE.Object3D (fl/fr wrapped in steer pivots or rotatable)
    lights,           // { headlights: Light[], taillights: Mesh[], underglow?: Mesh, siren?: { red, blue } }
    exhaustPoints,    // Array<THREE.Vector3> in local space for nitro flames
    wheelPoints,      // { rl: THREE.Vector3, rr: THREE.Vector3 } in local space for drift smoke
    dimensions,       // { width, height, length, radius }
    setBrakeLight(intensity), // 0..1
    setNitroGlow(intensity),  // 0..1
    setSirenPhase(t),         // For 'police' only (no-op otherwise)
  }
  ```

### 3.5 `src/vehicles/playerVehicle.js` (`vehicle_physics_ai`)

```js
export class PlayerVehicle {
  constructor(scene, city, particles, eventBus, carId, effectiveStats)
  setCar(carId, effectiveStats)          // Hot-swaps car mesh & updates physics parameters
  reset(spawnPoint)                      // Teleports to { x, y, z, heading }, zeroes velocity, refills nitro
  update(dt, input, isControlEnabled = true)
  getState()                             // Returns snapshot:
  // {
  //   x, y, z, heading,
  //   vx, vz, speed, speedKmh, maxSpeedKmh, speedRatio,
  //   rpm, nitro, maxNitro, nitroRatio, isNitro,
  //   isDrifting, driftAngle, driftIntensity, driftScoreCurrent,
  //   health, maxHealth, forward: {x, z},
  //   mesh: THREE.Group
  // }
  applyImpulse(ix, iz, damage = 0)       // Used when hit by AI traffic/police
  dispose()
}
```

- Emits via `eventBus`:
  - `player:collision` → `{ intensity, x, z, type }`
  - `player:drift` → `{ active, intensity, scoreDelta }`
  - `player:nitro` → `{ active, ratio }`

### 3.6 `src/vehicles/aiTraffic.js` (`vehicle_physics_ai`)

```js
export class AITrafficManager {
  constructor(scene, city, eventBus, options = {}) // options: { civilianCount?: 18 }
  update(dt, playerState)                          // Moves traffic & pursuing police, resolves car-car bumps
  setPursuitActive(active, patrolCount = 3, playerState = null)
  getNearestPoliceDistance(x, z)                   // Returns Infinity if no active police
  getPoliceIntensity(x, z)                         // Returns 0..1 proximity factor for audio siren
  getVehiclesForMinimap()                          // Returns Array<{ x, z, heading, type: 'civilian'|'police' }>
  reset()                                          // Clears police, respawns civilians cleanly
  dispose()
}
```

- Police pursuit behavior:
  - When `setPursuitActive(true, count, playerState)` is called, spawns `count` police interceptors at road intersections ~70–130m away from player with flashing red/blue lights.
  - Emits `police:bustProgress` `{ progress: 0..1 }` when a patrol stays within `8m` of player at low player speed (`< 25 km/h`), or `police:caught` when `progress >= 1`.

### 3.7 `src/vehicles/cameraController.js` (`vehicle_physics_ai`)

```js
export class CameraController {
  constructor(camera)
  setMode(mode)                          // 'chase' | 'hood' | 'cinematic'
  cycleMode()                            // Cycles and returns new mode string
  getMode()
  addShake(intensity)                    // 0..1 trauma impulse on collisions
  snapToTarget(playerState)              // Instant position (on spawn/reset)
  update(dt, playerState, isMenuOrbit = false)
}
```

- When `isMenuOrbit = true` (title/garage screen), gently orbits around the player car with neon reflections.

### 3.8 `src/missions/missionManager.js` (`missions_ui_ux`)

```js
export const MISSIONS = [ ... ]; // 6 progressive missions (see Section 5)

export class MissionManager {
  constructor(scene, city, eventBus, gameState, particles)
  getMissions()                          // Returns missions enriched with { unlocked, completed, bestTime }
  startMission(missionId, playerVehicle, aiTraffic)
  abortMission(aiTraffic)                // Returns to free roam cleanly
  update(dt, playerState, aiTraffic)     // Checks checkpoints, pickups, escape timer, fail conditions
  getActiveMissionState()                // Returns null in free roam, or:
  // {
  //   id, title, type, objectiveText,
  //   timeRemaining, elapsedTime,
  //   progressCurrent, progressTotal,
  //   targetPoint: { x, z } | null,       // Active waypoint for HUD arrow & minimap
  //   allTargets: Array<{ x, z, type }>,  // For minimap rendering
  //   escapeProgress?: number,            // 0..1 for pursuit missions
  // }
  dispose()
}
```

### 3.9 `src/ui/hud.js` (`missions_ui_ux`)

```js
export class HUDManager {
  constructor(containerEl, city, eventBus)
  setVisible(visible)
  update(dt, { playerState, missionState, trafficVehicles, gameState, fps, muted, cameraMode })
  showToast(message, accent = 'cyan', duration = 2.4)
  dispose()
}
```

- Renders glassmorphism HUD into `#hud-root`:
  - Speedometer (`KM/H`) + stylized RPM arc + gear indicator
  - Nitro bar + Drift combo badge
  - Top-center Mission objective card + countdown timer + directional waypoint arrow
  - Bottom-left **Canvas 2D Minimap** showing city blocks, roads, player arrow, traffic dots, pulsing police dots, and mission target beacons
  - Top-right Credits, Reputation, Mute/Audio indicator, FPS badge, controls hint strip

### 3.10 `src/ui/menus.js` (`missions_ui_ux`)

```js
export class MenuManager {
  constructor(containerEl, eventBus, gameState)
  showScreen(screenName, data = null)    // 'none' | 'title' | 'missions' | 'garage' | 'pause' | 'result'
  getCurrentScreen()
  refresh()                              // Re-renders current screen (e.g. after garage purchase)
  dispose()
}
```

- Emits UI intent events on `eventBus`:
  - `ui:freeRoam`
  - `ui:startMission` `{ missionId }`
  - `ui:openScreen` `{ screen }`
  - `ui:resume`
  - `ui:restartMission`
  - `ui:abortMission`
  - `ui:selectCar` `{ carId }`
  - `ui:buyCar` `{ carId }`
  - `ui:upgradeCar` `{ carId, stat }`
  - `ui:toggleMute`
  - `ui:setQuality` `{ quality }`

---

## 4. EventBus Contract (`src/engine/eventBus.js`)

| Event                 | Emitter            | Payload                                                                            |
| --------------------- | ------------------ | ---------------------------------------------------------------------------------- |
| `game:modeChange`     | `main.js`          | `{ mode: 'title' \| 'freeroam' \| 'mission' \| 'garage' \| 'paused' \| 'result' }` |
| `mission:start`       | `MissionManager`   | `{ mission }`                                                                      |
| `mission:progress`    | `MissionManager`   | `{ missionId, current, total, label, x, z }`                                       |
| `mission:complete`    | `MissionManager`   | `{ mission, elapsedTime, creditsEarned, repEarned, isNewBest }`                    |
| `mission:fail`        | `MissionManager`   | `{ mission, reason }`                                                              |
| `player:collision`    | `PlayerVehicle`    | `{ intensity, x, z, type }`                                                        |
| `player:drift`        | `PlayerVehicle`    | `{ active, intensity, scoreDelta }`                                                |
| `player:nitro`        | `PlayerVehicle`    | `{ active, ratio }`                                                                |
| `police:bustProgress` | `AITrafficManager` | `{ progress }`                                                                     |
| `police:caught`       | `AITrafficManager` | `{}`                                                                               |
| `garage:select`       | `GameState`        | `{ carId }`                                                                        |
| `garage:upgrade`      | `GameState`        | `{ carId, stat, level, cost }`                                                     |
| `garage:purchase`     | `GameState`        | `{ carId, cost }`                                                                  |
| `state:change`        | `GameState`        | `{ state }`                                                                        |
| `ui:*`                | `MenuManager`      | See Section 3.10                                                                   |

---

## 5. Progressive Mission Catalog (6 Missions)

1. **`m1_express_delivery`** (`delivery`, Rep 0): _Midnight Courier_ — Single high-speed express delivery across downtown before timer expires.
2. **`m2_neon_circuit`** (`checkpoint`, Rep 0): _Neon Sprint_ — 8 high-speed sequential checkpoints through the glowing avenues.
3. **`m3_data_drop`** (`pickup`, Rep 100): _Ghost Packets_ — Collect 5 scattered encrypted data cores in any order across the city.
4. **`m4_heat_escape`** (`escape`, Rep 200): _Redline Escape_ — 3 AI police interceptors lock on; evade and hold distance > 85m for 8s (or survive 45s) to shake the heat.
5. **`m5_hyper_circuit`** (`checkpoint`, Rep 350): _Overdrive Loop_ — 12 tight high-speed checkpoints across the full perimeter & core.
6. **`m6_blackout_run`** (`escape_delivery`, Rep 500): _Blackout Run_ — Pick up 3 data caches while pursued by 4 police units and reach the extraction zone.

---

## 6. Persisted `GameState` Schema (`localStorage`)

Key: `'neon_drift_night_run_v1'`

```json
{
  "credits": 500,
  "reputation": 0,
  "ownedCars": ["specter"],
  "selectedCar": "specter",
  "upgrades": {
    "specter": { "engine": 0, "handling": 0, "nitro": 0, "armor": 0 },
    "valkyrie": { "engine": 0, "handling": 0, "nitro": 0, "armor": 0 },
    "ronin": { "engine": 0, "handling": 0, "nitro": 0, "armor": 0 }
  },
  "completedMissions": [],
  "bestTimes": {},
  "settings": {
    "muted": false,
    "masterVolume": 0.7,
    "quality": "high",
    "cameraMode": "chase"
  },
  "stats": {
    "totalDriftScore": 0,
    "totalDistance": 0,
    "missionsCompleted": 0
  }
}
```

---

## 7. v2 Systems — Cars, Paint Shop, Pedestrians, Most Wanted Police, Day/Night & Touch

> Current-state contracts for the expanded v2 systems (superseding any earlier v1 summaries above).

### 7.1 Module Map

| Area                 | Primary Files                                                                                                              |
| -------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| Vehicles & Camera    | `src/vehicles/carModels.js`, `src/vehicles/playerVehicle.js`, `src/vehicles/cameraController.js`                           |
| Traffic & Pursuit AI | `src/vehicles/aiTraffic.js`, `src/vehicles/roadblocks.js`, `src/vehicles/ai/heatSystem.js`, `src/vehicles/ai/roadGraph.js` |
| Pedestrians          | `src/world/pedestrians.js`                                                                                                 |
| UI, HUD & Touch      | `src/ui/menus.js`, `src/ui/hud.js`, `styles/main.css`                                                                      |
| Core & Integration   | `src/engine/state.js`, `src/engine/input.js`, `src/world/sceneSetup.js`, `src/main.js`                                     |

### 7.2 Car catalog & customization (state.js — DONE)

- `CAR_SPECS` ids: `specter`, `ronin`, `valkyrie`, **`kitsune`** (JDM hot hatch, 800 CR / 50 REP), **`brute`** (V8 muscle, 1800 CR / 150 REP), **`apex`** (LMP hypercar, 4200 CR / 450 REP). UI should sort by `price`.
- Exports: `PAINT_FINISHES = ['gloss','metallic','matte','pearl','chrome']`, `LIVERIES = ['none','stripes','racing','split','carbon']`, `PAINT_SWATCHES = { body[], accent[], rims[] }`, `createDefaultCustomization(carId)`.
- Customization shape: `{ bodyColor, accentColor, rimColor, finish, livery, underglow: boolean }` (colors are `0xRRGGBB` ints).
- `GameState.getCustomization(carId)`, `setCustomization(carId, partial)` (free, emits `garage:customize` `{ carId, customization }`), `resetCustomization(carId)`.
- `GameState.getEffectiveCarStats(carId)` now **spreads the customization** into the returned stats (so `stats.bodyColor/accentColor/rimColor/finish/livery/underglow` are always present).
- `GameState.recordPursuit('busted'|'evaded', heatLevel)`, `GameState.chargeCredits(amount)` → amount deducted. New stats: `timesBusted`, `pursuitsEvaded`, `maxHeatReached`.

### 7.3 `createCarMesh(carId, options)` v2 (`vehicle_artist`)

- `carId`: the 6 player ids + `'traffic'` + `'police'` (interceptor) + **`'police_suv'`** (heavy roadblock/ram unit) + **`'police_muscle'`** (fast heat-4+ unit).
- `options`: `{ bodyColor, accentColor, rimColor, finish, livery, underglow, enableHeadlights, variant }`. For `'traffic'`, `variant` may be `0..N-1` (expose `TRAFFIC_VARIANT_COUNT`).
- Rig return value (Section 3.4) stays backward compatible, plus:
  - `applyCustomization(custom)` — live repaint without rebuilding (used by garage preview).
  - `setBodyMotion(pitch, roll)` (optional), `setDamage(0..1)` (optional, visual only).
  - `dimensions.radius` must stay accurate (AI collisions use it).
- `PlayerVehicle.setCar(carId, effectiveStats)` must pass all customization fields from `effectiveStats` to `createCarMesh`. New: `PlayerVehicle.applyCustomization(custom)` (live repaint, falls back to rebuild).
- Performance: share geometries/materials across instances where possible; police/traffic rigs must NOT create real `THREE.Light`s (emissive only). Total draw calls budget still `< 160`.

### 7.4 Pursuit / heat system (`pursuit_ai`) — "Most Wanted" style

`AITrafficManager` keeps every existing method (missions call `setPursuitActive(active, count, playerState)`), plus:

```js
setFreeRoamPolice(enabled); // patrols + heat system in free roam (main.js enables in 'freeroam', disables in menus)
reportInfraction(type, payload); // type: 'pedestrian_hit'|'civilian_hit'|'police_hit'|'speeding'|'property'; raises heat
setPedestrianProvider(fn); // fn() -> Array<{ x, z, crossing: boolean }>; civilians brake for crossing peds
getHeatState(); // { level: 0..5, heat: 0..1 within level, status: 'clear'|'patrol'|'pursuit'|'cooldown'|'busted',
//   bustProgress: 0..1, evadeProgress: 0..1 (cooldown fill), unitsActive, unitsDisabled,
//   roadblocksActive, inMissionPursuit: boolean }
getRoadblocksForMinimap(); // Array<{ x, z, heading, width }>
resetHeat(); // clears pursuit & heat (after bust / mission start)
```

- `getVehiclesForMinimap()` types: `'civilian' | 'police'` (+ optional `pursuing: boolean`).
- Events: `police:heatChange` `{ level, prevLevel }`, `police:pursuitStart` `{ level }`, `police:cooldown` `{ progress }`, `police:evaded` `{ level, bounty }`, `police:roadblock` `{ x, z }`, `police:spikeHit` `{}`, `police:unitDisabled` `{ x, z }`, existing `police:bustProgress`, `police:caught`.
- `police:caught` payload in free roam: `{ freeRoam: true, level, fine }` (main.js charges the fine via `GameState.chargeCredits`). In missions keep `{}` semantics.
- Civilians must never stay permanently stuck (see 7.6).

### 7.5 Pedestrians (`pedestrian_dev`) — `src/world/pedestrians.js`

```js
export class PedestrianManager {
  constructor(scene, city, eventBus, options = {})   // { count?: 60 }
  update(dt, { playerState, vehicles })               // vehicles: Array<{ x, z, vx?, vz?, radius?, type }>
  getObstacles()                                      // Array<{ x, z, crossing: boolean }> (for traffic braking)
  getPedestriansForMinimap()                          // Array<{ x, z }>
  setNightFactor(nf)
  reset()
  dispose()
}
```

- Walk on sidewalks (block perimeter ring, top `y = 0.16`), use crosswalks at intersections, idle/chat groups, flee/dive from fast cars and sirens.
- Hit by player: non-graphic knockdown (tumble, lie, get up), emits `pedestrian:hit` `{ x, z, intensity }`. No blood/gore.
- Must use `InstancedMesh` / merged geometry (≤ 8 draw calls total for all pedestrians).

### 7.6 Traffic stuck bug — confirmed root causes (coordinator diagnosis)

1. **Block-corner pinning**: civilians steer straight to a goal point. After being knocked by the player (stun) they can end up where the straight line to the goal crosses a block; `_resolveCityBoundsForAI` then multiplies `speed *= 0.72` **every frame** while pressing into the block (frame-rate dependent), so the car stalls forever against the corner.
2. **Mutual-yield gridlock**: obstacle avoidance makes a civilian stop for _any_ car ahead within 13 m / 2.8 m lateral, regardless of that car's heading. Two cars crossing at an intersection (or one stunned car facing sideways) can see each other "ahead" → both brake to 0 → permanent deadlock that spreads to queued cars.
3. No recovery: nothing ever re-anchors a civilian to its lane or detects lack of progress.

### 7.7 UI (`ui_ux`)

- Garage: car carousel for 6 cars (sorted by price), paint shop (body/accent/rims swatches + custom color input, finish, livery, underglow toggle) emitting `ui:customizeCar` `{ carId, customization: partial }` and `ui:resetCustomization` `{ carId }`; live preview on the 3D car.
- HUD: Most-Wanted heat meter (5 stars/bars), pursuit status bar (PURSUIT / COOLDOWN with evade fill / BUSTED fill), roadblock & spike warnings, units disabled counter, minimap pedestrians (tiny dots), roadblocks (red bars), police with vision cone/pulse. Data arrives in `hudManager.update(dt, { ..., heatState, roadblocks, pedestrians })`.
- Result/bust screen for free-roam bust: `menuManager.showScreen('busted', { level, fine })` and evade toast handled via `hudManager.showToast`.

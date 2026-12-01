/**
 * Scene, renderer, dynamic Day/Sunset/Night procedural sky dome, atmospheric fog,
 * interpolated lighting rig, adaptive UnrealBloomPass post-processing, and resize/dispose lifecycle.
 */

import * as THREE from 'three';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { CITY_CONFIG, TIME_MODES } from '../engine/state.js';

const SKY_VERTEX_SHADER = /* glsl */ `
  varying vec3 vWorldDir;
  void main() {
    vWorldDir = normalize(position);
    vec4 mvPosition = modelViewMatrix * vec4(position, 1.0);
    gl_Position = projectionMatrix * mvPosition;
  }
`;

const SKY_FRAGMENT_SHADER = /* glsl */ `
  uniform float uTime;
  uniform vec3 uZenithColor;
  uniform vec3 uMidColor;
  uniform vec3 uHorizonA;
  uniform vec3 uHorizonB;
  uniform vec3 uGroundColor;
  uniform vec3 uSunDir;
  uniform vec3 uSunColor;
  uniform float uSunIntensity;
  uniform vec3 uMoonDir;
  uniform float uMoonIntensity;
  uniform float uStarVisibility;

  varying vec3 vWorldDir;

  float hash31(vec3 p) {
    p = fract(p * 0.1031);
    p += dot(p, p.yzx + 33.33);
    return fract((p.x + p.y) * p.z);
  }

  void main() {
    vec3 dir = normalize(vWorldDir);
    float y = clamp(dir.y, -0.3, 1.0);
    float up = clamp(y, 0.0, 1.0);

    // Vertical sky gradient (zenith -> mid)
    vec3 col = mix(uMidColor, uZenithColor, pow(up, 0.56));

    // Azimuthal horizon glow (neon cyan/magenta at night, golden-coral/magenta at sunset, warm-blue at day)
    float azimuth = atan(dir.z, dir.x);
    float glowBlend = 0.5 + 0.5 * sin(azimuth * 1.0 + 0.7);
    vec3 horizonCol = mix(uHorizonA, uHorizonB, glowBlend);

    float horizonBand = exp(-abs(y) * 6.8);
    float lowHaze = exp(-abs(y) * 2.5) * 0.38;
    col = mix(col, horizonCol, clamp(horizonBand * 0.62 + lowHaze * 0.25, 0.0, 0.88));

    // Below-horizon ground fade
    if (y < 0.0) {
      col = mix(col, uGroundColor, clamp(-y * 4.5, 0.0, 1.0));
    }

    // Sun disc + warm atmospheric Mie scattering halo (day / dawn / sunset)
    if (uSunIntensity > 0.005) {
      vec3 sDir = normalize(uSunDir);
      float sunDot = max(dot(dir, sDir), 0.0);
      float sunScatter = pow(sunDot, 7.0) * 0.28 + pow(sunDot, 42.0) * 0.45;
      float sunDisc = smoothstep(0.9985, 0.99935, sunDot);
      float aboveHorizon = smoothstep(-0.08, 0.06, y);
      col += uSunColor * (sunScatter * aboveHorizon + sunDisc * 1.65) * uSunIntensity;
    }

    // Moon disc & cool atmospheric halo (night)
    if (uMoonIntensity > 0.005) {
      float moonDot = max(dot(dir, normalize(uMoonDir)), 0.0);
      float moonHalo = pow(moonDot, 18.0) * 0.22 + pow(moonDot, 120.0) * 0.45;
      float moonDisc = smoothstep(0.9991, 0.99955, moonDot);
      col += vec3(0.55, 0.74, 1.0) * moonHalo * uMoonIntensity;
      col += vec3(0.88, 0.95, 1.0) * moonDisc * 1.15 * uMoonIntensity;
    }

    // Crisp twinkling starfield (fades out cleanly before dawn / during day)
    if (uStarVisibility > 0.01 && y > 0.08) {
      vec3 starGrid = floor(dir * 260.0);
      float rnd = hash31(starGrid);
      if (rnd > 0.9955) {
        float twinkle = 0.65 + 0.35 * sin(uTime * (1.5 + fract(rnd * 71.3) * 2.5) + rnd * 100.0);
        float horizonFade = smoothstep(0.08, 0.35, y);
        float brightness = (rnd - 0.9955) / 0.0045;
        vec3 starTint = mix(vec3(0.75, 0.92, 1.0), vec3(1.0, 0.78, 0.95), fract(rnd * 19.7));
        col += starTint * brightness * twinkle * horizonFade * 0.72 * uStarVisibility;
      }
    }

    gl_FragColor = vec4(col, 1.0);
  }
`;

// ---------------------------------------------------------------------------
// 24-Hour Atmospheric Keyframes (Night -> Dawn -> Day -> Sunset -> Night)
// ---------------------------------------------------------------------------
const TIME_KEYFRAMES = [
  {
    hour: 0.0,
    zenith: new THREE.Color(0x040712),
    mid: new THREE.Color(0x111735),
    horizonA: new THREE.Color(0x0b6d92),
    horizonB: new THREE.Color(0x9a2068),
    ground: new THREE.Color(0x050914),
    fogColor: new THREE.Color(CITY_CONFIG.PALETTE.fog),
    fogDensity: 0.0041,
    dirColor: new THREE.Color(0xa8ccff),
    dirIntensity: 1.32,
    hemiSky: new THREE.Color(0x3f559c),
    hemiGround: new THREE.Color(0x211430),
    hemiIntensity: 0.78,
    ambColor: new THREE.Color(0x1c264a),
    ambIntensity: 0.48,
    rimColor: new THREE.Color(0xff4294),
    rimIntensity: 0.36,
    sunColor: new THREE.Color(0xff8040),
    sunVis: 0.0,
    moonVis: 1.0,
    starVis: 1.0,
    exposure: 1.12,
    bloomStrength: 0.48,
    bloomThreshold: 0.80,
    nightFactor: 1.0,
  },
  {
    hour: 4.8,
    zenith: new THREE.Color(0x050a1a),
    mid: new THREE.Color(0x151d42),
    horizonA: new THREE.Color(0x165e85),
    horizonB: new THREE.Color(0x882468),
    ground: new THREE.Color(0x070c1a),
    fogColor: new THREE.Color(0x0c132b),
    fogDensity: 0.0038,
    dirColor: new THREE.Color(0x9fc2ff),
    dirIntensity: 1.2,
    hemiSky: new THREE.Color(0x455ea6),
    hemiGround: new THREE.Color(0x231736),
    hemiIntensity: 0.78,
    ambColor: new THREE.Color(0x202b54),
    ambIntensity: 0.48,
    rimColor: new THREE.Color(0xff4a96),
    rimIntensity: 0.34,
    sunColor: new THREE.Color(0xff8448),
    sunVis: 0.0,
    moonVis: 0.85,
    starVis: 0.9,
    exposure: 1.10,
    bloomStrength: 0.45,
    bloomThreshold: 0.81,
    nightFactor: 0.96,
  },
  {
    hour: 6.3, // Golden Dawn
    zenith: new THREE.Color(0x1b3066),
    mid: new THREE.Color(0x6e477c),
    horizonA: new THREE.Color(0xff9452),
    horizonB: new THREE.Color(0xff5298),
    ground: new THREE.Color(0x1d1629),
    fogColor: new THREE.Color(0x4a3457),
    fogDensity: 0.0027,
    dirColor: new THREE.Color(0xffaa68),
    dirIntensity: 1.85,
    hemiSky: new THREE.Color(0x98b0ea),
    hemiGround: new THREE.Color(0x4a3144),
    hemiIntensity: 0.88,
    ambColor: new THREE.Color(0x4f3f66),
    ambIntensity: 0.48,
    rimColor: new THREE.Color(0xff729e),
    rimIntensity: 0.32,
    sunColor: new THREE.Color(0xff9c54),
    sunVis: 0.95,
    moonVis: 0.1,
    starVis: 0.12,
    exposure: 1.03,
    bloomStrength: 0.24,
    bloomThreshold: 0.88,
    nightFactor: 0.42,
  },
  {
    hour: 8.2, // Crisp Morning
    zenith: new THREE.Color(0x1f62bd),
    mid: new THREE.Color(0x6aaee8),
    horizonA: new THREE.Color(0xcce7ff),
    horizonB: new THREE.Color(0xffe4cc),
    ground: new THREE.Color(0x26354a),
    fogColor: new THREE.Color(0x88b9e2),
    fogDensity: 0.0019,
    dirColor: new THREE.Color(0xfff1dc),
    dirIntensity: 2.35,
    hemiSky: new THREE.Color(0x9fd2ff),
    hemiGround: new THREE.Color(0x3b485e),
    hemiIntensity: 1.0,
    ambColor: new THREE.Color(0x6882a6),
    ambIntensity: 0.46,
    rimColor: new THREE.Color(0x94ccff),
    rimIntensity: 0.22,
    sunColor: new THREE.Color(0xfff2d2),
    sunVis: 1.0,
    moonVis: 0.0,
    starVis: 0.0,
    exposure: 0.95,
    bloomStrength: 0.13,
    bloomThreshold: 0.95,
    nightFactor: 0.04,
  },
  {
    hour: 13.0, // High Clear Day
    zenith: new THREE.Color(0x185ec2),
    mid: new THREE.Color(0x66b2f2),
    horizonA: new THREE.Color(0xd2ecff),
    horizonB: new THREE.Color(0xffe9d4),
    ground: new THREE.Color(0x28364d),
    fogColor: new THREE.Color(0x90c2ea),
    fogDensity: 0.00175,
    dirColor: new THREE.Color(0xfff9ee),
    dirIntensity: 2.55,
    hemiSky: new THREE.Color(0xa6d8ff),
    hemiGround: new THREE.Color(0x3f4c63),
    hemiIntensity: 1.06,
    ambColor: new THREE.Color(0x6f88ad),
    ambIntensity: 0.46,
    rimColor: new THREE.Color(0x8cc8ff),
    rimIntensity: 0.20,
    sunColor: new THREE.Color(0xfff7e2),
    sunVis: 1.0,
    moonVis: 0.0,
    starVis: 0.0,
    exposure: 0.93,
    bloomStrength: 0.11,
    bloomThreshold: 0.96,
    nightFactor: 0.0,
  },
  {
    hour: 16.8, // Late Afternoon
    zenith: new THREE.Color(0x1e53a8),
    mid: new THREE.Color(0x6f96d6),
    horizonA: new THREE.Color(0xffcfa0),
    horizonB: new THREE.Color(0xf0a6c8),
    ground: new THREE.Color(0x272c42),
    fogColor: new THREE.Color(0x869cc7),
    fogDensity: 0.0020,
    dirColor: new THREE.Color(0xffe0b5),
    dirIntensity: 2.3,
    hemiSky: new THREE.Color(0x9dc0f2),
    hemiGround: new THREE.Color(0x453e56),
    hemiIntensity: 0.98,
    ambColor: new THREE.Color(0x64749a),
    ambIntensity: 0.46,
    rimColor: new THREE.Color(0xff9a88),
    rimIntensity: 0.28,
    sunColor: new THREE.Color(0xffd496),
    sunVis: 1.0,
    moonVis: 0.0,
    starVis: 0.0,
    exposure: 0.97,
    bloomStrength: 0.16,
    bloomThreshold: 0.93,
    nightFactor: 0.08,
  },
  {
    hour: 18.6, // Synthwave Sunset / Golden Hour
    zenith: new THREE.Color(0x16194a),
    mid: new THREE.Color(0x742c6e),
    horizonA: new THREE.Color(0xff8138),
    horizonB: new THREE.Color(0xff2a85),
    ground: new THREE.Color(0x1b1228),
    fogColor: new THREE.Color(0x451f4c),
    fogDensity: 0.0029,
    dirColor: new THREE.Color(0xff7e3d),
    dirIntensity: 2.02,
    hemiSky: new THREE.Color(0xa65896),
    hemiGround: new THREE.Color(0x3c1f38),
    hemiIntensity: 0.86,
    ambColor: new THREE.Color(0x4c294a),
    ambIntensity: 0.48,
    rimColor: new THREE.Color(0xff388c),
    rimIntensity: 0.46,
    sunColor: new THREE.Color(0xff7636),
    sunVis: 1.0,
    moonVis: 0.12,
    starVis: 0.15,
    exposure: 1.05,
    bloomStrength: 0.34,
    bloomThreshold: 0.85,
    nightFactor: 0.52,
  },
  {
    hour: 20.5, // Neon Dusk / Night
    zenith: new THREE.Color(0x040712),
    mid: new THREE.Color(0x121836),
    horizonA: new THREE.Color(0x0b6d92),
    horizonB: new THREE.Color(0x9a2068),
    ground: new THREE.Color(0x050914),
    fogColor: new THREE.Color(CITY_CONFIG.PALETTE.fog),
    fogDensity: 0.0041,
    dirColor: new THREE.Color(0xa8ccff),
    dirIntensity: 1.35,
    hemiSky: new THREE.Color(0x3f559c),
    hemiGround: new THREE.Color(0x211430),
    hemiIntensity: 0.78,
    ambColor: new THREE.Color(0x1c264a),
    ambIntensity: 0.48,
    rimColor: new THREE.Color(0xff4294),
    rimIntensity: 0.36,
    sunColor: new THREE.Color(0xff7040),
    sunVis: 0.0,
    moonVis: 1.0,
    starVis: 1.0,
    exposure: 1.12,
    bloomStrength: 0.48,
    bloomThreshold: 0.80,
    nightFactor: 1.0,
  },
];

const MODE_PRESET_HOURS = {
  day: 13.5,
  sunset: 18.6,
  night: 22.0,
};
// 1 in-game hour per 15 real seconds -> smooth, lively 6-minute full day-night cycle
const AUTO_HOURS_PER_SEC = 1 / 15;

function lerpNum(a, b, t) {
  return a + (b - a) * t;
}

function smoothstep01(t) {
  const c = Math.max(0, Math.min(1, t));
  return c * c * (3 - 2 * c);
}

function normalizeHours(h) {
  let out = Number.isFinite(h) ? h % 24 : 21.5;
  if (out < 0) out += 24;
  return out;
}

function formatClock(hours) {
  const h = Math.floor(hours) % 24;
  const m = Math.floor((hours - Math.floor(hours)) * 60) % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}

function getPhaseName(hours) {
  if (hours >= 5.25 && hours < 7.75) return 'DAWN';
  if (hours >= 7.75 && hours < 17.25) return 'DAY';
  if (hours >= 17.25 && hours < 20.25) return 'SUNSET';
  return 'NIGHT';
}

function createSkyDome() {
  const geometry = new THREE.SphereGeometry(415, 32, 20);
  const material = new THREE.ShaderMaterial({
    vertexShader: SKY_VERTEX_SHADER,
    fragmentShader: SKY_FRAGMENT_SHADER,
    side: THREE.BackSide,
    depthWrite: false,
    fog: false,
    uniforms: {
      uTime: { value: 0 },
      uZenithColor: { value: new THREE.Color(0x040712) },
      uMidColor: { value: new THREE.Color(0x121836) },
      uHorizonA: { value: new THREE.Color(0x0b6d92) },
      uHorizonB: { value: new THREE.Color(0x9a2068) },
      uGroundColor: { value: new THREE.Color(0x050914) },
      uSunDir: { value: new THREE.Vector3(0.5, 0.5, -0.5).normalize() },
      uSunColor: { value: new THREE.Color(0xff9048) },
      uSunIntensity: { value: 0.0 },
      uMoonDir: { value: new THREE.Vector3(-0.46, 0.36, -0.81).normalize() },
      uMoonIntensity: { value: 1.0 },
      uStarVisibility: { value: 1.0 },
    },
  });

  const mesh = new THREE.Mesh(geometry, material);
  mesh.name = 'NeonDuskSkyDome';
  mesh.frustumCulled = false;
  mesh.renderOrder = -1000;
  return mesh;
}

/**
 * Creates the core Three.js scene context, renderer, camera, lighting,
 * dynamic Day/Sunset/Night cycle, and adaptive bloom pipeline.
 * @param {HTMLCanvasElement} canvas
 * @param {{ quality?: 'high' | 'medium', initialTime?: number, timeMode?: 'auto'|'day'|'sunset'|'night' }} [options]
 */
export function createSceneContext(canvas, options = {}) {
  let quality = options.quality === 'medium' ? 'medium' : 'high';
  let elapsedTime = 0;

  let timeMode = TIME_MODES.includes(options.timeMode) ? options.timeMode : 'auto';
  let timeHours = normalizeHours(
    options.initialTime !== undefined
      ? options.initialTime
      : (MODE_PRESET_HOURS[timeMode] ?? 21.5)
  );
  let currentNightFactor = 1.0;

  // 1. Renderer
  const renderer = new THREE.WebGLRenderer({
    canvas,
    antialias: true,
    powerPreference: 'high-performance',
    stencil: false,
    depth: true,
  });
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.12;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;

  // 2. Scene & Atmospheric Fog
  const scene = new THREE.Scene();
  scene.background = new THREE.Color(CITY_CONFIG.PALETTE.sky);
  scene.fog = new THREE.FogExp2(CITY_CONFIG.PALETTE.fog, 0.0041);

  const skyDome = createSkyDome();
  scene.add(skyDome);

  // 3. Camera
  const initWidth = Math.max(1, window.innerWidth);
  const initHeight = Math.max(1, window.innerHeight);
  const camera = new THREE.PerspectiveCamera(62, initWidth / initHeight, 0.3, 450);
  camera.position.set(0, 6, 72);

  // 4. Lighting Rig
  const ambient = new THREE.AmbientLight(0x1c264a, 0.48);
  scene.add(ambient);

  const hemi = new THREE.HemisphereLight(0x3f559c, 0x211430, 0.78);
  hemi.position.set(0, 120, 0);
  scene.add(hemi);

  const dirLight = new THREE.DirectionalLight(0xa8ccff, 1.35);
  dirLight.position.set(-78, 118, -96);
  dirLight.castShadow = true;
  dirLight.shadow.camera.near = 15;
  dirLight.shadow.camera.far = 360;
  const shadowExtent = 125;
  dirLight.shadow.camera.left = -shadowExtent;
  dirLight.shadow.camera.right = shadowExtent;
  dirLight.shadow.camera.top = shadowExtent;
  dirLight.shadow.camera.bottom = -shadowExtent;
  dirLight.shadow.bias = -0.0005;
  dirLight.shadow.normalBias = 0.04;
  scene.add(dirLight);
  scene.add(dirLight.target);

  const rimLight = new THREE.DirectionalLight(0xff4294, 0.36);
  rimLight.position.set(95, 42, 85);
  scene.add(rimLight);

  const lights = { ambient, hemi, dirLight, rimLight };

  // 5. Post-processing (UnrealBloomPass + OutputPass) with clean fallback
  let composer = null;
  let bloomPass = null;
  let outputPass = null;
  let bloomEnabled = false;

  try {
    composer = new EffectComposer(renderer);
    const renderPass = new RenderPass(scene, camera);
    bloomPass = new UnrealBloomPass(
      new THREE.Vector2(initWidth, initHeight),
      0.48,
      0.42,
      0.80
    );
    outputPass = new OutputPass();

    composer.addPass(renderPass);
    composer.addPass(bloomPass);
    composer.addPass(outputPass);
    bloomEnabled = true;
  } catch (err) {
    console.warn('[sceneSetup] Bloom pipeline unavailable, falling back to direct render:', err);
    composer = null;
    bloomPass = null;
    outputPass = null;
    bloomEnabled = false;
  }

  // Reusable scratch vectors (zero allocations per frame)
  const sunDirVec = new THREE.Vector3();
  const moonDirVec = new THREE.Vector3();
  const shadowOffset = new THREE.Vector3(-78, 118, -96);
  let focusSnapX = 0;
  let focusSnapZ = 0;

  function applyAtmosphereForHours(hours) {
    // Find surrounding keyframes with wrap-around across 24 -> 0
    const count = TIME_KEYFRAMES.length;
    let kA = TIME_KEYFRAMES[count - 1];
    let kB = TIME_KEYFRAMES[0];
    let span = 24 - kA.hour + kB.hour;
    let offset = hours >= kA.hour ? hours - kA.hour : 24 - kA.hour + hours;

    for (let i = 0; i < count - 1; i++) {
      if (hours >= TIME_KEYFRAMES[i].hour && hours < TIME_KEYFRAMES[i + 1].hour) {
        kA = TIME_KEYFRAMES[i];
        kB = TIME_KEYFRAMES[i + 1];
        span = kB.hour - kA.hour;
        offset = hours - kA.hour;
        break;
      }
    }

    const t = smoothstep01(span > 0 ? offset / span : 0);

    // Sky shader uniforms
    const u = skyDome.material.uniforms;
    u.uZenithColor.value.copy(kA.zenith).lerp(kB.zenith, t);
    u.uMidColor.value.copy(kA.mid).lerp(kB.mid, t);
    u.uHorizonA.value.copy(kA.horizonA).lerp(kB.horizonA, t);
    u.uHorizonB.value.copy(kA.horizonB).lerp(kB.horizonB, t);
    u.uGroundColor.value.copy(kA.ground).lerp(kB.ground, t);
    u.uSunColor.value.copy(kA.sunColor).lerp(kB.sunColor, t);
    u.uSunIntensity.value = lerpNum(kA.sunVis, kB.sunVis, t);
    u.uMoonIntensity.value = lerpNum(kA.moonVis, kB.moonVis, t);
    u.uStarVisibility.value = lerpNum(kA.starVis, kB.starVis, t);

    // Sun & Moon celestial arc
    // 6:00 -> East (+X), 12:00 -> High sky, 18:00 -> West (-X)
    const sunAngle = ((hours - 6.0) / 24.0) * Math.PI * 2;
    const sunElev = Math.sin(sunAngle);
    const sunHoriz = Math.cos(sunAngle);
    sunDirVec.set(sunHoriz * 0.92, sunElev * 0.88, -0.38).normalize();
    u.uSunDir.value.copy(sunDirVec);

    // Moon sits opposite the sun with gentle elevation
    moonDirVec.set(-sunHoriz * 0.65, Math.max(0.24, -sunElev * 0.72 + 0.15), -0.72).normalize();
    u.uMoonDir.value.copy(moonDirVec);

    // Directional light follows sun during day/twilight and moon at night
    currentNightFactor = lerpNum(kA.nightFactor, kB.nightFactor, t);
    const useMoon = currentNightFactor > 0.72;
    const activeDir = useMoon ? moonDirVec : sunDirVec;
    const lightY = Math.max(0.22, activeDir.y);
    const dist = 165;
    shadowOffset.set(activeDir.x * dist, lightY * dist, activeDir.z * dist);
    dirLight.position.set(
      focusSnapX + shadowOffset.x,
      shadowOffset.y,
      focusSnapZ + shadowOffset.z
    );

    // Light colors & intensities
    dirLight.color.copy(kA.dirColor).lerp(kB.dirColor, t);
    dirLight.intensity = lerpNum(kA.dirIntensity, kB.dirIntensity, t);

    hemi.color.copy(kA.hemiSky).lerp(kB.hemiSky, t);
    hemi.groundColor.copy(kA.hemiGround).lerp(kB.hemiGround, t);
    hemi.intensity = lerpNum(kA.hemiIntensity, kB.hemiIntensity, t);

    ambient.color.copy(kA.ambColor).lerp(kB.ambColor, t);
    ambient.intensity = lerpNum(kA.ambIntensity, kB.ambIntensity, t);

    rimLight.color.copy(kA.rimColor).lerp(kB.rimColor, t);
    rimLight.intensity = lerpNum(kA.rimIntensity, kB.rimIntensity, t);

    // Fog & background sync
    scene.fog.color.copy(kA.fogColor).lerp(kB.fogColor, t);
    scene.fog.density = lerpNum(kA.fogDensity, kB.fogDensity, t);
    scene.background.copy(scene.fog.color);

    // Tone mapping exposure & adaptive bloom (subtle in bright day, vibrant at night)
    renderer.toneMappingExposure = lerpNum(kA.exposure, kB.exposure, t);
    if (bloomPass) {
      bloomPass.strength = lerpNum(kA.bloomStrength, kB.bloomStrength, t);
      bloomPass.threshold = lerpNum(kA.bloomThreshold, kB.bloomThreshold, t);
    }
  }

  function updateTimeOfDay(dt = 0) {
    if (timeMode === 'auto' && dt > 0) {
      timeHours = normalizeHours(timeHours + dt * AUTO_HOURS_PER_SEC);
      applyAtmosphereForHours(timeHours);
    }
    return currentNightFactor;
  }

  function setTimeOfDay(hours) {
    timeHours = normalizeHours(hours);
    applyAtmosphereForHours(timeHours);
  }

  function setTimeMode(mode) {
    const valid = TIME_MODES.includes(mode) ? mode : 'auto';
    timeMode = valid;
    if (MODE_PRESET_HOURS[valid] !== undefined) {
      timeHours = MODE_PRESET_HOURS[valid];
    }
    applyAtmosphereForHours(timeHours);
  }

  function cycleTimeMode() {
    const idx = TIME_MODES.indexOf(timeMode);
    const nextMode = TIME_MODES[(idx + 1) % TIME_MODES.length];
    setTimeMode(nextMode);
    return nextMode;
  }

  function getTimeInfo() {
    return {
      hours: timeHours,
      formatted: formatClock(timeHours),
      phase: getPhaseName(timeHours),
      nightFactor: currentNightFactor,
      mode: timeMode,
    };
  }

  function applyQualitySettings() {
    const dpr = window.devicePixelRatio || 1;
    const isHigh = quality === 'high';

    renderer.setPixelRatio(Math.min(dpr, isHigh ? 2 : 1.25));

    const targetShadowSize = isHigh ? 2048 : 1024;
    if (dirLight.shadow.mapSize.width !== targetShadowSize) {
      dirLight.shadow.mapSize.set(targetShadowSize, targetShadowSize);
      if (dirLight.shadow.map) {
        dirLight.shadow.map.dispose();
        dirLight.shadow.map = null;
      }
    }

    if (bloomPass) {
      bloomPass.enabled = isHigh;
    }

    resize();
  }

  function resize() {
    const width = Math.max(1, window.innerWidth);
    const height = Math.max(1, window.innerHeight);

    camera.aspect = width / height;
    camera.updateProjectionMatrix();

    renderer.setSize(width, height, false);
    if (composer) {
      composer.setSize(width, height);
    }
    if (bloomPass) {
      bloomPass.resolution.set(width, height);
    }
  }

  function setQuality(q) {
    const normalized = q === 'medium' ? 'medium' : 'high';
    if (normalized === quality) return;
    quality = normalized;
    applyQualitySettings();
  }

  /**
   * Keeps the directional shadow frustum centered near the player, snapped to 4m texels.
   */
  function updateShadowFocus(x, z) {
    const snap = 4;
    focusSnapX = Math.round(x / snap) * snap;
    focusSnapZ = Math.round(z / snap) * snap;
    dirLight.target.position.set(focusSnapX, 0, focusSnapZ);
    dirLight.position.set(
      focusSnapX + shadowOffset.x,
      shadowOffset.y,
      focusSnapZ + shadowOffset.z
    );
    dirLight.target.updateMatrixWorld();
  }

  let contextLost = false;
  let onContextLostCb = null;
  let onContextRestoredCb = null;

  function setContextCallbacks({ onLost = null, onRestored = null } = {}) {
    onContextLostCb = typeof onLost === 'function' ? onLost : null;
    onContextRestoredCb = typeof onRestored === 'function' ? onRestored : null;
  }

  function handleContextLost(e) {
    e.preventDefault();
    contextLost = true;
    console.warn('[sceneSetup] WebGL context lost; pausing render until restored.');
    onContextLostCb?.();
  }
  function handleContextRestored() {
    contextLost = false;
    applyQualitySettings();
    applyAtmosphereForHours(timeHours);
    onContextRestoredCb?.();
  }
  canvas.addEventListener('webglcontextlost', handleContextLost, false);
  canvas.addEventListener('webglcontextrestored', handleContextRestored, false);

  function render(dt = 0) {
    if (contextLost) return;
    elapsedTime += dt;
    skyDome.material.uniforms.uTime.value = elapsedTime;
    skyDome.position.set(camera.position.x, 0, camera.position.z);

    if (quality === 'high' && bloomEnabled && composer) {
      try {
        composer.render();
        return;
      } catch (err) {
        console.warn('[sceneSetup] Composer render failed, switching to direct render:', err);
        bloomEnabled = false;
      }
    }
    renderer.render(scene, camera);
  }

  function dispose() {
    window.removeEventListener('resize', resize);
    canvas.removeEventListener('webglcontextlost', handleContextLost, false);
    canvas.removeEventListener('webglcontextrestored', handleContextRestored, false);
    skyDome.geometry.dispose();
    skyDome.material.dispose();
    if (dirLight.shadow.map) {
      dirLight.shadow.map.dispose();
    }
    if (bloomPass && typeof bloomPass.dispose === 'function') {
      bloomPass.dispose();
    }
    if (outputPass && typeof outputPass.dispose === 'function') {
      outputPass.dispose();
    }
    if (composer) {
      composer.dispose();
    }
    renderer.dispose();
  }

  window.addEventListener('resize', resize);
  applyQualitySettings();
  applyAtmosphereForHours(timeHours);

  return {
    renderer,
    scene,
    camera,
    lights,
    setQuality,
    setContextCallbacks,
    updateShadowFocus,
    updateTimeOfDay,
    setTimeOfDay,
    setTimeMode,
    cycleTimeMode,
    getTimeInfo,
    render,
    resize,
    dispose,
  };
}

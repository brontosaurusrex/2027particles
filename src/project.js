import { DEFAULT_BRIGHTNESS } from './lifetime.js';
import { BOUNCE_BOUNDS, COLLISION_DEFAULTS } from './particle-collisions.js';
import {
  EMITTER_LIMIT, FPS, FRAME_COUNT, MAX_CURVE_ANCHORS, MAX_CURVE_PATH_POINTS, MAX_DURATION_FRAMES, PALETTES,
  SHOCKWAVE_BOUNDS, SHOCKWAVE_DEFAULTS, TRAIL_DEFAULTS,
  emitterSettings, validateStroke,
} from './simulation.js';
import {
  BLOOM_THRESHOLD_BOUNDS, CHANNEL_BOUNDS, DEFAULT_BLOOM_THRESHOLD, EFFECT_BOUNDS, EFFECT_CURVE_BOUNDS, EFFECT_NOISE_BOUNDS,
  EMITTER_BOUNDS, FOCAL_LENGTH_BOUNDS, FORCE_BOUNDS,
  MAX_FOCUS_DISTANCE, NOISE_DEFAULTS,
} from './modulation.js';
export { FOCAL_LENGTH_BOUNDS, MAX_FOCUS_DISTANCE };

const FORMAT = '2027-particles';
const VERSION = 1;
export const MAX_FILE_BYTES = 4 * 1024 * 1024;
export const DEFAULT_FOCAL_LENGTH = 26;
export const DEFAULT_EXPORT_GPU_FRAMES = 2;
export const MAX_EXPORT_GPU_FRAMES = 16;
function invalid(field) {
  throw new Error(`Invalid ${field} in the project file.`);
}

function object(value, field) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) invalid(field);
  return value;
}

function number(value, min, max, field) {
  if (!Number.isFinite(value) || value < min || value > max) invalid(field);
  return value;
}

function integer(value, min, max, field) {
  if (!Number.isInteger(value)) invalid(field);
  return number(value, min, max, field);
}

function boolean(value, field) {
  if (typeof value !== 'boolean') invalid(field);
  return value;
}

function choice(value, options, field) {
  if (!options.includes(value)) invalid(field);
  return value;
}

function vector(value, length, min, max, field) {
  if (!Array.isArray(value) || value.length !== length) invalid(field);
  return value.map(element => number(element, min, max, field));
}

function boundedSettings(value, bounds, label) {
  return Object.fromEntries(Object.entries(bounds).map(([key, [min, max]]) =>
    [key, number(value[key], min, max, `${label} ${key}`)]));
}

function parameterCurves(value, bounds) {
  const entries = Object.entries(object(value ?? {}, 'parameter curves'));
  return Object.fromEntries(entries.map(([key, curve]) => {
    if (!Object.hasOwn(bounds, key)) invalid('curve parameter');
    return [key, vector(curve, DEFAULT_BRIGHTNESS.length, ...bounds[key], `${key} curve`)];
  }));
}

function assignments(value, bounds) {
  const result = {};
  for (const [key, entry] of Object.entries(object(value ?? {}, 'noise assignments'))) {
    if (!Object.hasOwn(bounds, key)) invalid('noise target');
    const assignment = object(entry, 'noise assignment');
    const channel = integer(assignment.channel, 0, NOISE_DEFAULTS.length - 1, 'noise channel');
    const amount = number(assignment.amount, 0, 100, 'noise amount');
    if (amount) result[key] = { channel, amount };
  }
  return result;
}

function drawingShape(value, options, field) {
  return choice(value === 'square' ? 'rectangle' : value, options, field);
}

function readEmitter(value, legacyTrails) {
  const emitter = object(value, 'emitter');
  const id = integer(emitter.id, 1, Number.MAX_SAFE_INTEGER - 1, 'emitter ID');
  const kind = choice(emitter.kind, ['line', 'outline', 'area'], 'emitter type');
  const primitive = emitter.primitive === undefined ? undefined :
    drawingShape(emitter.primitive, ['curve', 'circle', 'rectangle'], 'emitter shape');
  if (primitive && primitive !== 'curve' && kind === 'line') invalid('emitter shape');
  const maxPoints = primitive === 'curve' ? MAX_CURVE_PATH_POINTS : 512;
  if (!Array.isArray(emitter.points) || emitter.points.length > maxPoints) invalid('emitter path');
  const limit = primitive === 'curve' ? 90 : 72;
  const points = emitter.points.map(point => vector(point, 2, -limit, limit, 'emitter point'));
  if (validateStroke(kind, points) || !points.some(([x, y]) => x !== points[0][0] || y !== points[0][1])) {
    invalid('emitter path');
  }
  let anchors;
  if (primitive === 'curve' && emitter.anchors !== undefined) {
    if (!Array.isArray(emitter.anchors) || emitter.anchors.length < (kind === 'line' ? 2 : 3) ||
        emitter.anchors.length > MAX_CURVE_ANCHORS) invalid('curve control points');
    anchors = emitter.anchors.map(point => vector(point, 2, -limit, limit, 'curve control point'));
  }
  const curvature = primitive === 'curve' && emitter.curvature !== undefined
    ? number(emitter.curvature, 0, 100, 'curve curvature') : undefined;
  const brightness = vector(emitter.brightness ?? DEFAULT_BRIGHTNESS, DEFAULT_BRIGHTNESS.length, 0, 2, 'brightness curve');
  const palette = ['red', 'green', 'gold'].includes(emitter.palette) ? 'festive' : emitter.palette ?? 'original';
  return {
    id, kind, points,
    muted: boolean(emitter.muted ?? false, 'emitter mute state'),
    ...(primitive ? { primitive } : {}),
    ...(anchors ? { anchors } : {}),
    ...(curvature === undefined ? {} : { curvature }),
    position: vector(emitter.position, 3, primitive === 'curve' ? -40 : -36,
      primitive === 'curve' ? 40 : 36, 'emitter position'),
    rotation: vector(emitter.rotation, 3, -360, 360, 'emitter rotation'),
    ...boundedSettings(emitterSettings({ ...legacyTrails, ...emitter, brightness }), EMITTER_BOUNDS, 'emitter'),
    palette: choice(palette, Object.keys(PALETTES), 'emitter palette'),
    noise: assignments(emitter.noise, EMITTER_BOUNDS),
    curves: parameterCurves(emitter.curves, EMITTER_BOUNDS),
    trailOnly: boolean(emitter.trailOnly ?? false, 'trail only'),
    trailStyle: choice(emitter.trailStyle ?? 'ribbon', ['ribbon', 'particles'], 'trail style'),
    drawDirection: choice(emitter.drawDirection ?? 'as-drawn',
      ['as-drawn', 'reverse', 'clockwise', 'counterclockwise'], 'draw direction'),
    brightness,
  };
}

export function encodeProject(project, indent = 2) {
  return JSON.stringify({ format: FORMAT, version: VERSION, ...project }, null, indent) + '\n';
}

export async function readProject(file) {
  if (file.size > MAX_FILE_BYTES) throw new Error('Project file exceeds 4 MB.');
  const contents = await file.text();
  return decodeProject(contents);
}

export function decodeProject(contents) {
  let parsed;
  try {
    parsed = JSON.parse(contents);
  } catch {
    throw new Error('Could not read the project JSON.');
  }
  const project = object(parsed, 'project');
  if (project.format !== FORMAT || project.version !== VERSION) {
    throw new Error('Unsupported 2027 Particles project format.');
  }

  if (!Array.isArray(project.emitters) || project.emitters.length > EMITTER_LIMIT) invalid('emitters');
  const effects = object(project.effects, 'camera effects');
  const effectNoise = { ...object(effects.noise ?? {}, 'noise assignments') };
  delete effectNoise.scratches;
  const sourceValues = project.noiseSources ?? NOISE_DEFAULTS;
  if (!Array.isArray(sourceValues) || sourceValues.length !== NOISE_DEFAULTS.length) invalid('noise sources');
  const noiseSources = sourceValues.map(source => ({
    ...boundedSettings(object(source, 'noise source'), CHANNEL_BOUNDS, 'noise source'),
    curves: parameterCurves(source.curves, CHANNEL_BOUNDS),
  }));
  const legacyTrails = Object.fromEntries(Object.keys(TRAIL_DEFAULTS).map(key => [key, effects[key] ?? TRAIL_DEFAULTS[key]]));
  const emitters = project.emitters.map(emitter => readEmitter(emitter, legacyTrails));
  const ids = new Set(emitters.map(emitter => emitter.id));
  if (ids.size !== emitters.length) invalid('emitter IDs');
  const selectedEmitterId = project.selectedEmitterId;
  if (emitters.length ? !ids.has(selectedEmitterId) : selectedEmitterId !== null) invalid('selected emitter');
  const soloEmitterId = project.soloEmitterId ?? null;
  if (soloEmitterId !== null && !ids.has(soloEmitterId)) invalid('solo emitter');
  const nextEmitterId = integer(project.nextEmitterId, Math.max(0, ...ids) + 1, Number.MAX_SAFE_INTEGER, 'next emitter ID');

  const forces = object(project.forces, 'forces');
  const attraction = number(forces.attraction ?? 0, ...FORCE_BOUNDS.attraction, 'attract / repel');
  // Older projects with an active force used the emitter selected when they were saved.
  const attractionSourceId = Object.hasOwn(forces, 'attractionSourceId') ? forces.attractionSourceId :
    attraction ? selectedEmitterId : null;
  if (attractionSourceId !== null && !ids.has(attractionSourceId)) invalid('attract / repel source');
  const forceNoise = assignments(forces.noise, FORCE_BOUNDS);
  const forceVariation = Math.max(number(forces.forceVariation ?? 0, ...FORCE_BOUNDS.forceVariation, 'force variation'),
    forceNoise.attraction?.amount ?? 0, forceNoise.forceVariation?.amount ?? 0);
  delete forceNoise.attraction;
  delete forceNoise.forceVariation;
  const shockwave = object(forces.shockwave ?? SHOCKWAVE_DEFAULTS, 'shockwave');
  const collisions = object(forces.collisions ?? COLLISION_DEFAULTS, 'particle collisions');
  const camera = object(project.camera, 'camera');
  const editor = object(project.editor, 'editor');
  const playback = object(project.playback, 'playback');
  const durationFrames = integer(playback.durationFrames ?? FRAME_COUNT, 1, MAX_DURATION_FRAMES, 'timeline length');
  const exportRange = object(project.exportRange ?? {}, 'export frame range');
  const firstFrame = integer(exportRange.firstFrame ?? 1, 1, durationFrames, 'export in frame');
  const lastFrame = exportRange.lastFrame == null ? null :
    integer(exportRange.lastFrame, firstFrame, durationFrames, 'export out frame');
  const sampling = project.exportDofSampling === undefined ? {} : object(project.exportDofSampling, 'DOF sampling');
  const position = vector(camera.position, 3, -1e9, 1e9, 'camera position');
  const target = vector(camera.target, 3, -1e9, 1e9, 'camera target');
  if (position.every((value, axis) => value === target[axis])) invalid('camera position');

  return {
    emitters, selectedEmitterId, soloEmitterId, nextEmitterId, noiseSources,
    forces: {
      ...boundedSettings(forces, { gravity: [-10, 10], turbulence: [0, 10], drag: [0, 8] }, 'force'),
      attraction, attractionSourceId,
      forceVariation,
      flowNoise: number(forces.flowNoise ?? 0, ...FORCE_BOUNDS.flowNoise, '3D flow noise'),
      wind: vector(forces.wind, 3, -8, 8, 'wind'),
      seed: integer(forces.seed, 0, 4294967295, 'seed'),
      noise: forceNoise,
      curves: parameterCurves(forces.curves, FORCE_BOUNDS),
      collisions: {
        enabled: boolean(collisions.enabled, 'particle collisions enabled'),
        bounce: number(collisions.bounce, ...BOUNCE_BOUNDS, 'collision bounce'),
        curves: parameterCurves(collisions.curves, { bounce: BOUNCE_BOUNDS }),
      },
      shockwave: {
        curves: parameterCurves(shockwave.curves, SHOCKWAVE_BOUNDS),
        ...boundedSettings(shockwave, SHOCKWAVE_BOUNDS, 'shockwave'),
        enabled: boolean(shockwave.enabled, 'shockwave enabled'),
        center: vector(shockwave.center, 3, -36, 36, 'shockwave center'),
      },
    },
    effects: {
      ...boundedSettings({ metalness: 0.8, roughness: 0.22, ...effects }, EFFECT_BOUNDS, 'camera effect'),
      bokehShape: choice(effects.bokehShape ?? 'round', ['round', 'soft-round', 'hexagonal', 'oval'], 'bokeh shape'),
      bloom: number(effects.bloom ?? 0, 0, 2, 'bloom amount'),
      bloomThreshold: number(effects.bloomThreshold ?? DEFAULT_BLOOM_THRESHOLD, ...BLOOM_THRESHOLD_BOUNDS, 'bloom threshold'),
      referenceDarkening: number(effects.referenceDarkening ?? 60, ...EFFECT_CURVE_BOUNDS.referenceDarkening, 'reference darkening'),
      curves: parameterCurves(effects.curves, EFFECT_CURVE_BOUNDS),
      lighting: choice(effects.lighting ?? 'winter', ['winter', 'studio'], 'reflection lighting'),
      beveled: boolean(effects.beveled ?? false, 'rounded chip edges'),
      ssr: boolean(effects.ssr ?? false, 'screen-space reflections'),
      noise: assignments(effectNoise, EFFECT_NOISE_BOUNDS),
    },
    camera: {
      position, target,
      focalLength: number(camera.focalLength, ...FOCAL_LENGTH_BOUNDS, 'focal length'),
      winter: boolean(camera.winter, 'HDRI backdrop'),
      black: boolean(camera.black ?? false, 'black preview'),
    },
    editor: {
      mode: choice(editor.mode, ['orbit', 'move', 'line', 'outline', 'area'], 'drawing mode'),
      plane: choice(editor.plane, ['xy', 'xz', 'yz', 'camera'], 'drawing plane'),
      planeOffset: number(editor.planeOffset, -12, 12, 'drawing plane offset'),
      drawingShape: drawingShape(editor.drawingShape ?? 'freehand', ['freehand', 'curve', 'circle', 'rectangle'], 'drawing shape'),
      previewQuality: choice(editor.previewQuality ?? 'auto', ['auto', 'full'], 'preview quality'),
      curveOnlyPreview: boolean(editor.curveOnlyPreview ?? false, 'curve-only preview'),
      frameRate: choice(editor.frameRate ?? FPS, [25, FPS], 'frame rate'),
    },
    playback: {
      // The cursor and duration use the simulation's fixed 50 fps timebase.
      frame: integer(playback.frame, 1, durationFrames, 'frame'),
      durationFrames,
      loop: boolean(playback.loop, 'loop setting'),
      playing: boolean(playback.playing, 'playback state'),
    },
    exportBackground: choice(project.exportBackground, ['transparent', 'winter', 'black'], 'export background'),
    exportFormat: choice(project.exportFormat === 'prores' ? 'cineform' : project.exportFormat ?? 'png',
      ['png', 'cineform'], 'export format'),
    embedMovieProject: boolean(project.embedMovieProject ?? true, 'embed project in MOV'),
    exportRenderScale: choice(project.exportRenderScale ?? 100, [100, 150], 'export render scale'),
    // Save the range in the same fixed 50 fps timebase as the playhead. A null Out follows the timeline end.
    exportRange: { firstFrame, lastFrame },
    exportGpuFrames: integer(project.exportGpuFrames ?? DEFAULT_EXPORT_GPU_FRAMES, 1, MAX_EXPORT_GPU_FRAMES, 'GPU frames in flight'),
    printBackground: choice(project.printBackground ?? 'transparent', ['transparent', 'black'], 'print background'),
    exportDofSampling: {
      print: choice(sampling.print ?? 'full', ['preview', 'full', 'high'], 'print DOF sampling'),
      sequence: choice(sampling.sequence ?? 'full', ['preview', 'full', 'high'], 'sequence DOF sampling'),
    },
  };
}

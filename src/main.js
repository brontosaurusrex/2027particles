import './style.css';
import * as THREE from 'three/webgpu';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { createRenderer, WIDTH, HEIGHT } from './renderer.js';
import {
  DEFAULT_CURVE_CURVATURE, EMITTER_LIMIT, FRAME_COUNT, FPS, MAX_CURVE_ANCHORS, MAX_DURATION_FRAMES, MAX_TRAIL_MS,
  MIN_CHIP_SIZE, PALETTES,
  SHOCKWAVE_BOUNDS, SHOCKWAVE_DEFAULTS, STEP, Simulation,
  createEmitter, curveAnchorsFromPoints, curvePoints, emitterRotation, emitterSettings, frameAtRate, frameCountAtRate, outlineDirection,
  polygonFaces, positionOnStroke, primitivePoints, simulationFrameAtRate, strokeDuration, strokePath, validateStroke,
} from './simulation.js';
import {
  ARCHIVE_NAME, FULL_DOF_SAMPLES, HIGH_DOF_SAMPLES, chooseDestination, discardDestination, numberedExportName,
  renderArchive, renderPrintFrame, temporaryExport,
} from './export.js';
import { renderVectorFrame } from './export-svg.js';
import { createExportPreview } from './export-preview.js';
import { playExportChime, prepareExportChime } from './export-sound.js';
import { mountBrightnessEditor, mountCurveEditor } from './brightness-editor.js';
import { curveValue, isParticleCurve } from './parameter-curves.js';
import { mountProjectDraft } from './project-draft.js';
import { mountProjectSlots } from './project-slots.js';
import { readMovieProject } from './mov-project.js';
import { BOUNCE_BOUNDS, COLLISION_DEFAULTS } from './particle-collisions.js';
import { BLOOM_THRESHOLD_BOUNDS, DEFAULT_BLOOM_THRESHOLD, EFFECT_NOISE_BOUNDS, EMITTER_BOUNDS, FORCE_BOUNDS,
  MATERIAL_DEFAULTS, NOISE_DEFAULTS, WIND_KEYS,
  modulationValue } from './modulation.js';
import { createShareLink, readShareLink } from './share.js';
import {
  DEFAULT_EXPORT_GPU_FRAMES, DEFAULT_FOCAL_LENGTH, FOCAL_LENGTH_BOUNDS, MAX_EXPORT_GPU_FRAMES, MAX_FOCUS_DISTANCE,
  encodeProject, readProject,
} from './project.js';

const $ = id => document.getElementById(id);
const stage = $('stage');
const status = $('backend');
const hints = {
  orbit: 'Drag to orbit · Scroll to zoom · Right-drag to pan',
  move: 'Select an emitter and drag in the viewport to move it. Esc cancels the drag.',
  line: 'Drag on the grid to draw an open line.',
  outline: 'Drag on the grid. The last point joins the first.',
  area: 'Drag around a region to fill it with births.',
  shockwave: 'Click the drawing plane to place the shockwave center. Esc cancels.',
};
const planeAngles = { xy: [0, 0, 0], xz: [-90, 0, 0], yz: [0, 90, 0] };
const CURVE_POINT_SPACING = 0.047;
const curveEditHint = 'Drag a point · Shift-click to add · Delete to remove';
const emitterDefaults = emitterSettings();

async function start() {
  const forceWebGL = new URLSearchParams(location.search).get('renderer') === 'webgl';
  const view = await createRenderer(stage, forceWebGL);
  const { renderer, camera } = view;
  camera.filmGauge = 36;
  const orbit = new OrbitControls(camera, renderer.domElement);

  const forces = {
    gravity: 2.2, wind: [0.35, 0, -0.20], turbulence: 0.90, drag: 1.5,
    attraction: 0, attractionSourceId: null, forceVariation: 0, flowNoise: 0, seed: 2027, noise: {},
    curves: {}, collisions: { ...COLLISION_DEFAULTS, curves: {} },
    shockwave: { ...structuredClone(SHOCKWAVE_DEFAULTS), curves: {} },
  };
  const effects = {
    depth: 1, shutter: 90, focus: 9.6, bokehShape: 'round', bloom: 0,
    bloomThreshold: DEFAULT_BLOOM_THRESHOLD,
    ...MATERIAL_DEFAULTS, lighting: 'winter', beveled: true, ssr: true, noise: {}, curves: {}, referenceDarkening: 60,
  };
  const noiseSources = NOISE_DEFAULTS.map(source => ({ ...source, curves: {} }));
  let activeProjectSlot = null;
  const demo = createEmitter(1, 'line', [
    [-2.4, -0.36], [-1.7, -0.12], [-1.05, 0.15], [-0.45, 0.22], [0.2, 0.17],
    [0.85, -0.01], [1.6, -0.25], [2.35, -0.54],
  ]);
  demo.rate = 155;
  demo.drawSpeed = 12.5;
  const emitters = [demo];
  let nextId = 2;
  let selected = demo;
  let soloEmitterId = null;
  let durationFrames = FRAME_COUNT;
  let simulation = new Simulation(forces, emitters, view.particleShapes, visibleEmitterIds(), noiseSources, durationFrames);
  let playing = true;
  let playStart = performance.now();
  let playFrame = 1;
  let frame = 1;
  let activeRate = FPS;
  let frameCount = FRAME_COUNT;
  let dirty = true;
  let ready = false;
  let showHdri = false;
  let black = false;
  let focalLength = DEFAULT_FOCAL_LENGTH;
  let previewFullscreen = false;
  let mode = 'orbit';
  let pickingFocus = false;
  let focusClick;
  let stroke = null;
  let strokeOrigin;
  let rectangleCorner;
  let selectedGuide;
  let emitterDrag;
  let curveAnchors = [];
  let curveEdit = null;
  let exporting = null;
  let printExport = null;
  let downloadURL;
  let downloadDestination;

  const guides = new THREE.Scene();
  const grid = new THREE.GridHelper(36, 72, 0x8d7459, 0x3b4157);
  grid.material.transparent = true;
  grid.material.opacity = 0.43;
  grid.material.depthTest = false;
  const workPlane = new THREE.Group();
  grid.rotateX(Math.PI / 2);
  grid.position.z = -0.002;
  workPlane.add(grid);
  guides.add(workPlane);
  const outlines = new THREE.Group();
  guides.add(outlines);
  const shockwaveMarker = new THREE.LineSegments(new THREE.BufferGeometry().setFromPoints([
    new THREE.Vector3(-.28, 0, 0), new THREE.Vector3(.28, 0, 0),
    new THREE.Vector3(0, -.28, 0), new THREE.Vector3(0, .28, 0),
    new THREE.Vector3(0, 0, -.28), new THREE.Vector3(0, 0, .28),
  ]), new THREE.LineBasicMaterial({ color: 0x87d8be, depthTest: false }));
  shockwaveMarker.visible = false;
  guides.add(shockwaveMarker);
  const animatedOutlines = [];
  const plane = new THREE.Plane();
  const ray = new THREE.Raycaster();
  const zero = new THREE.Vector3();
  const normal = new THREE.Vector3();
  const point = new THREE.Vector3();
  const cameraPoint = new THREE.Vector3();
  const drawingPlane = $('plane');
  const planeOffset = $('plane-offset');
  const drawingShape = $('drawing-shape');
  const finishCurveButton = $('finish-curve');
  const curveEditButton = $('edit-emitter-curve');
  const curveEditActions = $('curve-edit-actions');
  const applyCurveEditButton = $('apply-curve-edit');
  const addCurvePointButton = $('add-curve-point');
  const removeCurvePointButton = $('remove-curve-point');
  const curveHandles = $('curve-handles');
  const curveOnlyPreview = $('curve-only-preview');
  curveOnlyPreview.addEventListener('change', updateGuides);
  const curvatureField = range($('curve-curvature'), 'Curvature', 0, 100, 1, DEFAULT_CURVE_CURVATURE, value => {
    if (!curveEdit) return;
    curveEdit.curvature = value;
    refreshCurveEdit();
  }, '%');

  function setLens(value, keepFraming = false) {
    if (keepFraming) {
      camera.position.sub(orbit.target).multiplyScalar(value / focalLength).add(orbit.target);
    }
    focalLength = value;
    const scale = value / DEFAULT_FOCAL_LENGTH;
    orbit.minDistance = 1.5 * scale;
    orbit.maxDistance = 36 * scale;
    camera.far = Math.max(120, orbit.maxDistance + 60);
    camera.setFocalLength(value);
    orbit.update();
    dirty = true;
  }

  function resetCamera() {
    camera.position.set(3.1, 2.38, 8.85);
    orbit.target.set(0.18, 0.03, 0);
    setLens(DEFAULT_FOCAL_LENGTH);
  }
  resetCamera();

  function emitterVisible(emitter) {
    return soloEmitterId === null ? !emitter.muted : emitter.id === soloEmitterId;
  }

  function visibleEmitterIds() {
    return new Set(emitters.filter(emitterVisible).map(emitter => emitter.id));
  }

  function invalidateSimulation() {
    simulation = new Simulation(forces, emitters, view.particleShapes, visibleEmitterIds(), noiseSources, durationFrames);
    dirty = true;
  }

  function updatePlane() {
    if (stroke) return;
    const cameraPlane = drawingPlane.value === 'camera';
    if (cameraPlane) workPlane.quaternion.copy(camera.quaternion);
    else workPlane.rotation.set(...planeAngles[drawingPlane.value].map(THREE.MathUtils.degToRad));
    normal.set(0, 0, 1).applyQuaternion(workPlane.quaternion);
    const distance = THREE.MathUtils.clamp(Number(planeOffset.value) || 0, -12, 12);
    planeOffset.value = distance;
    workPlane.position.copy(normal).multiplyScalar(distance);
    if (cameraPlane) workPlane.position.add(orbit.target);
    workPlane.updateMatrixWorld(true);
    plane.setFromNormalAndCoplanarPoint(normal, workPlane.position);
    dirty = true;
  }

  function setPointerRay(event) {
    const bounds = stage.getBoundingClientRect();
    const activeCamera = view.frameCamera(simulation, camera, effects, simulationFrameAtRate(frame, activeRate), orbit.target);
    activeCamera.updateMatrixWorld();
    ray.setFromCamera({
      x: (event.clientX - bounds.left) / bounds.width * 2 - 1,
      y: 1 - (event.clientY - bounds.top) / bounds.height * 2,
    }, activeCamera);
    return activeCamera;
  }

  function strokePoint(event) {
    const activeCamera = setPointerRay(event);
    if (Math.abs(ray.ray.direction.dot(normal)) < 0.045) return null;
    if (!ray.ray.intersectPlane(plane, point) || point.distanceToSquared(zero) > 1200) return null;
    const depth = -cameraPoint.copy(point).applyMatrix4(activeCamera.matrixWorldInverse).z;
    if (depth < activeCamera.near || depth > activeCamera.far) return null;
    workPlane.worldToLocal(point);
    return [point.x, point.y];
  }

  function isCurveOnlyPreview() {
    return curveOnlyPreview.checked && !previewFullscreen && !pickingFocus &&
      (Boolean(curveEdit) || stroke?.primitive === 'curve');
  }

  function updateGuides() {
    finishEmitterDrag();
    selectedGuide = null;
    animatedOutlines.length = 0;
    for (const group of [...outlines.children]) {
      group.traverse(object => {
        object.geometry?.dispose();
        object.material?.dispose();
      });
      group.removeFromParent();
    }
    const onlyCurve = isCurveOnlyPreview();
    const entries = onlyCurve ? [] : emitters.filter(emitter => emitter !== curveEdit?.emitter &&
      (emitterVisible(emitter) || (mode === 'move' && emitter === selected)));
    if (stroke?.points.length > 1) entries.push(stroke);
    if (curveEdit) entries.push(curveEdit.preview);
    for (const emitter of entries) {
      const group = new THREE.Group();
      group.position.set(...emitter.position);
      group.quaternion.copy(emitterRotation(emitter));
      const drafting = emitter === stroke || emitter === curveEdit?.preview;
      const active = emitter === selected || drafting;
      const tint = active ? 0xf4c468 : 0x9a907a;
      const animatedDraw = !drafting && emitter.kind !== 'area' && (emitter.noise?.drawSpeed?.amount || emitter.curves?.drawSpeed);
      const path = strokePath(drafting ? { ...emitter, smoothing: 0, drawSpeed: 0 }
        : animatedDraw ? { ...emitter, drawSpeed: 1 } : emitter);
      const duration = drafting ? Infinity : strokeDuration(emitter);
      const animated = Number.isFinite(duration) || animatedDraw;
      const material = new THREE.LineBasicMaterial({
        color: tint, transparent: true, opacity: animated ? 0.3 : 0.9, depthTest: false,
      });
      const vertices = path.vertices.map(([x, y]) => new THREE.Vector3(x, y, 0));
      const geometry = new THREE.BufferGeometry().setFromPoints(vertices);
      const line = new THREE.Line(geometry, material);
      line.renderOrder = 3;
      group.add(line);
      let revealed;
      if (animated) {
        revealed = new THREE.Line(geometry.clone(), material.clone());
        revealed.material.opacity = 0.95;
        revealed.renderOrder = 4;
        group.add(revealed);
      }
      const animatedSmoothing = !drafting && !emitter.primitive && emitter.kind !== 'area' &&
        (emitter.noise?.smoothing?.amount || emitter.curves?.smoothing);
      if (revealed || animatedSmoothing) {
        animatedOutlines.push({ line, revealed, path, duration, tip: 0,
          emitterId: emitter.id, animatedDraw, animatedSmoothing });
      }
      if (!onlyCurve && emitter.kind === 'area' && emitter.points.length >= 3 && (emitter !== stroke || emitter.primitive) &&
          !(emitter === curveEdit?.preview && (curveEdit.issue || curveEdit.drag))) {
        const area = new THREE.BufferGeometry().setFromPoints(vertices.slice(0, -1));
        area.setIndex(polygonFaces(emitter.points).flat());
        const fill = new THREE.Mesh(area, new THREE.MeshBasicMaterial({
          color: tint, transparent: true, opacity: 0.12, side: THREE.DoubleSide, depthTest: false, depthWrite: false,
        }));
        fill.renderOrder = 2;
        group.add(fill);
      }
      outlines.add(group);
      if (emitter === selected) selectedGuide = group;
    }
    if (stroke?.primitive === 'curve' && curveAnchors.length) {
      const positions = curveAnchors.flatMap(([x, y]) => [
        new THREE.Vector3(x - 0.055, y, 0), new THREE.Vector3(x + 0.055, y, 0),
        new THREE.Vector3(x, y - 0.055, 0), new THREE.Vector3(x, y + 0.055, 0),
      ]);
      const markers = new THREE.LineSegments(new THREE.BufferGeometry().setFromPoints(positions),
        new THREE.LineBasicMaterial({ color: 0xffdf9a, depthTest: false }));
      markers.position.set(...stroke.position);
      markers.quaternion.copy(emitterRotation(stroke));
      markers.renderOrder = 5;
      outlines.add(markers);
    }
    dirty = true;
  }

  function updateGuideProgress(simulationFrame) {
    for (const outline of animatedOutlines) {
      const { line, revealed, duration, emitterId, animatedDraw, animatedSmoothing } = outline;
      const emitter = animatedDraw || animatedSmoothing ? simulation.emitters.find(item => item.id === emitterId) : null;
      if (animatedSmoothing && emitter?.currentPath && outline.path !== emitter.currentPath) {
        outline.path = emitter.currentPath;
        line.geometry.dispose();
        line.geometry = new THREE.BufferGeometry().setFromPoints(outline.path.vertices.map(([x, y]) => new THREE.Vector3(x, y, 0)));
        if (revealed) {
          revealed.geometry.dispose();
          revealed.geometry = line.geometry.clone();
        }
        outline.tip = 0;
      }
      if (!revealed) continue;
      const { path, tip } = outline;
      const progress = animatedDraw ? emitter?.reveal ?? 0 : simulationFrame * STEP / duration;
      const { x, y, index } = positionOnStroke(path, progress);
      const positions = revealed.geometry.attributes.position;
      positions.setXYZ(tip, ...path.vertices[tip], 0);
      positions.setXYZ(index, x, y, 0);
      positions.needsUpdate = true;
      revealed.geometry.setDrawRange(0, index + 1);
      outline.tip = index;
    }
  }

  function setMode(value) {
    if (pickingFocus) setPickingFocus(false);
    if (mode !== value) discardCurve();
    const wasEditing = mode === 'move' || mode === 'edit-curve';
    if (curveEdit && value !== 'edit-curve') {
      const { drag } = curveEdit;
      curveEdit = null;
      if (drag && canvas.hasPointerCapture(drag.pointerId)) canvas.releasePointerCapture(drag.pointerId);
    }
    mode = value;
    const moving = mode === 'move';
    const editing = mode === 'edit-curve';
    const placing = mode === 'shockwave';
    const drawing = mode !== 'orbit' && !moving && !editing && !placing;
    orbit.enabled = previewFullscreen || mode === 'orbit';
    workPlane.visible = drawing || placing;
    outlines.visible = drawing || moving || editing;
    if (moving || wasEditing || editing) updateGuides();
    drawingShape.disabled = !drawing;
    for (const primitive of ['circle', 'rectangle']) {
      drawingShape.querySelector(`[value=${primitive}]`).disabled = mode === 'line';
    }
    if (drawingShape.selectedOptions[0]?.disabled) drawingShape.value = 'freehand';
    stage.dataset.draw = String(drawing || placing || editing);
    stage.dataset.move = String(moving);
    curveEditActions.hidden = curveHandles.hidden = !editing;
    curveEditButton.setAttribute('aria-pressed', String(editing));
    document.querySelectorAll('[data-mode]').forEach(button =>
      button.setAttribute('aria-pressed', String(button.dataset.mode === mode)));
    showDrawingHint();
    dirty = true;
  }

  function showDrawingHint() {
    if (pickingFocus) {
      $('hint').textContent = 'Click a particle to set focus. Esc cancels.';
      return;
    }
    if (curveEdit) {
      const { adding, issue, selectedIndex } = curveEdit;
      $('hint').textContent = issue || (adding
        ? (selectedIndex < 0 ? 'Click to start on the nearest segment. Apply curve to save.' :
          `Click to add after point ${selectedIndex + 1}. Apply curve to save.`)
        : curveEditHint);
      return;
    }
    const primitive = !drawingShape.disabled && drawingShape.value;
    const primitiveHints = {
      circle: 'Drag from the center to set the circle radius.',
      rectangle: 'Drag from the center to size the rectangle. Hold Shift for a square.',
      curve: 'Click points to draw a curve. Press Enter to finish.',
    };
    $('hint').textContent = primitiveHints[primitive] ?? hints[mode];
  }

  document.querySelectorAll('[data-mode]').forEach(button =>
    button.addEventListener('click', () => setMode(button.dataset.mode)));
  drawingShape.addEventListener('change', () => {
    discardCurve();
    showDrawingHint();
  });
  function changePlane() {
    discardCurve();
    updatePlane();
  }
  drawingPlane.addEventListener('change', changePlane);
  planeOffset.addEventListener('change', changePlane);
  $('reset-view').addEventListener('click', () => {
    resetCamera();
    focalLengthInput.setValue(focalLength);
  });
  const viewport = $('viewport');
  const fullscreen = $('fullscreen');
  fullscreen.disabled = !document.fullscreenEnabled;
  async function toggleFullscreen() {
    try {
      if (document.fullscreenElement === viewport) await document.exitFullscreen();
      else await viewport.requestFullscreen();
    } catch {
      $('hint').textContent = 'Fullscreen is unavailable in this browser window.';
    }
  }
  fullscreen.addEventListener('click', toggleFullscreen);
  document.addEventListener('fullscreenchange', () => {
    const active = document.fullscreenElement === viewport;
    if (previewFullscreen === active) return;
    previewFullscreen = active;
    if (pickingFocus) setPickingFocus(false);
    orbit.enabled = active || mode === 'orbit';
    if (active) {
      finishEmitterDrag();
      discardCurve();
      if (curveEdit) setMode(curveEdit.previousMode);
    }
    fullscreen.setAttribute('aria-pressed', String(active));
    (active ? viewport : fullscreen).focus({ preventScroll: true });
    dirty = true;
  });
  orbit.addEventListener('change', () => {
    if (drawingPlane.value === 'camera') updatePlane();
    dirty = true;
  });
  updatePlane();
  setMode('orbit');

  const canvas = renderer.domElement;
  canvas.tabIndex = -1;

  function startCurveEdit() {
    if (!ready || selected?.primitive !== 'curve') return;
    if (curveEdit) {
      finishCurveEdit();
      return;
    }
    discardCurve();
    finishEmitterDrag();
    pause();
    const curvature = selected.curvature ?? DEFAULT_CURVE_CURVATURE;
    const anchors = selected.anchors?.map(anchor => [...anchor]) ??
      curveAnchorsFromPoints(selected.points, selected.kind !== 'line', curvature);
    const transform = new THREE.Object3D();
    transform.position.fromArray(selected.position);
    transform.quaternion.copy(emitterRotation(selected));
    transform.updateMatrixWorld(true);
    const facing = new THREE.Vector3(0, 0, 1).applyQuaternion(transform.quaternion);
    curveEdit = {
      emitter: selected, preview: { ...selected }, anchors, curvature, transform, facing,
      plane: new THREE.Plane().setFromNormalAndCoplanarPoint(facing, transform.position),
      previousMode: mode, selectedIndex: -1, drag: null, issue: '', changed: false, adding: false,
    };
    curvatureField.setValue(curvature);
    syncCurveEditControls();
    setMode('edit-curve');
    canvas.focus({ preventScroll: true });
  }

  function syncCurveEditControls() {
    const minCount = curveEdit.emitter.kind === 'line' ? 2 : 3;
    applyCurveEditButton.disabled = Boolean(curveEdit.issue);
    const atLimit = curveEdit.anchors.length >= MAX_CURVE_ANCHORS;
    if (atLimit) curveEdit.adding = false;
    addCurvePointButton.disabled = atLimit;
    addCurvePointButton.setAttribute('aria-pressed', String(curveEdit.adding));
    removeCurvePointButton.disabled = curveEdit.selectedIndex < 0 || curveEdit.anchors.length <= minCount;
    curvatureField.input.disabled = curveEdit.anchors.length < 3;
    curvatureField.input.title = curvatureField.input.disabled ? 'Add a third point to bend the curve.' :
      '0% joins control points with straight segments. 100% uses the default smooth spline.';
  }

  function finishCurveEdit(apply = false) {
    if (!curveEdit || (apply && curveEdit.issue)) return;
    const { emitter, anchors, curvature, preview, previousMode } = curveEdit;
    const changed = hasCurveEditChanges();
    if (apply && changed) {
      const issue = validateStroke(emitter.kind, preview.points);
      if (issue) {
        curveEdit.issue = issue;
        syncCurveEditControls();
        showDrawingHint();
        return;
      }
      emitter.points = preview.points;
      emitter.anchors = anchors;
      if (curvature === DEFAULT_CURVE_CURVATURE) delete emitter.curvature;
      else emitter.curvature = curvature;
      invalidateSimulation();
    }
    setMode(previousMode);
    if (apply && changed) draft.save();
  }

  function hasCurveEditChanges() {
    return curveEdit.changed || curveEdit.curvature !== (curveEdit.emitter.curvature ?? DEFAULT_CURVE_CURVATURE);
  }

  function curveEditPoint(event) {
    const activeCamera = setPointerRay(event);
    if (Math.abs(ray.ray.direction.dot(curveEdit.facing)) < 0.045 || !ray.ray.intersectPlane(curveEdit.plane, point)) return null;
    const depth = -cameraPoint.copy(point).applyMatrix4(activeCamera.matrixWorldInverse).z;
    if (depth < activeCamera.near || depth > activeCamera.far) return null;
    curveEdit.transform.worldToLocal(point);
    return [point.x, point.y];
  }

  function drawCurveHandles(activeCamera) {
    const { anchors, transform, selectedIndex } = curveEdit;
    if (curveHandles.children.length !== anchors.length) {
      curveHandles.replaceChildren(...anchors.map(() => document.createElement('span')));
    }
    const positions = anchors.map(([x, y], index) => {
      transform.localToWorld(point.set(x, y, 0));
      const depth = -cameraPoint.copy(point).applyMatrix4(activeCamera.matrixWorldInverse).z;
      point.project(activeCamera);
      const marker = curveHandles.children[index];
      marker.hidden = depth < activeCamera.near || depth > activeCamera.far || Math.abs(point.x) > 1 || Math.abs(point.y) > 1;
      marker.style.left = `${(point.x + 1) * 50}%`;
      marker.style.top = `${(1 - point.y) * 50}%`;
      marker.dataset.selected = String(index === selectedIndex);
      return marker.hidden ? null : [(point.x + 1) / 2, (1 - point.y) / 2];
    });
    return positions;
  }

  function refreshCurveEdit() {
    const { anchors, preview, drag, curvature, emitter, selectedIndex } = curveEdit;
    const points = hasCurveEditChanges() ? curvePoints(anchors, preview.kind !== 'line', curvature) : emitter.points;
    const tooClose = ([x, y], index) => anchors.some(([a, b], other) => other !== index &&
      (x - a) ** 2 + (y - b) ** 2 < CURVE_POINT_SPACING ** 2);
    const crowded = drag ? tooClose(anchors[selectedIndex], selectedIndex) : anchors.some(tooClose);
    curveEdit.issue = points.some(([x, y]) => Math.abs(x) > 90 || Math.abs(y) > 90) ? 'Move the point closer to the emitter.' :
      crowded ? 'Keep control points a little farther apart.' : (drag ? '' : validateStroke(preview.kind, points));
    preview.points = points;
    syncCurveEditControls();
    showDrawingHint();
    updateGuides();
  }

  function nearestCurveInsertion(local, { anchors, preview, curvature }) {
    const closed = preview.kind !== 'line';
    const samples = curvePoints(anchors, closed, curvature);
    const intervals = samples.length - Number(!closed);
    const segments = anchors.length - Number(!closed);
    let best = Infinity;
    let insert = 1;
    for (let index = 0; index < intervals; index++) {
      const [x, y] = samples[index];
      const [right, top] = samples[(index + 1) % samples.length];
      const dx = right - x, dy = top - y;
      const length = dx * dx + dy * dy;
      const t = length ? THREE.MathUtils.clamp(((local[0] - x) * dx + (local[1] - y) * dy) / length, 0, 1) : 0;
      const distance = (local[0] - x - t * dx) ** 2 + (local[1] - y - t * dy) ** 2;
      if (distance < best) {
        best = distance;
        insert = Math.floor(index * segments / intervals) + 1;
      }
    }
    return insert;
  }

  function addCurveEditPoint(local) {
    const { anchors, selectedIndex } = curveEdit;
    if (anchors.length >= MAX_CURVE_ANCHORS) {
      $('hint').textContent = `A curve can have up to ${MAX_CURVE_ANCHORS} control points.`;
      return;
    }
    if (anchors.some(([x, y]) => Math.hypot(local[0] - x, local[1] - y) < CURVE_POINT_SPACING)) return;
    const insert = selectedIndex < 0 ? nearestCurveInsertion(local, curveEdit) : selectedIndex + 1;
    anchors.splice(insert, 0, local);
    curveEdit.selectedIndex = insert;
    curveEdit.changed = true;
    refreshCurveEdit();
  }

  function removeCurveEditPoint() {
    if (!curveEdit || removeCurvePointButton.disabled) return;
    const { anchors, selectedIndex } = curveEdit;
    anchors.splice(selectedIndex, 1);
    curveEdit.selectedIndex = Math.min(selectedIndex, anchors.length - 1);
    curveEdit.changed = true;
    refreshCurveEdit();
  }

  function startCurvePointDrag(event) {
    if (curveEdit.drag) return;
    const activeCamera = setPointerRay(event);
    const bounds = stage.getBoundingClientRect();
    if (event.shiftKey || curveEdit.adding) {
      const local = curveEditPoint(event);
      if (local) addCurveEditPoint(local);
      else $('hint').textContent = 'Orbit to face the curve’s plane before editing points.';
      return;
    }
    let nearest = 14 ** 2;
    let hit = -1;
    drawCurveHandles(activeCamera).forEach((position, index) => {
      if (!position) return;
      const [x, y] = position;
      const distance = (bounds.left + x * bounds.width - event.clientX) ** 2 +
        (bounds.top + y * bounds.height - event.clientY) ** 2;
      if (distance < nearest) { nearest = distance; hit = index; }
    });
    curveEdit.selectedIndex = hit;
    syncCurveEditControls();
    dirty = true;
    if (hit < 0) return;
    const local = curveEditPoint(event);
    if (!local) {
      $('hint').textContent = 'Orbit to face the curve’s plane before dragging points.';
      return;
    }
    const [x, y] = curveEdit.anchors[hit];
    curveEdit.drag = { pointerId: event.pointerId, offset: [x - local[0], y - local[1]] };
    canvas.setPointerCapture(event.pointerId);
  }

  function moveCurvePoint(event) {
    const local = curveEditPoint(event);
    if (!local) return;
    const { anchors, selectedIndex, drag } = curveEdit;
    const next = local.map((value, axis) => THREE.MathUtils.clamp(value + drag.offset[axis], -90, 90));
    const previous = anchors[selectedIndex];
    if (Math.hypot(next[0] - previous[0], next[1] - previous[1]) < 1e-9) return;
    anchors[selectedIndex] = next;
    curveEdit.changed = true;
    refreshCurveEdit();
  }

  curveEditButton.addEventListener('click', startCurveEdit);
  applyCurveEditButton.addEventListener('click', () => finishCurveEdit(true));
  $('cancel-curve-edit').addEventListener('click', () => finishCurveEdit());
  addCurvePointButton.addEventListener('click', () => {
    curveEdit.adding = !curveEdit.adding;
    syncCurveEditControls();
    showDrawingHint();
    canvas.focus({ preventScroll: true });
  });
  removeCurvePointButton.addEventListener('click', removeCurveEditPoint);

  function startEmitterDrag(event) {
    if (!selectedGuide || emitterDrag) return;
    setPointerRay(event);
    const origin = selectedGuide.position.clone();
    const dragPlane = new THREE.Plane().setFromNormalAndCoplanarPoint(camera.getWorldDirection(new THREE.Vector3()), origin);
    const start = ray.ray.intersectPlane(dragPlane, new THREE.Vector3());
    if (!start) return;
    pause();
    emitterDrag = { pointerId: event.pointerId, plane: dragPlane, start, origin, emitter: selected, guide: selectedGuide };
    canvas.setPointerCapture(event.pointerId);
    event.preventDefault();
  }

  function moveEmitterDrag(event) {
    setPointerRay(event);
    const { plane, start, origin, guide, emitter } = emitterDrag;
    if (!ray.ray.intersectPlane(plane, point)) return;
    const limit = emitter.primitive === 'curve' ? 40 : 36;
    guide.position.copy(point).sub(start).add(origin).clampScalar(-limit, limit);
    dirty = true;
  }

  function finishEmitterDrag(commit = false) {
    if (!emitterDrag) return;
    const { pointerId, emitter, guide } = emitterDrag;
    emitterDrag = null;
    if (canvas.hasPointerCapture(pointerId)) canvas.releasePointerCapture(pointerId);
    if (commit && !guide.position.equals(new THREE.Vector3(...emitter.position))) {
      emitter.position = guide.position.toArray();
      updateInspector();
      invalidateSimulation();
    } else {
      guide.position.fromArray(emitter.position);
    }
    dirty = true;
  }

  finishCurveButton.addEventListener('click', finishCurve);
  canvas.addEventListener('pointerdown', event => {
    if (pickingFocus) {
      if (event.button !== 0) return;
      event.preventDefault();
      const rect = canvas.getBoundingClientRect();
      focusClick = { x: event.clientX - rect.left, y: event.clientY - rect.top, width: rect.width, height: rect.height };
      dirty = true;
      return;
    }
    if (previewFullscreen || mode === 'orbit' || (stroke && stroke.primitive !== 'curve') || event.button !== 0) return;
    if (curveEdit) {
      event.preventDefault();
      canvas.focus({ preventScroll: true });
      startCurvePointDrag(event);
      return;
    }
    if (mode === 'move') {
      startEmitterDrag(event);
      return;
    }
    if (mode !== 'shockwave' && emitters.length >= EMITTER_LIMIT) {
      $('hint').textContent = `Delete an emitter before adding another. Maximum ${EMITTER_LIMIT}.`;
      return;
    }
    if (drawingPlane.value === 'camera') updatePlane();
    const first = strokePoint(event);
    if (!first) {
      $('hint').textContent = drawingPlane.value === 'camera'
        ? 'Move the camera or adjust Offset to bring the drawing plane into view.'
        : 'Choose another plane or orbit until the grid faces the camera.';
      return;
    }
    event.preventDefault();
    pause();
    if (mode === 'shockwave') {
      forces.shockwave.center = workPlane.localToWorld(new THREE.Vector3(...first, 0)).toArray();
      forces.shockwave.enabled = true;
      syncShockwave();
      setMode('orbit');
      invalidateSimulation();
      return;
    }
    if (!stroke) {
      showDrawingHint();
      const rotation = workPlane.rotation.toArray().slice(0, 3).map(THREE.MathUtils.radToDeg);
      stroke = createEmitter(nextId, mode, [first], workPlane.position.toArray(), rotation, emitters.at(-1));
      if (drawingShape.value !== 'freehand') stroke.primitive = drawingShape.value;
    }
    if (stroke.primitive === 'curve') {
      canvas.focus({ preventScroll: true });
      if (curveAnchors.length >= MAX_CURVE_ANCHORS) {
        $('hint').textContent = `A curve can have up to ${MAX_CURVE_ANCHORS} control points.`;
        return;
      }
      if (curveAnchors.some(([x, y]) => Math.hypot(first[0] - x, first[1] - y) < CURVE_POINT_SPACING)) return;
      curveAnchors.push(first);
      refreshCurve();
      $('hint').textContent = 'Enter to finish · Backspace to undo a point · Esc to cancel.';
      return;
    }
    strokeOrigin = first;
    if (stroke.primitive) stroke.points = [];
    canvas.setPointerCapture(event.pointerId);
  });
  canvas.addEventListener('pointermove', event => {
    if (pickingFocus) return;
    if (curveEdit) {
      if (curveEdit.drag?.pointerId === event.pointerId) moveCurvePoint(event);
      return;
    }
    if (emitterDrag?.pointerId === event.pointerId) {
      moveEmitterDrag(event);
      return;
    }
    if (stroke?.primitive === 'curve') {
      if (event.pointerType === 'mouse') refreshCurve(strokePoint(event));
      return;
    }
    if (!stroke || !canvas.hasPointerCapture(event.pointerId)) return;
    const next = strokePoint(event);
    if (!next) return;
    if (updateStroke(next, 0.047, event.shiftKey)) updateGuides();
  });
  canvas.addEventListener('pointerleave', () => {
    if (stroke?.primitive === 'curve') refreshCurve();
  });

  function refreshCurve(cursor) {
    const useCursor = cursor && curveAnchors.length < MAX_CURVE_ANCHORS &&
      curveAnchors.every(([x, y]) => Math.hypot(cursor[0] - x, cursor[1] - y) >= CURVE_POINT_SPACING);
    const anchors = useCursor ? [...curveAnchors, cursor] : curveAnchors;
    stroke.points = curvePoints(anchors, stroke.kind !== 'line');
    finishCurveButton.hidden = false;
    finishCurveButton.disabled = curveAnchors.length < (stroke.kind === 'line' ? 2 : 3);
    updateGuides();
  }

  function resetStroke() {
    stroke = null;
    rectangleCorner = null;
    curveAnchors = [];
    finishCurveButton.hidden = true;
    updatePlane();
  }

  function discardCurve() {
    if (stroke?.primitive !== 'curve') return;
    resetStroke();
    showDrawingHint();
    updateGuides();
  }

  function finishCurve() {
    if (stroke?.primitive !== 'curve' || finishCurveButton.disabled) return;
    refreshCurve();
    commitStroke(true);
  }

  function updateStroke(next, spacing, shift) {
    if (stroke.primitive) {
      if (stroke.primitive === 'rectangle') rectangleCorner = next;
      stroke.points = primitivePoints(stroke.primitive, strokeOrigin, next, shift);
      return true;
    }
    const last = stroke.points.at(-1);
    if (stroke.points.length >= 512 || Math.hypot(next[0] - last[0], next[1] - last[1]) < spacing) return false;
    stroke.points.push(next);
    return true;
  }

  canvas.addEventListener('pointerup', event => {
    if (curveEdit?.drag?.pointerId === event.pointerId) {
      moveCurvePoint(event);
      curveEdit.drag = null;
      if (curveEdit.changed) refreshCurveEdit();
      return;
    }
    if (emitterDrag?.pointerId === event.pointerId) {
      moveEmitterDrag(event);
      finishEmitterDrag(true);
      return;
    }
    if (!stroke || stroke.primitive === 'curve' || !canvas.hasPointerCapture(event.pointerId)) return;
    const next = strokePoint(event);
    if (next) updateStroke(next, 0.025, event.shiftKey);
    if (!stroke.primitive && stroke.kind !== 'line' && stroke.points.length > 2) {
      const first = stroke.points[0];
      const end = stroke.points.at(-1);
      if (Math.hypot(end[0] - first[0], end[1] - first[1]) < 0.12) stroke.points.pop();
    }
    commitStroke();
  });

  function commitStroke(keepOnError = false) {
    const issue = validateStroke(stroke.kind, stroke.points);
    if (issue) {
      $('hint').textContent = issue;
      if (keepOnError) return;
    } else {
      nextId++;
      const count = stroke.points.length;
      const center = stroke.points.reduce((sum, [x, y]) => [sum[0] + x / count, sum[1] + y / count], [0, 0]);
      stroke.points = stroke.points.map(([x, y]) => [x - center[0], y - center[1]]);
      if (stroke.primitive === 'curve') {
        stroke.anchors = curveAnchors.map(([x, y]) => [x - center[0], y - center[1]]);
      }
      stroke.position = workPlane.localToWorld(new THREE.Vector3(...center, 0)).toArray();
      emitters.push(stroke);
      selected = stroke;
      updateInspector();
      invalidateSimulation();
      showDrawingHint();
    }
    resetStroke();
    updateGuides();
  }
  canvas.addEventListener('lostpointercapture', event => {
    if (curveEdit?.drag?.pointerId === event.pointerId) {
      curveEdit.drag = null;
      if (curveEdit.changed) refreshCurveEdit();
      return;
    }
    if (emitterDrag?.pointerId === event.pointerId) finishEmitterDrag();
    if (!stroke || stroke.primitive === 'curve') return;
    resetStroke();
    updateGuides();
  });

  const noiseDialog = $('noise-dialog');
  const noiseChannel = $('noise-channel');
  const noiseAmount = range($('noise-depth'), 'Amount (% of range)', 0, 100, 1, 10, () => {}, '%');
  const noiseControls = new Set();
  let editingNoise;

  function attachNoise(field, owner, key, bounds, onChange, format = field.format) {
    const { row, input, output, label } = field;
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'noise-control';
    button.setAttribute('aria-label', `${label} noise`);
    const wrapper = document.createElement('div');
    wrapper.className = 'noise-row';
    row.before(wrapper);
    wrapper.append(row, button);
    const control = { button, input, output, owner, key, bounds, format };
    function refresh() {
      const assignment = owner.noise?.[key];
      button.dataset.assigned = String(!!assignment);
      button.textContent = assignment ? `Noise ${assignment.channel + 1}` : 'Noise';
      if (!assignment) output.value = format(input.valueAsNumber);
    }
    control.refresh = refresh;
    noiseControls.add(control);
    refresh();
    button.addEventListener('click', () => {
      const assignment = owner.noise?.[key];
      editingNoise = { owner, key, onChange, refresh };
      $('noise-title').textContent = `${label} noise`;
      noiseChannel.value = assignment ? String(assignment.channel) : '';
      noiseAmount.setValue(assignment?.amount ?? 10);
      noiseAmount.input.disabled = !noiseChannel.value;
      noiseDialog.showModal();
    });
    return control;
  }

  noiseChannel.addEventListener('change', () => { noiseAmount.input.disabled = !noiseChannel.value; });
  $('cancel-noise').addEventListener('click', () => noiseDialog.close());
  $('noise-form').addEventListener('submit', event => {
    event.preventDefault();
    const { owner, key, onChange, refresh } = editingNoise;
    owner.noise ??= {};
    const amount = noiseAmount.input.valueAsNumber;
    if (noiseChannel.value && amount) owner.noise[key] = { channel: Number(noiseChannel.value), amount };
    else delete owner.noise[key];
    refresh();
    onChange();
    noiseDialog.close();
  });

  const curveDialog = $('curve-dialog');
  const curveControls = new Set();
  let editingCurve;

  function attachCurve(field, owner, key, onChange, particleAge = false) {
    const { row, input, label, suffix } = field;
    const axis = particleAge ? 'particle lifetime' : 'animation time';
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'curve-control';
    button.textContent = 'L';
    button.title = `Edit ${label} over ${axis}`;
    button.setAttribute('aria-label', button.title);
    if (!row.parentElement.classList.contains('noise-row')) {
      const wrapper = document.createElement('div');
      wrapper.className = 'noise-row';
      row.before(wrapper);
      wrapper.append(row);
    }
    row.parentElement.append(button);
    const refresh = () => {
      button.dataset.assigned = String(Boolean(owner.curves?.[key]));
      button.disabled = !ready;
    };
    curveControls.add({ button, refresh });
    refresh();
    button.addEventListener('click', () => {
      const assigned = owner.curves?.[key];
      const base = input.valueAsNumber;
      const editor = $('curve-editor');
      editor.replaceChildren();
      $('curve-title').textContent = `${label} curve`;
      $('curve-axis').textContent = particleAge ? 'Particle lifetime · Birth to death' : 'Animation time · First to last frame';
      $('clear-curve').disabled = !assigned;
      editingCurve = { owner, key, onChange, refresh, values: assigned ?? Array(5).fill(base) };
      const graph = mountCurveEditor(editor, values => { editingCurve.values = values; }, {
        label, axis, min: Number(input.min), max: Math.max(Number(input.max), ...(assigned ?? [])),
        step: Number(input.step), suffix, base,
      });
      graph.setCurve(editingCurve.values);
      curveDialog.showModal();
    });
  }

  function saveCurve(clear) {
    const { owner, key, values, onChange, refresh } = editingCurve;
    owner.curves ??= {};
    if (clear) delete owner.curves[key];
    else owner.curves[key] = values;
    refresh();
    onChange();
    curveDialog.close();
    if (ready) draft.save();
  }

  $('clear-curve').addEventListener('click', () => saveCurve(true));
  $('cancel-curve').addEventListener('click', () => curveDialog.close());
  $('curve-form').addEventListener('submit', event => {
    event.preventDefault();
    saveCurve(false);
  });

  function updateNoiseReadouts(signals) {
    for (const control of noiseControls) {
      if (!control.button.isConnected) {
        noiseControls.delete(control);
        continue;
      }
      const { owner, key, bounds, input, output, format } = control;
      const assignment = owner.noise?.[key];
      if (owner.curves?.[key]) {
        output.value = format(input.valueAsNumber);
        continue;
      }
      if (!assignment) continue;
      const value = modulationValue(input.valueAsNumber, assignment, bounds, signals);
      output.value = format(Number(value.toFixed(3)));
    }
  }

  const sourceFields = noiseSources.flatMap((source, index) => {
    const section = document.createElement('fieldset');
    section.className = 'noise-source';
    const legend = document.createElement('legend');
    legend.textContent = `Noise ${index + 1}`;
    section.append(legend);
    $('noise-sources').append(section);
    const fields = [
      range(section, `Noise ${index + 1} rate`, 0.05, 8, 0.05, source.rate, value => {
        source.rate = value;
        invalidateSimulation();
      }, ' Hz'),
      range(section, `Noise ${index + 1} detail`, 0, 100, 1, source.detail, value => {
        source.detail = value;
        invalidateSimulation();
      }, '%'),
    ];
    attachCurve(fields[0], source, 'rate', invalidateSimulation);
    attachCurve(fields[1], source, 'detail', invalidateSimulation);
    return fields;
  });

  const brightnessEditor = mountBrightnessEditor($('brightness'), curve => {
    if (!selected) return;
    selected.brightness = curve;
    invalidateSimulation();
  });
  const soloButton = $('solo-emitter');
  const muteButton = $('mute-emitter');
  const attractionSource = $('attraction-source');
  function emitterLabel(emitter) {
    if (emitter.id === demo.id) return 'Demo line';
    const name = emitter.primitive ? `${emitter.primitive} ${emitter.kind}` : emitter.kind;
    return `${name[0].toUpperCase() + name.slice(1)} ${emitter.id}`;
  }
  function updateEmitterMenu() {
    const menu = $('emitters');
    menu.replaceChildren(...emitters.map(emitter => {
      const visibility = emitter.id === soloEmitterId ? ' · Solo' : emitter.muted ? ' · Muted' : '';
      return new Option(emitterLabel(emitter) + visibility, emitter.id, false, emitter === selected);
    }));
    attractionSource.replaceChildren(new Option('All emitters', ''),
      ...emitters.map(emitter => new Option(emitterLabel(emitter), emitter.id)));
    attractionSource.value = forces.attractionSourceId ?? '';
    attractionSource.disabled = !emitters.length;
    if (!selected) menu.add(new Option('Draw an emitter', ''));
    menu.disabled = !selected;
    $('emitter-controls').hidden = !selected;
    curveEditButton.hidden = selected?.primitive !== 'curve';
    soloButton.setAttribute('aria-pressed', String(soloEmitterId === selected?.id));
    muteButton.setAttribute('aria-pressed', String(!!selected?.muted));
    $('duplicate-emitter').disabled = emitters.length >= EMITTER_LIMIT;
  }

  function updateInspector() {
    updateEmitterMenu();
    if (!selected) return;
    const emission = $('emission');
    emission.replaceChildren();
    for (const control of curveControls) if (!control.button.isConnected) curveControls.delete(control);
    const palette = document.createElement('select');
    palette.setAttribute('aria-label', 'Palette');
    palette.replaceChildren(...Object.entries(PALETTES).map(([value, { label }]) => new Option(label, value)));
    palette.value = selected.palette;
    palette.addEventListener('change', () => {
      selected.palette = palette.value;
      invalidateSimulation();
    });
    const paletteRow = document.createElement('label');
    paletteRow.className = 'select-row';
    paletteRow.append('Palette', palette);
    emission.append(paletteRow);
    for (const [label, key, min, max, step, suffix, title] of [
      ['Rate / sec', 'rate', 0, 400, 1], ['Lifetime (s)', 'lifetime', ...EMITTER_BOUNDS.lifetime, 0.1],
      ['Lifetime variation', 'lifetimeVariation', 0, 100, 1, '%'],
      ['Chip size', 'size', MIN_CHIP_SIZE, 0.3, 0.001], ['Size variation', 'sizeVariation', 0, 150, 1, '%'],
      ['Launch speed', 'speed', 0, 10, 0.1],
      ['Speed variation', 'speedVariation', 0, 200, 1, '%', 'Random variation above and below launch speed, with a minimum of zero.'],
      ['Birth scatter', 'birthScatter', 0, 1, 0.01],
      ['Welding sparks', 'weldingSparks', 0, 100, 1, '%', 'Chance to spawn a tiny, short-lived spark at each birth.'],
      ['Launch spread', 'launchSpread', 0, 200, 1, '%', '0% is a jet. 100% is the default spread.'],
      ['Hue variation', 'hueVariation', 0, 180, 1, '°'],
      ['Brightness variation', 'brightnessVariation', 0, 100, 1, '%', 'Varies the brightness of each particle across its lifetime.'],
      ['Sparkle amount', 'sparkleAmount', 0, 100, 1, '%', 'Controls how many particles and burst sparks can flash with a star-shaped glint.'],
      ['Rotation speed', 'rotationSpeed', 0, 360, 1, '°/s'],
      ['Rotation variation', 'rotationVariation', 0, 100, 1, '%'],
      ['Split chance', 'splitChance', 0, 100, 1, '%'],
      ['Burst size variation', 'burstSizeVariation', 0, 100, 1, '%', 'Six sparks at 0%. At 100%, bursts expand farther in 3D and make 16–32 sparks when space allows.'],
      ['Trail length', 'trail', 0, MAX_TRAIL_MS, 10, ' ms'],
      ['Trail width', 'trailWidth', 0, 300, 1, '%'],
      ['Trail length variation', 'trailLengthVariation', 0, 100, 1, '%'],
      ['Trail width variation', 'trailWidthVariation', 0, 100, 1, '%'],
    ]) {
      const field = range(emission, label, min, max, step, selected[key], value => {
        selected[key] = value;
        invalidateSimulation();
      }, suffix, emitterDefaults[key]);
      attachNoise(field, selected, key, EMITTER_BOUNDS[key], invalidateSimulation);
      attachCurve(field, selected, key, invalidateSimulation, isParticleCurve(key));
      if (title) field.input.title = title;
    }
    const trailStyle = document.createElement('select');
    trailStyle.setAttribute('aria-label', 'Trail style');
    trailStyle.replaceChildren(new Option('Ribbon', 'ribbon'), new Option('Particles', 'particles'));
    trailStyle.value = selected.trailStyle;
    trailStyle.addEventListener('change', () => {
      selected.trailStyle = trailStyle.value;
      invalidateSimulation();
    });
    const trailStyleRow = document.createElement('label');
    trailStyleRow.className = 'select-row';
    trailStyleRow.append('Trail style', trailStyle);
    emission.append(trailStyleRow);

    const trailOnly = document.createElement('input');
    trailOnly.type = 'checkbox';
    trailOnly.checked = selected.trailOnly;
    trailOnly.addEventListener('change', () => {
      selected.trailOnly = trailOnly.checked;
      invalidateSimulation();
    });
    const trailRow = document.createElement('label');
    trailRow.className = 'check';
    trailRow.append(trailOnly, 'Trail only');
    emission.append(trailRow);
    if (selected.kind !== 'area') {
      if (!selected.primitive) {
        const smoothing = range(emission, 'Smoothing', 0, 100, 1, selected.smoothing, value => {
          selected.smoothing = value;
          updateGuides();
          invalidateSimulation();
        }, '%', emitterDefaults.smoothing);
        attachNoise(smoothing, selected, 'smoothing', EMITTER_BOUNDS.smoothing, invalidateSimulation);
        attachCurve(smoothing, selected, 'smoothing', () => { updateGuides(); invalidateSimulation(); });
      }
      const direction = document.createElement('select');
      direction.setAttribute('aria-label', 'Draw direction');
      const revealRate = range(emission, 'Draw speed', 0, 100, 0.5, selected.drawSpeed, value => {
        selected.drawSpeed = value;
        direction.disabled = value === 0 && !selected.noise?.drawSpeed && !selected.curves?.drawSpeed;
        updateGuides();
        invalidateSimulation();
      }, '%/s', emitterDefaults.drawSpeed);
      attachNoise(revealRate, selected, 'drawSpeed', EMITTER_BOUNDS.drawSpeed, () => {
        direction.disabled = selected.drawSpeed === 0 && !selected.noise?.drawSpeed && !selected.curves?.drawSpeed;
        updateGuides();
        invalidateSimulation();
      });
      attachCurve(revealRate, selected, 'drawSpeed', () => {
        direction.disabled = selected.drawSpeed === 0 && !selected.noise?.drawSpeed && !selected.curves?.drawSpeed;
        updateGuides();
        invalidateSimulation();
      });
      revealRate.input.title = 'Percentage of the stroke revealed per second. Set to 0 for continuous emission along the whole stroke.';
      const line = selected.kind === 'line';
      const options = line ? [['Forward', 'as-drawn'], ['Reverse', 'reverse']] :
        [['Clockwise', 'clockwise'], ['Counterclockwise', 'counterclockwise']];
      direction.replaceChildren(...options.map(([label, value]) => new Option(label, value)));
      direction.value = selected.drawDirection;
      if (!direction.value) direction.value = line ? 'as-drawn' : outlineDirection(selected.points);
      direction.disabled = selected.drawSpeed === 0 && !selected.noise?.drawSpeed && !selected.curves?.drawSpeed;
      direction.addEventListener('change', () => {
        selected.drawDirection = direction.value;
        updateGuides();
        invalidateSimulation();
      });
      const row = document.createElement('label');
      row.className = 'select-row';
      row.append('Draw direction', direction);
      emission.append(row);
    }
    const transform = $('transform');
    brightnessEditor.setCurve(selected.brightness);
    transform.replaceChildren();
    for (const [key, label, min, max, step] of [
      ['position', 'Position', -24, 24, 0.1], ['rotation', 'Rotation', -360, 360, 1],
    ]) {
      ['X', 'Y', 'Z'].forEach((axis, index) => {
        const value = Number(selected[key][index].toFixed(3));
        numberField(transform, `${label} ${axis}`, min, max, step, value, changed => {
          if (curveEdit) finishCurveEdit();
          selected[key][index] = changed;
          updateGuides();
          invalidateSimulation();
        });
      });
    }
  }

  $('emitters').addEventListener('change', event => {
    if (curveEdit) finishCurveEdit();
    selected = emitters.find(emitter => emitter.id === Number(event.target.value));
    updateInspector();
    updateGuides();
  });
  function updateEmitterVisibility() {
    simulation.visibleEmitterIds = visibleEmitterIds();
    updateEmitterMenu();
    updateGuides();
  }
  soloButton.addEventListener('click', () => {
    if (!selected) return;
    soloEmitterId = soloEmitterId === selected.id ? null : selected.id;
    updateEmitterVisibility();
  });
  muteButton.addEventListener('click', () => {
    if (!selected) return;
    selected.muted = !selected.muted;
    updateEmitterVisibility();
  });
  $('duplicate-emitter').addEventListener('click', () => {
    if (!selected || emitters.length >= EMITTER_LIMIT) return;
    if (curveEdit) finishCurveEdit();
    selected = { ...structuredClone(selected), id: nextId++ };
    emitters.push(selected);
    updateInspector();
    updateGuides();
    invalidateSimulation();
  });
  $('delete-emitter').addEventListener('click', () => {
    if (!selected) return;
    if (curveEdit) finishCurveEdit();
    if (soloEmitterId === selected.id) soloEmitterId = null;
    if (forces.attractionSourceId === selected.id) forces.attractionSourceId = null;
    emitters.splice(emitters.indexOf(selected), 1);
    selected = emitters.at(-1);
    updateInspector();
    updateGuides();
    invalidateSimulation();
  });

  const forcePanel = $('forces');
  const forceFields = [
    ...settingsRanges(forcePanel, forces, [['gravity', 'Gravity', -10, 10, 0.1]], invalidateSimulation),
    ...settingsRanges(forcePanel, forces.wind, ['X', 'Y', 'Z'].map((axis, index) =>
      [index, `Wind ${axis}`, -8, 8, 0.05]), invalidateSimulation),
    ...settingsRanges(forcePanel, forces, [
      ['turbulence', 'Turbulence', 0, 10, 0.05], ['drag', 'Air drag', 0, 8, 0.1, ' /s'],
      ['attraction', 'Attract / repel', ...FORCE_BOUNDS.attraction, 0.1],
      ['forceVariation', 'Force variation', ...FORCE_BOUNDS.forceVariation, 1, '%'],
      ['flowNoise', '3D flow noise', ...FORCE_BOUNDS.flowNoise, 0.1],
    ], invalidateSimulation),
  ];
  for (const field of forceFields) {
    const key = typeof field.key === 'number' ? WIND_KEYS[field.key] : field.key;
    if (key !== 'attraction' && key !== 'forceVariation') {
      attachNoise(field, forces, key, FORCE_BOUNDS[key], invalidateSimulation);
    }
  }
  const attractionField = forceFields.find(field => field.key === 'attraction');
  attractionField.input.title = 'Positive attracts, negative repels, and zero turns the force off.';
  attractionField.row.after(attractionSource.closest('label'));
  for (const field of forceFields) {
    attachCurve(field, forces, typeof field.key === 'number' ? WIND_KEYS[field.key] : field.key, invalidateSimulation);
  }
  attractionSource.addEventListener('change', () => {
    forces.attractionSourceId = Number(attractionSource.value) || null;
    invalidateSimulation();
  });
  forceFields.find(field => field.key === 'forceVariation').input.title =
    'Varies Attract / repel strength by position along each source emitter’s shape.';
  forceFields.find(field => field.key === 'flowNoise').input.title = 'A smooth 3D force that varies across space and time.';
  const seedField = numberField(forcePanel, 'Seed', 0, 4294967295, 1, forces.seed, value => {
    forces.seed = Math.round(value);
    invalidateSimulation();
  });

  const collisions = forces.collisions;
  const collisionsEnabled = $('particle-collisions');
  const bounce = range($('collision-settings'), 'Bounce', ...BOUNCE_BOUNDS, 1, collisions.bounce, value => {
    collisions.bounce = value;
    if (collisions.enabled) invalidateSimulation();
  }, '%');
  attachCurve(bounce, collisions, 'bounce', invalidateSimulation);
  bounce.input.title = '0% removes the rebound. 100% retains the full rebound.';
  function syncCollisions() {
    collisionsEnabled.checked = collisions.enabled;
    bounce.input.disabled = !collisions.enabled;
    bounce.setValue(collisions.bounce);
  }
  collisionsEnabled.addEventListener('change', () => {
    collisions.enabled = collisionsEnabled.checked;
    syncCollisions();
    invalidateSimulation();
  });
  syncCollisions();

  const shockwave = forces.shockwave;
  const shockwaveEnabled = $('shockwave-enabled');
  const [shockwaveTime, ...shockwaveStrengths] = settingsRanges($('shockwave'), shockwave, [
    ['time', 'Fire time', ...SHOCKWAVE_BOUNDS.time, 0.02, ' s'],
    ['speed', 'Expansion speed', ...SHOCKWAVE_BOUNDS.speed, 0.1, ' u/s'],
    ['kick', 'Kick', ...SHOCKWAVE_BOUNDS.kick, 0.1, ' u/s'],
  ], invalidateSimulation);
  for (const field of [shockwaveTime, ...shockwaveStrengths]) attachCurve(field, shockwave, field.key, invalidateSimulation);
  function syncShockwaveTime() {
    shockwaveTime.input.max = Math.max(durationFrames / FPS, shockwave.time, SHOCKWAVE_DEFAULTS.time);
    shockwaveTime.sync();
  }
  function syncShockwave() {
    shockwaveEnabled.checked = shockwave.enabled;
    shockwaveMarker.position.set(...shockwave.center);
    $('shockwave-center').value = `Center (${shockwave.center.map(value => value.toFixed(2)).join(', ')})`;
  }
  syncShockwave();
  syncShockwaveTime();
  shockwaveEnabled.addEventListener('change', () => {
    shockwave.enabled = shockwaveEnabled.checked;
    invalidateSimulation();
  });
  $('shockwave-playhead').addEventListener('click', () => {
    shockwave.time = (frame - 1) / activeRate;
    syncShockwaveTime();
    invalidateSimulation();
  });

  const cameraPanel = $('camera');
  const focalLengthInput = range(cameraPanel, 'Focal length', ...FOCAL_LENGTH_BOUNDS, 1, focalLength, value => {
    setLens(value, true);
    syncFocusRange();
  }, ' mm');
  const effectFields = settingsRanges(cameraPanel, effects, [
    ['depth', 'Depth of field', 0, 5, 0.1],
  ], () => { dirty = true; });
  for (const field of effectFields) attachNoise(field, effects, field.key, EFFECT_NOISE_BOUNDS[field.key], () => { dirty = true; });
  attachNoise(focalLengthInput, effects, 'focalLength', FOCAL_LENGTH_BOUNDS, () => { dirty = true; });
  attachCurve(focalLengthInput, effects, 'focalLength', () => { dirty = true; });
  for (const field of effectFields) attachCurve(field, effects, field.key, () => { dirty = true; });
  const bokehShape = $('bokeh-shape');
  effectFields[0].row.parentElement.after(bokehShape.closest('label'));
  bokehShape.addEventListener('change', () => {
    effects.bokehShape = bokehShape.value;
    dirty = true;
  });
  const bloomField = range($('fx'), 'Bloom', 0, 2, 0.05, effects.bloom, value => {
    effects.bloom = value;
    dirty = true;
  });
  attachCurve(bloomField, effects, 'bloom', () => { dirty = true; });
  bloomField.input.disabled = !view.supportsBloom;
  bloomField.input.title = view.supportsBloom ? 'Adds a halo around bright particles and trails.'
    : 'Bloom requires a floating-point render target.';
  const bloomThreshold = range($('fx'), 'Bloom threshold', ...BLOOM_THRESHOLD_BOUNDS, 0.05, effects.bloomThreshold, value => {
    effects.bloomThreshold = value;
    dirty = true;
  });
  attachCurve(bloomThreshold, effects, 'bloomThreshold', () => { dirty = true; });
  bloomThreshold.input.disabled = !view.supportsBloom;
  bloomThreshold.input.title = 'The brightness where Bloom starts. Raise it to limit the glow to brighter highlights.';
  const reflectionLighting = $('reflection-lighting');
  const beveledEdges = $('beveled-edges');
  const screenSpaceReflections = $('screen-space-reflections');
  const studioLighting = reflectionLighting.querySelector('[value="studio"]');
  screenSpaceReflections.disabled = !view.supportsSSR;
  if (!view.supportsSSR) screenSpaceReflections.closest('label').title = 'SSR requires a floating-point render target.';
  screenSpaceReflections.addEventListener('change', () => {
    effects.ssr = screenSpaceReflections.checked;
    dirty = true;
  });
  reflectionLighting.addEventListener('change', () => {
    effects.lighting = reflectionLighting.value;
    dirty = true;
  });
  beveledEdges.addEventListener('change', () => {
    effects.beveled = beveledEdges.checked;
    dirty = true;
  });
  const surfaceFields = settingsRanges($('material-settings'), effects, [
    ['metalness', 'Metalness', 0, 1, 0.01], ['roughness', 'Roughness', 0.05, 1, 0.01],
  ], () => { dirty = true; });
  for (const field of surfaceFields) attachNoise(field, effects, field.key, EFFECT_NOISE_BOUNDS[field.key], () => { dirty = true; });
  for (const field of surfaceFields) attachCurve(field, effects, field.key, () => { dirty = true; });
  effectFields[0].input.title = 'Controls the blur away from the focus distance.';
  const shutterField = range(cameraPanel, 'Shutter angle', 0, 360, 1, effects.shutter, value => {
    effects.shutter = value;
    syncShutterReadout();
    dirty = true;
  }, '°');
  function shutterLabel(angle) {
    const ms = Number((angle * 1000 / (360 * activeRate)).toFixed(2));
    return `${angle}° · ${ms} ms`;
  }
  function syncShutterReadout() {
    shutterField.output.value = shutterLabel(effects.shutter);
    shutterField.input.title = `${shutterLabel(effects.shutter).split(' · ')[1]} of motion exposure at ${activeRate} fps`;
  }
  attachNoise(shutterField, effects, 'shutter', EFFECT_NOISE_BOUNDS.shutter, () => { dirty = true; }, shutterLabel);
  attachCurve(shutterField, effects, 'shutter', () => { dirty = true; });
  syncShutterReadout();
  const focus = range(cameraPanel, 'Focus distance', 0.2, 40, 0.01, effects.focus, value => {
    if (pickingFocus) setPickingFocus(false);
    effects.focus = value;
    dirty = true;
  });
  const focusPicker = document.createElement('button');
  focusPicker.type = 'button';
  focusPicker.className = 'focus-picker';
  focusPicker.textContent = focus.label;
  focusPicker.title = 'Pick the focus distance from a particle in the viewport';
  focusPicker.setAttribute('aria-pressed', 'false');
  focusPicker.disabled = true;
  const focusRow = document.createElement('div');
  focusRow.className = focus.row.className;
  focus.row.replaceWith(focusRow);
  focusRow.append(focusPicker, focus.input, focus.output);
  const focusNoise = attachNoise({ ...focus, row: focusRow }, effects, 'focus', EFFECT_NOISE_BOUNDS.focus, () => { dirty = true; });
  attachCurve({ ...focus, row: focusRow }, effects, 'focus', () => { dirty = true; });
  focus.input.title = 'Distance from the camera lens to the plane that stays sharp.';
  function syncFocusRange() {
    const distance = camera.position.distanceTo(orbit.target);
    focus.input.max = Math.min(MAX_FOCUS_DISTANCE, Math.max(40, effects.focus, Math.ceil(distance + 15)));
    focus.setValue(effects.focus);
  }
  orbit.addEventListener('change', syncFocusRange);
  focusPicker.addEventListener('click', () => setPickingFocus(!pickingFocus));

  function setPickingFocus(active) {
    if (active && curveEdit) finishCurveEdit();
    pickingFocus = active;
    focusClick = null;
    stage.dataset.focusPick = String(active);
    focusPicker.setAttribute('aria-pressed', String(active));
    orbit.enabled = !active && (previewFullscreen || mode === 'orbit');
    if (active) {
      finishEmitterDrag();
      pause();
    }
    showDrawingHint();
    dirty = true;
  }

  function applyPickedFocus(camera) {
    const distance = view.pickFocusDistance(camera, focusClick);
    focusClick = null;
    if (distance === null) {
      $('hint').textContent = 'No particle here. Click a particle or press Esc.';
      return;
    }
    delete effects.noise.focus;
    delete effects.curves.focus;
    for (const { refresh } of curveControls) refresh();
    effects.focus = Number(THREE.MathUtils.clamp(distance, ...EFFECT_NOISE_BOUNDS.focus).toFixed(2));
    syncFocusRange();
    focusNoise.refresh();
    setPickingFocus(false);
    draft.save();
  }

  const hdriBackdrop = $('show-hdri');
  hdriBackdrop.addEventListener('change', () => {
    showHdri = hdriBackdrop.checked;
    if (showHdri) black = $('black-preview').checked = false;
    dirty = true;
  });
  $('black-preview').addEventListener('change', event => {
    black = event.target.checked;
    if (black) showHdri = hdriBackdrop.checked = false;
    dirty = true;
  });
  updateInspector();
  updateGuides();

  function seek(value) {
    frame = THREE.MathUtils.clamp(value, 1, frameCount);
    $('frame').value = String(frame).padStart(3, '0');
    $('timeline').value = frame;
    dirty = true;
  }

  function pause() {
    if (playing) dirty = true;
    playing = false;
    $('play').textContent = 'Play';
  }

  function play(restartAtEnd = true) {
    if (pickingFocus) setPickingFocus(false);
    if (restartAtEnd && frame === frameCount) seek(1);
    playStart = performance.now();
    playFrame = frame;
    playing = true;
    $('play').textContent = 'Pause';
  }

  const togglePlayback = () => playing ? pause() : play();
  $('play').addEventListener('click', togglePlayback);
  const loop = $('loop');
  const timeline = $('timeline');
  const durationDialog = $('duration-dialog');
  const durationInput = $('duration-frames');
  const timelineLength = $('timeline-length');
  const ticks = document.querySelectorAll('.ticks span');
  timeline.addEventListener('input', event => { pause(); seek(Number(event.target.value)); });
  resetSliderOnRightClick(timeline, timeline.min);
  $('previous').addEventListener('click', () => { pause(); seek(frame - 1); });
  $('next').addEventListener('click', () => { pause(); seek(frame + 1); });
  $('restart').addEventListener('click', () => { seek(1); play(); });
  timelineLength.addEventListener('click', () => {
    $('duration-label').textContent = `Frames at ${activeRate} fps`;
    durationInput.max = frameCountAtRate(MAX_DURATION_FRAMES, activeRate);
    durationInput.value = frameCount;
    durationDialog.showModal();
    durationInput.select();
  });
  $('close-duration').addEventListener('click', () => durationDialog.close());
  $('duration-form').addEventListener('submit', event => {
    event.preventDefault();
    const count = durationInput.valueAsNumber;
    if (count !== frameCount) {
      durationFrames = count * FPS / activeRate;
      syncTimeline();
      invalidateSimulation();
      seek(frame);
      if (playing) play(false);
    }
    durationDialog.close();
  });
  function refreshRectangleConstraint(event) {
    if (event.key !== 'Shift' || event.repeat || stroke?.primitive !== 'rectangle' || !rectangleCorner) return;
    updateStroke(rectangleCorner, 0, event.shiftKey);
    updateGuides();
  }
  document.addEventListener('keyup', refreshRectangleConstraint);
  document.addEventListener('keydown', event => {
    refreshRectangleConstraint(event);
    if (curveEdit && !document.querySelector('dialog[open]')) {
      if (event.key === 'Escape') {
        event.preventDefault();
        finishCurveEdit();
        return;
      }
      if (event.target === canvas && ['Enter', 'Backspace', 'Delete'].includes(event.key)) {
        event.preventDefault();
        if (event.key === 'Enter') finishCurveEdit(true);
        else removeCurveEditPoint();
        return;
      }
    }
    if (event.key === 'Escape' && pickingFocus && !document.querySelector('dialog[open]')) {
      event.preventDefault();
      setPickingFocus(false);
      return;
    }
    if (event.key === 'Escape' && emitterDrag) {
      event.preventDefault();
      finishEmitterDrag();
      return;
    }
    if (event.key.toLowerCase() === 'f' && !event.repeat && !event.ctrlKey && !event.altKey && !event.metaKey &&
        !document.querySelector('dialog[open]') && !event.target.closest?.('input, select, textarea, [contenteditable]')) {
      event.preventDefault();
      if (!fullscreen.disabled) toggleFullscreen();
      return;
    }
    if (previewFullscreen && event.key === 'Escape' && document.fullscreenElement === viewport) {
      event.preventDefault();
      document.exitFullscreen().catch(() => {});
      return;
    }
    if (event.key === 'Escape' && mode === 'shockwave' && !document.querySelector('dialog[open]')) {
      event.preventDefault();
      setMode('orbit');
      return;
    }
    if (stroke?.primitive === 'curve' && event.target === canvas) {
      if (event.key === 'Enter') {
        event.preventDefault();
        finishCurve();
      } else if (event.key === 'Backspace') {
        event.preventDefault();
        curveAnchors.pop();
        if (curveAnchors.length) refreshCurve();
        else discardCurve();
      } else if (event.key === 'Escape') {
        event.preventDefault();
        discardCurve();
      }
    }
    if (event.code !== 'Space' || durationDialog.open || noiseDialog.open || exportDialog.open || printDialog.open || $('slots-dialog').open ||
        (!previewFullscreen && event.target !== document.body)) return;
    event.preventDefault();
    if (!event.repeat) togglePlayback();
  });

  const referenceFile = $('reference-file');
  const referenceStatus = $('reference-status');
  const loadReference = $('load-reference');
  const removeReference = $('remove-reference');
  const referenceSettings = $('reference-settings');
  view.referenceDarkening.value = effects.referenceDarkening / 100;
  const referenceField = range(referenceSettings, 'Reference darkening', 0, 100, 1, effects.referenceDarkening, value => {
    effects.referenceDarkening = value;
    view.referenceDarkening.value = value / 100;
    dirty = true;
  }, '%');
  attachNoise(referenceField, effects, 'referenceDarkening', EFFECT_NOISE_BOUNDS.referenceDarkening, () => { dirty = true; });
  attachCurve(referenceField, effects, 'referenceDarkening', () => { dirty = true; });
  loadReference.addEventListener('click', () => referenceFile.click());
  referenceFile.addEventListener('change', async () => {
    const file = referenceFile.files[0];
    referenceFile.value = '';
    if (!file) return;
    loadReference.disabled = removeReference.disabled = true;
    try {
      const image = await decodeReferenceImage(file);
      view.setReferenceImage(image);
      referenceStatus.textContent = file.name;
      referenceSettings.hidden = removeReference.hidden = false;
      dirty = true;
    } catch {
      referenceStatus.textContent = 'Could not open this image.';
    } finally {
      referenceStatus.hidden = false;
      loadReference.disabled = removeReference.disabled = false;
    }
  });
  removeReference.addEventListener('click', () => {
    view.setReferenceImage(null);
    referenceSettings.hidden = removeReference.hidden = referenceStatus.hidden = true;
    dirty = true;
  });

  const profiles = [[1, 4], [0.85, 3], [0.68, 2], [0.52, 2], [0.39, 1]];
  const previewQuality = $('preview-quality');
  const frameRate = $('frame-rate');
  const previewResolution = $('preview-resolution');
  let quality = 0;
  let qualityFrames = 0;
  let smoothWindows = 0;
  let elapsed = 0;
  let lastDraw = 0;
  let lastWidth = 0;
  let lastPreviewSamples = profiles[0][1];
  function resetQuality() {
    quality = qualityFrames = smoothWindows = elapsed = lastDraw = 0;
    dirty = true;
  }
  previewQuality.addEventListener('change', resetQuality);
  function syncTimeline() {
    frameCount = frameCountAtRate(durationFrames, activeRate);
    syncShutterReadout();
    syncShockwaveTime();
    timeline.max = frameCount;
    timelineLength.textContent = frameCount;
    $('timeline-rate').textContent = `${activeRate} fps`;
    exportRange.firstFrame = Math.min(exportRange.firstFrame, durationFrames);
    if (exportRange.lastFrame !== null) exportRange.lastFrame = Math.min(exportRange.lastFrame, durationFrames);
    syncExportRange();
    const duration = frameCount / activeRate;
    ticks.forEach((tick, index) => {
      tick.textContent = `${Number((duration * index / (ticks.length - 1)).toFixed(3))}s`;
    });
    resetQuality();
  }
  frameRate.addEventListener('change', () => {
    const simulationFrame = simulationFrameAtRate(frame, activeRate);
    activeRate = Number(frameRate.value);
    syncTimeline();
    seek(frameAtRate(simulationFrame, activeRate));
    if (playing) play(false);
  });
  const sizeWatcher = new ResizeObserver(() => { dirty = true; });
  sizeWatcher.observe(stage);

  renderer.setAnimationLoop(now => {
    if (!ready || exporting) return;
    const rate = activeRate;
    if (playing) {
      const previewSteps = Math.floor(Math.max(0, now - playStart) * rate / 1000);
      let next = playFrame + previewSteps;
      if (next > frameCount && loop.checked) {
        const completedFrames = Math.floor((next - 1) / frameCount) * frameCount;
        playStart += (completedFrames - playFrame + 1) * 1000 / rate;
        playFrame = 1;
        next -= completedFrames;
      }
      if (next !== frame) seek(next);
      if (next > frameCount) pause();
    }
    if (!dirty) return;
    const full = previewQuality.value === 'full';
    const adaptive = playing && !full;
    const [scale, sampleCount] = profiles[adaptive ? quality : 0];
    const simulationFrame = simulationFrameAtRate(frame, rate);
    const signals = simulation.noiseAt(simulationFrame * STEP);
    updateNoiseReadouts(signals);
    const timelineProgress = simulation.progressAt((simulationFrame - 1) * STEP);
    view.referenceDarkening.value = curveValue(effects.curves, 'referenceDarkening', timelineProgress,
      modulationValue(effects.referenceDarkening, effects.noise.referenceDarkening, EFFECT_NOISE_BOUNDS.referenceDarkening, signals)) / 100;
    const depth = curveValue(effects.curves, 'depth', timelineProgress,
      modulationValue(effects.depth, effects.noise.depth, EFFECT_NOISE_BOUNDS.depth, signals));
    let previewSamples = sampleCount;
    if (depth >= 2.5) {
      if (!playing) previewSamples = 16;
      else if (!adaptive || quality === 0) previewSamples *= 2;
    }
    const maxWidth = full ? WIDTH * 2 : WIDTH;
    const pixelRatio = full ? devicePixelRatio : Math.min(devicePixelRatio, 1.5);
    const width = Math.max(128, Math.round(Math.min(stage.clientWidth * pixelRatio, maxWidth) * scale));
    const height = Math.round(width * HEIGHT / WIDTH);
    dirty = false;
    const overlayOnly = isCurveOnlyPreview();
    shockwaveMarker.visible = shockwave.enabled && !playing && !overlayOnly;
    const showGuides = (mode !== 'orbit' || shockwaveMarker.visible) && !previewFullscreen && !pickingFocus;

    const previewCamera = view.draw(simulation, simulationFrame, camera, effects, width, height, {
      exporting: false, sampleCount: previewSamples, backdrop: showHdri ? 'active' : undefined, black, frameRate: rate,
      fastTrails: adaptive, showReference: !previewFullscreen, overlay: showGuides ? guides : null, target: orbit.target,
      updateOverlay: () => updateGuideProgress(simulationFrame), sharpPreview: pickingFocus, overlayOnly,
    });
    if (curveEdit) drawCurveHandles(previewCamera);
    if (focusClick) applyPickedFocus(previewCamera);
    lastPreviewSamples = previewSamples;
    if (width !== lastWidth) {
      previewResolution.textContent = `${width} × ${height}`;
      qualityFrames = elapsed = 0;
    } else if (adaptive && lastDraw > 0) {
      elapsed += now - lastDraw;
      if (++qualityFrames >= 24 || elapsed >= 700) {
        const average = elapsed / qualityFrames;
        const interval = 1000 / rate;
        if (average > interval * 1.25 && quality < profiles.length - 1) quality++;
        smoothWindows = average <= interval * 1.1 ? smoothWindows + 1 : 0;
        if (smoothWindows >= 3) {
          quality = Math.max(0, quality - 1);
          smoothWindows = 0;
        }
        qualityFrames = 0;
        elapsed = 0;
      }
    }
    lastDraw = adaptive ? now : 0;
    lastWidth = width;
  });

  const exportDialog = $('export-dialog');
  const printDialog = $('print-dialog');
  const printSampling = $('print-dof-sampling');
  const sequenceSampling = $('sequence-dof-sampling');
  const progress = $('export-progress');
  const exportStatus = $('export-status');
  const exportTime = $('export-time');
  const done = $('download');
  const printButton = $('export-print');
  const exportBackground = $('export-background');
  const exportFormat = $('export-format');
  const exportRenderScale = $('export-render-scale');
  const exportGpuFrames = $('export-gpu-frames');
  const exportRange = { firstFrame: 1, lastFrame: null };
  const rangeFields = [
    { key: 'firstFrame', slider: $('export-in'), number: $('export-in-number') },
    { key: 'lastFrame', slider: $('export-out'), number: $('export-out-number') },
  ];
  const exportMonitor = $('export-monitor');
  const previewExportFrame = createExportPreview($('export-preview'));
  const exportPreviewFrame = $('export-preview-frame');
  const movieName = $('movie-name');
  const embedMovieProject = $('embed-movie-project');
  const projectFile = $('project-file');
  const projectStatus = $('project-status');
  let previewSamplesAtOpen;

  exportGpuFrames.replaceChildren(...Array.from({ length: MAX_EXPORT_GPU_FRAMES }, (_, index) =>
    new Option(index + 1, index + 1)));
  exportGpuFrames.value = String(DEFAULT_EXPORT_GPU_FRAMES);
  exportGpuFrames.closest('label').hidden = view.isWebGL;

  function activeExportRange() {
    return {
      firstFrame: frameAtRate(exportRange.firstFrame, activeRate),
      lastFrame: exportRange.lastFrame === null ? frameCount : frameAtRate(exportRange.lastFrame, activeRate),
    };
  }

  function syncExportRange() {
    const range = activeExportRange();
    for (const { key, slider, number } of rangeFields) {
      slider.max = number.max = frameCount;
      slider.value = number.value = range[key];
    }
    const count = range.lastFrame - range.firstFrame + 1;
    $('export-summary').textContent = `${count} ${count === 1 ? 'frame' : 'frames'} · ${WIDTH} × ${HEIGHT} · ${activeRate} fps`;
  }

  for (const { key, slider, number } of rangeFields) {
    const update = input => {
      const { firstFrame, lastFrame } = activeExportRange();
      const value = input.valueAsNumber;
      if (Number.isFinite(value)) {
        if (key === 'firstFrame') {
          exportRange.firstFrame = simulationFrameAtRate(THREE.MathUtils.clamp(Math.round(value), 1, lastFrame), activeRate);
        } else {
          const out = THREE.MathUtils.clamp(Math.round(value), firstFrame, frameCount);
          exportRange.lastFrame = out === frameCount ? null : Math.max(exportRange.firstFrame, simulationFrameAtRate(out, activeRate));
        }
      }
      syncExportRange();
    };
    slider.addEventListener('input', () => update(slider));
    number.addEventListener('change', () => update(number));
    resetSliderOnRightClick(slider, () => key === 'firstFrame' ? 1 : frameCount);
  }
  syncExportRange();

  function syncExportFormat() {
    const movie = exportFormat.value === 'cineform';
    exportBackground.closest('label').hidden = movie;
    $('movie-background').hidden = !movie;
    $('movie-name-row').hidden = !movie;
    $('movie-project-row').hidden = !movie;
    $('start-export').textContent = movie ? 'Export MOV' : 'Export ZIP';
  }
  exportFormat.addEventListener('change', syncExportFormat);

  for (const select of [printSampling, sequenceSampling]) {
    select.querySelector('[value="full"]').textContent = `Export quality (${FULL_DOF_SAMPLES} samples)`;
    select.querySelector('[value="high"]').textContent = `High DOF quality (${HIGH_DOF_SAMPLES} lens samples)`;
  }

  function openExportDialog(dialog, select) {
    if (pickingFocus) setPickingFocus(false);
    previewSamplesAtOpen = lastPreviewSamples;
    select.closest('label').hidden = effects.depth === 0 && !effects.noise.depth?.amount && !effects.curves.depth?.some(value => value > 0);
    select.querySelector('[value="preview"]').textContent =
      `Match preview (${previewSamplesAtOpen} samples)`;
    pause();
    dialog.showModal();
  }

  function chosenDofSamples(select) {
    if (select.value === 'preview') return previewSamplesAtOpen;
    return select.value === 'high' ? HIGH_DOF_SAMPLES : FULL_DOF_SAMPLES;
  }

  function captureProject() {
    const savedMode = curveEdit?.previousMode ?? mode;
    return {
      emitters, selectedEmitterId: selected?.id ?? null, soloEmitterId, nextEmitterId: nextId,
      forces, effects, noiseSources,
      camera: {
        // Keep the backdrop flag compatible with existing project files.
        position: camera.position.toArray(), target: orbit.target.toArray(), focalLength, winter: showHdri, black,
      },
      editor: {
        mode: savedMode === 'shockwave' ? 'orbit' : savedMode, plane: drawingPlane.value, planeOffset: Number(planeOffset.value),
        drawingShape: drawingShape.value,
        previewQuality: previewQuality.value, frameRate: activeRate, curveOnlyPreview: curveOnlyPreview.checked,
      },
      playback: { frame: simulationFrameAtRate(frame, activeRate), durationFrames, playing, loop: loop.checked },
      exportBackground: exportBackground.value,
      exportFormat: exportFormat.value,
      embedMovieProject: embedMovieProject.checked,
      exportRenderScale: Number(exportRenderScale.value),
      exportRange,
      exportGpuFrames: Number(exportGpuFrames.value),
      printBackground: $('print-background').value,
      exportDofSampling: { print: printSampling.value, sequence: sequenceSampling.value },
    };
  }

  const restoreLastSlot = mountProjectSlots(
    $('slots-dialog'), $('project-slots'), captureProject, restoreProject, structuredClone(captureProject()),
    (slot, saved) => {
      if (saved || activeProjectSlot?.index === slot.index) {
        activeProjectSlot = slot;
        draft.save();
      }
    },
    backup => downloadFile(backup, 'application/json', '2027-particles.slots.json'),
  );
  const draft = mountProjectDraft(captureProject, () => activeProjectSlot, restoreProject);
  orbit.addEventListener('end', () => { if (ready) draft.save(); });
  canvas.addEventListener('pointerup', () => { if (ready && mode !== 'orbit') draft.save(); });

  $('save-project').addEventListener('click', () => {
    const json = encodeProject(captureProject());
    downloadFile(json, 'application/json', '2027-particles.project.json');
  });
  $('load-project').addEventListener('click', () => projectFile.click());
  $('share-project').addEventListener('click', async () => {
    try {
      const url = await createShareLink(captureProject(), location.href);
      try {
        await navigator.clipboard.writeText(url);
        projectStatus.textContent = 'Share link copied.';
      } catch {
        window.prompt('Copy this project link', url);
        projectStatus.textContent = 'Share link ready.';
      }
    } catch (error) {
      projectStatus.textContent = error.message;
    }
    projectStatus.hidden = false;
  });
  projectFile.addEventListener('change', async () => {
    const file = projectFile.files[0];
    projectFile.value = '';
    if (!file) return;
    $('load-project').disabled = true;
    projectStatus.hidden = true;
    try {
      const fromMovie = /\.mov$/i.test(file.name) || file.type === 'video/quicktime';
      const project = await (fromMovie ? readMovieProject(file) : readProject(file));
      if (exporting || exportDialog.open || printDialog.open) {
        throw new Error('Close the export dialog or wait for the export to finish before loading a project.');
      }
      restoreProject(project);
      projectStatus.textContent = fromMovie ? 'Project loaded from MOV.' : 'Project loaded.';
    } catch (error) {
      projectStatus.textContent = error.message;
    } finally {
      $('load-project').disabled = false;
      projectStatus.hidden = false;
    }
  });

  function restoreProject(project, slot = null) {
    activeProjectSlot = slot;
    if (slot) $('project-slot').value = String(slot.index);
    const { wind, shockwave: savedShockwave, collisions: savedCollisions, ...savedForces } = project.forces;
    Object.assign(forces, savedForces);
    forces.wind.splice(0, 3, ...wind);
    Object.assign(shockwave, savedShockwave);
    Object.assign(collisions, savedCollisions);
    syncCollisions();
    syncShockwave();
    shockwaveStrengths.forEach(field => field.sync());
    Object.assign(effects, project.effects);
    referenceField.setValue(effects.referenceDarkening);
    project.noiseSources.forEach((source, index) => {
      Object.assign(noiseSources[index], source);
      sourceFields[index * 2].setValue(source.rate);
      sourceFields[index * 2 + 1].setValue(source.detail);
    });
    for (const control of noiseControls) control.refresh();
    for (const { refresh } of curveControls) refresh();
    shutterField.setValue(effects.shutter);
    forceFields.forEach(field => field.sync());
    seedField.setValue(forces.seed);
    [...effectFields, ...surfaceFields].forEach(field => field.sync());
    bokehShape.value = effects.bokehShape;
    bloomField.setValue(effects.bloom);
    bloomThreshold.setValue(effects.bloomThreshold);
    reflectionLighting.value = effects.lighting;
    beveledEdges.checked = effects.beveled;
    screenSpaceReflections.checked = effects.ssr;

    camera.position.fromArray(project.camera.position);
    orbit.target.fromArray(project.camera.target);
    setLens(project.camera.focalLength);
    focalLengthInput.setValue(focalLength);
    syncFocusRange();
    showHdri = project.camera.winter;
    hdriBackdrop.checked = showHdri;
    black = project.camera.black;
    $('black-preview').checked = black;
    exportBackground.value = project.exportBackground;
    exportFormat.value = project.exportFormat;
    embedMovieProject.checked = project.embedMovieProject;
    exportRenderScale.value = String(project.exportRenderScale);
    exportGpuFrames.value = String(project.exportGpuFrames);
    syncExportFormat();
    $('print-background').value = project.printBackground;
    printSampling.value = project.exportDofSampling.print;
    sequenceSampling.value = project.exportDofSampling.sequence;

    resetStroke();
    emitters.splice(0, emitters.length, ...project.emitters);
    selected = emitters.find(emitter => emitter.id === project.selectedEmitterId);
    soloEmitterId = project.soloEmitterId;
    nextId = project.nextEmitterId;
    drawingPlane.value = project.editor.plane;
    planeOffset.value = project.editor.planeOffset;
    drawingShape.value = project.editor.drawingShape;
    previewQuality.value = project.editor.previewQuality;
    curveOnlyPreview.checked = project.editor.curveOnlyPreview;
    activeRate = project.editor.frameRate;
    frameRate.value = String(activeRate);
    durationFrames = project.playback.durationFrames;
    Object.assign(exportRange, project.exportRange);
    syncTimeline();
    setMode(project.editor.mode);
    updatePlane();
    updateInspector();
    updateGuides();
    invalidateSimulation();

    loop.checked = project.playback.loop;
    seek(frameAtRate(project.playback.frame, activeRate));
    if (project.playback.playing) play(false);
    else pause();
    if (ready) draft.save();
  }

  function emitterFileSuffix(visibleIds) {
    if (visibleIds.size !== 1 || (soloEmitterId === null && emitters.length === 1)) return '';
    const [id] = visibleIds;
    return `_emitter_${String(id).padStart(2, '0')}`;
  }

  function frameExportName(frameNumber, visibleIds) {
    return `frame_${String(frameNumber).padStart(4, '0')}${emitterFileSuffix(visibleIds)}`;
  }

  $('export-svg').addEventListener('click', async () => {
    if (exporting) return;
    prepareExportChime();
    try {
      const simulationFrame = simulationFrameAtRate(frame, activeRate);
      const animatedCamera = view.frameCamera(simulation, camera, effects, simulationFrame, orbit.target);
      const styledEffects = view.frameEffects(simulation, effects, simulationFrame);
      const svg = renderVectorFrame(view, simulation, simulationFrame, animatedCamera, styledEffects, frame);
      const filename = await numberedExportName(`${frameExportName(frame, simulation.visibleEmitterIds)}.svg`);
      downloadFile(svg, 'image/svg+xml', filename);
      playExportChime();
    } catch (error) {
      $('hint').textContent = 'Could not export this frame as SVG.';
      console.error(error);
    } finally {
      dirty = true;
    }
  });
  printButton.addEventListener('click', () => {
    if (printExport) {
      printExport.abort();
      return;
    }
    if (!exporting) openExportDialog(printDialog, printSampling);
  });
  $('close-print').addEventListener('click', () => printDialog.close());
  $('print-form').addEventListener('submit', async event => {
    event.preventDefault();
    if (exporting) return;
    prepareExportChime();
    printDialog.close();
    exporting = printExport = new AbortController();
    const { signal } = printExport;
    const frameNumber = frame;
    const snapshot = {
      frame: simulationFrameAtRate(frameNumber, activeRate),
      durationFrames,
      camera: camera.clone(), target: orbit.target.clone(), noiseSources: structuredClone(noiseSources),
      effects: { ...effects },
      frameRate: activeRate,
      black: $('print-background').value === 'black',
      dofSamples: chosenDofSamples(printSampling),
      forces: structuredClone(forces),
      emitters: structuredClone(emitters),
      visibleEmitterIds: visibleEmitterIds(),
    };
    const baseName = `${frameExportName(frameNumber, snapshot.visibleEmitterIds)}_print.png`;
    $('export-svg').disabled = $('export').disabled = true;
    printButton.textContent = 'Cancel print';
    try {
      const filename = await numberedExportName(baseName);
      signal.throwIfAborted();
      const png = await renderPrintFrame(view, snapshot, signal, (completed, total) => {
        printButton.textContent = `Cancel print (${completed}/${total})`;
      });
      signal.throwIfAborted();
      downloadFile(png, 'image/png', filename);
      playExportChime();
    } catch (error) {
      if (error.name !== 'AbortError') {
        $('hint').textContent = 'Could not export the print PNG.';
        console.error(error);
      }
    } finally {
      exporting = printExport = null;
      printButton.textContent = 'Print PNG';
      $('export-svg').disabled = $('export').disabled = false;
      dirty = true;
    }
  });
  $('export').addEventListener('click', () => {
    movieName.value = activeProjectSlot?.name ?? '';
    openExportDialog(exportDialog, sequenceSampling);
  });
  $('close-export').addEventListener('click', () => {
    if (exporting) exporting.abort();
    else exportDialog.close();
  });
  exportDialog.addEventListener('cancel', event => {
    if (!exporting) return;
    event.preventDefault();
    exporting.abort();
  });
  window.addEventListener('pagehide', event => {
    if (event.persisted || !downloadDestination) return;
    URL.revokeObjectURL(downloadURL);
    discardDestination(downloadDestination).catch(() => {});
  });

  $('export-form').addEventListener('submit', async event => {
    event.preventDefault();
    if (exporting) return;
    prepareExportChime();
    exporting = new AbortController();
    const signal = exporting.signal;
    const rate = activeRate;
    const { firstFrame, lastFrame } = activeExportRange();
    const count = lastFrame - firstFrame + 1;
    const movie = exportFormat.value === 'cineform';
    $('start-export').disabled = true;
    exportFormat.disabled = movieName.disabled = embedMovieProject.disabled = true;
    $('close-export').textContent = 'Cancel';
    $('export-background').disabled = true;
    sequenceSampling.disabled = exportRenderScale.disabled = exportGpuFrames.disabled = true;
    $('export-range').disabled = true;
    exportMonitor.hidden = true;
    done.hidden = true;
    progress.value = 0;
    progress.max = count;
    progress.hidden = true;
    exportStatus.hidden = true;
    exportTime.textContent = '—';
    let destination;
    let updateTime;
    let timeInterval;
    try {
      if (downloadURL) {
        URL.revokeObjectURL(downloadURL);
        discardDestination(downloadDestination).catch(() => {});
        downloadURL = null;
        downloadDestination = null;
      }
      const projectJSON = movie && embedMovieProject.checked ? encodeProject(captureProject(), 0) : null;
      const snapshot = {
        camera: camera.clone(), target: orbit.target.clone(), noiseSources: structuredClone(noiseSources),
        frameRate: rate,
        durationFrames,
        firstFrame,
        frameCount: count,
        renderScale: Number(exportRenderScale.value),
        gpuFrames: Number(exportGpuFrames.value),
        effects: { ...effects },
        dofSamples: chosenDofSamples(sequenceSampling),
        forces: structuredClone(forces),
        emitters: structuredClone(emitters),
        visibleEmitterIds: visibleEmitterIds(),
        winter: $('export-background').value === 'winter',
        black: $('export-background').value === 'black',
      };
      const suffix = emitterFileSuffix(snapshot.visibleEmitterIds);
      const baseName = movie ? `${movieFileStem(movieName.value)}${suffix}_cineform.mov`
        : ARCHIVE_NAME.replace('.zip', `${suffix}.zip`);
      const filename = await numberedExportName(baseName);
      signal.throwIfAborted();
      destination = movie ? await temporaryExport('mov') : await chooseDestination(filename);
      signal.throwIfAborted();
      const startedAt = performance.now();
      updateTime = () => {
        const seconds = Math.floor((performance.now() - startedAt) / 1000);
        const hours = Math.floor(seconds / 3600);
        const minutes = Math.floor(seconds / 60) % 60;
        exportTime.textContent = [hours, minutes, seconds % 60].map(value => String(value).padStart(2, '0')).join(':');
      };
      updateTime();
      timeInterval = setInterval(updateTime, 250);
      progress.hidden = false;
      exportStatus.hidden = false;
      exportStatus.textContent = `Rendering frame 1 of ${count}…`;
      const onProgress = exported => {
        progress.value = exported;
        exportStatus.textContent = `Exported ${exported} of ${count} frames`;
      };
      const previewInterval = movie ? 10_000 : 500;
      let nextPreviewAt = 0;
      const onFrame = previewExportFrame ? (image, frame) => {
        const now = performance.now();
        if (document.hidden || (frame !== lastFrame && now < nextPreviewAt)) return;
        previewExportFrame(image);
        exportPreviewFrame.textContent = `Frame ${frame}`;
        exportMonitor.hidden = false;
        nextPreviewAt = now + previewInterval;
      } : undefined;
      const file = movie
        ? await (await import('./movie.js')).renderMovie(view, snapshot, destination, signal, onProgress, projectJSON, onFrame)
        : await renderArchive(view, snapshot, destination, signal, onProgress, onFrame);
      if (file) {
        signal.throwIfAborted();
        downloadURL = URL.createObjectURL(file);
        downloadDestination = destination;
        done.href = downloadURL;
        done.download = filename;
        done.textContent = movie ? 'Download MOV' : 'Download ZIP';
        done.hidden = false;
        exportStatus.textContent = `Export complete. If the download didn’t start, use ${done.textContent}.`;
        done.click();
      } else {
        exportStatus.textContent = 'The ZIP was saved.';
      }
      playExportChime();
    } catch (error) {
      await discardDestination(destination).catch(() => {});
      exportStatus.hidden = false;
      exportStatus.textContent = error.name === 'AbortError' ? 'Export cancelled.' : `Export failed. ${error.message}`;
      progress.hidden = true;
      if (error.name !== 'AbortError') console.error(error);
    } finally {
      clearInterval(timeInterval);
      updateTime?.();
      exporting = null;
      $('start-export').disabled = false;
      exportFormat.disabled = movieName.disabled = embedMovieProject.disabled = false;
      $('close-export').textContent = 'Close';
      $('export-background').disabled = false;
      sequenceSampling.disabled = exportRenderScale.disabled = exportGpuFrames.disabled = false;
      $('export-range').disabled = false;
      dirty = true;
    }
  });

  const [winterEnvironment, studioEnvironment] = await Promise.allSettled([
    view.loadEnvironment('winter', `${import.meta.env.BASE_URL}snowy_field_1k.hdr`),
    view.loadEnvironment('studio', `${import.meta.env.BASE_URL}studio_small_03_1k.hdr`),
  ]);
  if (winterEnvironment.status === 'rejected') {
    console.error('Could not load the winter environment.', winterEnvironment.reason);
    $('export-background').querySelector('option[value=winter]').disabled = true;
    $('hint').textContent = 'Could not load winter lighting. You can still preview and export sparks.';
  }
  if (studioEnvironment.status === 'rejected') {
    console.error('Could not load the studio environment.', studioEnvironment.reason);
    studioLighting.disabled = true;
    studioLighting.textContent = 'Studio HDRI unavailable';
  }
  hdriBackdrop.disabled = winterEnvironment.status === 'rejected' && studioEnvironment.status === 'rejected';
  // Reloading an already imported share should resume edits. A new share link opens its own scene.
  if (history.state?.importedShare !== location.hash || !draft.restore()) {
    let sharedProject;
    try {
      sharedProject = await readShareLink(location.hash);
    } catch {
      projectStatus.textContent = 'Could not open the shared project.';
      projectStatus.hidden = false;
    }
    if (!draft.restore(sharedProject) && !await restoreLastSlot()) play();
    if (sharedProject) history.replaceState({ ...history.state, importedShare: location.hash }, '');
  }
  status.textContent = view.isWebGL ? 'WebGL 2' : 'WebGPU';
  ready = true;
  for (const { refresh } of curveControls) refresh();
  draft.start();
  focusPicker.disabled = false;
  $('export').disabled = false;
  $('export-svg').disabled = false;
  printButton.disabled = false;
  $('save-project').disabled = false;
  $('load-project').disabled = false;
  $('share-project').disabled = false;
  $('project-slots').disabled = false;
}

async function decodeReferenceImage(file) {
  const bitmap = await createImageBitmap(file);
  try {
    const factor = Math.min(1, 4096 / Math.max(bitmap.width, bitmap.height));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(bitmap.width * factor));
    canvas.height = Math.max(1, Math.round(bitmap.height * factor));
    canvas.getContext('2d').drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    return canvas;
  } finally {
    bitmap.close();
  }
}

function movieFileStem(name) {
  return name.trim().replace(/\.mov$/i, '').replace(/[\\/:*?"<>|\s]+/g, '-').replace(/^[.-]+|[.-]+$/g, '') || '2027particles';
}

function downloadFile(contents, type, name) {
  const file = contents instanceof Blob ? contents : new Blob([contents], { type });
  const url = URL.createObjectURL(file);
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function settingsRanges(container, settings, specs, onChange) {
  return specs.map(([key, label, min, max, step, suffix]) => {
    const field = range(container, label, min, max, step, settings[key], value => {
      settings[key] = value;
      onChange();
    }, suffix);
    return { ...field, key, sync: () => field.setValue(settings[key]) };
  });
}

function makeField(container, className, label) {
  const row = document.createElement('label');
  row.className = className;
  const text = document.createElement('span');
  text.textContent = label;
  const input = document.createElement('input');
  input.setAttribute('aria-label', label);
  row.append(text, input);
  container.append(row);
  return { row, input };
}

function resetSliderOnRightClick(input, defaultValue) {
  input.addEventListener('contextmenu', event => {
    event.preventDefault();
    input.value = typeof defaultValue === 'function' ? defaultValue() : defaultValue;
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

function range(container, label, min, max, step, value, onChange, suffix = '', defaultValue = value) {
  const { row, input } = makeField(container, 'range-row', label);
  Object.assign(input, { type: 'range', min, max, step, value });
  const output = document.createElement('output');
  row.append(output);
  const format = next => next + suffix;
  const updateReadout = () => { output.value = format(input.value); };
  updateReadout();
  input.addEventListener('input', () => {
    updateReadout();
    onChange(input.valueAsNumber);
  });
  resetSliderOnRightClick(input, defaultValue);
  return {
    row, input, output, label, format, suffix,
    setValue(next) {
      input.value = next;
      updateReadout();
    },
  };
}

function numberField(container, label, min, max, step, value, onChange) {
  const { input } = makeField(container, 'number-row', label);
  Object.assign(input, { type: 'number', min, max, step, value });
  let previous = value;
  input.addEventListener('change', () => {
    const next = input.valueAsNumber;
    previous = Number.isFinite(next) ? THREE.MathUtils.clamp(next, min, max) : previous;
    input.value = previous;
    onChange(previous);
  });
  return {
    setValue(next) {
      previous = next;
      input.value = next;
    },
  };
}

start().catch(error => {
  status.textContent = 'Renderer unavailable';
  $('hint').textContent = 'This browser could not start WebGPU or WebGL 2.';
  console.error(error);
});

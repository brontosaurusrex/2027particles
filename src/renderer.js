import * as THREE from 'three/webgpu';
import { attribute, Fn, luminance, materialColor, mix, nodeObject, normalView, output, packNormalToRGB, renderOutput, sample, smoothstep,
  texture, uniform, unpackRGBToNormal, uv, vec2, vec4 } from 'three/tsl';
import { HDRLoader } from 'three/addons/loaders/HDRLoader.js';
import BloomNode from 'three/addons/tsl/display/BloomNode.js';
import SSRNode from 'three/addons/tsl/display/SSRNode.js';
import { chipGeometries, chipSilhouetteAtlas } from './chips.js';
import { CAPACITY, FPS, STEP } from './simulation.js';
import { DEFAULT_BLOOM_THRESHOLD, EFFECT_BOUNDS, EMITTER_BOUNDS, FOCAL_LENGTH_BOUNDS, LIVE_EMITTER_KEYS, MATERIAL_DEFAULTS,
  modulateSettings, modulationValue } from './modulation.js';
import { MotionTrails, TRAIL_PARTICLE_LIMIT } from './trails.js';
import { colorWithPalette, particleTint } from './palette-color.js';
import { brightnessAt, DEFAULT_BRIGHTNESS } from './lifetime.js';
import { ExposureBounds } from './exposure-bounds.js';
import { curveSettings, curveValue, particleSizeAt, particleTurnAt } from './parameter-curves.js';

export const WIDTH = 1920;
export const HEIGHT = 1080;
export const ANIMATION_SUPERSAMPLE = 1.5;
const GOLD = [0xffa320, 0xffc642, 0xffd272, 0xf6a741, 0xffe39b].map(value => new THREE.Color(value));
const GOLDEN_ANGLE = Math.PI * (3 - Math.sqrt(5));
const REFLECTION_LAYER = 1;

class ParticleSSRNode extends SSRNode {
  constructor(beauty, surface, normals, options) {
    super(beauty, texture(surface.depthTexture), normals, options);
    this.surface = surface;
  }

  setSize() {
    // The export target can be larger than the visible drawing buffer.
    super.setSize(this.surface.width, this.surface.height);
  }
}

const bloomHighPass = Fn(({ input, threshold, smoothWidth }) => {
  const brightness = luminance(input.rgb);
  const knee = smoothstep(threshold, threshold.add(smoothWidth), brightness);
  // Compress very bright contributions before blurring them into a wide halo.
  const shoulder = brightness.sub(0.85).max(0).mul(0.9).add(1);
  return input.mul(knee.div(shoulder));
});

class ParticleBloomNode extends BloomNode {
  constructor(source) {
    super(texture(source.texture), 1, 0.35, DEFAULT_BLOOM_THRESHOLD);
    this.source = source;
    this.highPassFn = bloomHighPass;
    this.smoothWidth.value = 0.65;
    // Back-to-back exports can render more than once within a browser frame.
    this.updateBeforeType = THREE.NodeUpdateType.RENDER;
  }

  setSize() {
    super.setSize(Math.max(32, this.source.width), Math.max(32, this.source.height));
  }
}

function setLifetimeAppearance(material) {
  const appearance = attribute('lifetimeAppearance', 'vec3');
  material.opacityNode = appearance.x;
  material.outputNode = vec4(colorWithPalette(output.rgb, appearance.z).mul(appearance.y), output.a);
  return material;
}

function compositeQuad(fragment) {
  const material = new THREE.NodeMaterial();
  material.setValues({ depthTest: false, depthWrite: false });
  material.fragmentNode = fragment;
  return new THREE.QuadMesh(material);
}

function geometryRadius(geometry) {
  geometry.computeBoundingSphere();
  const { center, radius } = geometry.boundingSphere;
  return center.length() + radius;
}

function resolveSupersampled(source) {
  const outputSize = vec2(WIDTH, HEIGHT);
  const scale = ANIMATION_SUPERSAMPLE;
  const start = uv().mul(outputSize).floor().mul(scale);
  // At 3:2 each footprint overlaps two texels per axis. Position the bilinear
  // sample so its four weights equal those areas, in linear premultiplied RGBA.
  const secondWeight = start.fract().add(scale - 1).div(scale);
  const sampleUV = start.floor().add(0.5).add(secondWeight).div(outputSize.mul(scale));
  return source.sample(sampleUV);
}

export async function createRenderer(stage, forceWebGL) {
  const renderer = new THREE.WebGPURenderer({ alpha: true, forceWebGL, antialias: false });
  await renderer.init();
  renderer.outputColorSpace = THREE.LinearSRGBColorSpace;
  renderer.setClearColor(0, 0);
  renderer.domElement.setAttribute('aria-label', 'Golden particle preview');
  stage.prepend(renderer.domElement);
  return new ParticleRenderer(renderer);
}

class ParticleRenderer {
  constructor(renderer) {
    this.renderer = renderer;
    this.isWebGL = renderer.backend.isWebGLBackend === true;
    this.scene = new THREE.Scene();
    this.backdrop = new THREE.Scene();
    this.backdrop.backgroundIntensity = 0.96;
    this.camera = new THREE.PerspectiveCamera(43, WIDTH / HEIGHT, 0.08, 120);
    this.sampleCamera = this.camera.clone();
    this.animatedCamera = this.camera.clone();
    this.object = new THREE.Object3D();
    this.spinAxis = new THREE.Vector3();

    this.mainLight = new THREE.DirectionalLight(0xffe1a7, 3.6);
    this.mainLight.position.set(-4, 6, 4);
    this.rimLight = new THREE.DirectionalLight(0xffb047, 2.2);
    this.rimLight.position.set(5, 1, -4);
    this.fillLight = new THREE.HemisphereLight(0xffebbc, 0x493320, 1.1);
    this.scene.add(this.mainLight, this.rimLight, this.fillLight);
    this.scene.environmentIntensity = 1.25;
    this.environments = {};

    const gold = setLifetimeAppearance(new THREE.MeshStandardNodeMaterial({
      ...MATERIAL_DEFAULTS, emissive: 0xe89c32, emissiveIntensity: 0.34,
      transparent: true, depthWrite: false,
    }));
    this.finish = Object.fromEntries(Object.entries(MATERIAL_DEFAULTS).map(([key, value]) => [key, uniform(value)]));
    gold.metalnessNode = this.finish.metalness;
    gold.roughnessNode = this.finish.roughness;
    this.sharpGeometries = chipGeometries();
    this.sharpChipRadius = Math.max(...this.sharpGeometries.map(geometryRadius));
    this.beveled = false;
    this.chips = this.sharpGeometries.map(geometry => this.createBatch(geometry, gold));
    this.chips.forEach(mesh => mesh.layers.enable(REFLECTION_LAYER));
    this.particleShapes = this.chips.map(mesh => mesh.geometry.userData.symbol);

    const star = new THREE.Shape();
    const points = [[0, 1], [0.12, 0.12], [0.78, 0], [0.12, -0.12], [0, -1],
      [-0.12, -0.12], [-0.78, 0], [-0.12, 0.12]];
    star.moveTo(...points[0]);
    points.slice(1).forEach(point => star.lineTo(...point));
    star.closePath();
    const spark = setLifetimeAppearance(new THREE.MeshBasicNodeMaterial({
      color: 0xffd070, side: THREE.DoubleSide, transparent: true, depthWrite: false, forceSinglePass: true,
    }));
    const sparkleGeometry = new THREE.ShapeGeometry(star);
    this.sparkleRadius = geometryRadius(sparkleGeometry);
    sparkleGeometry.userData.outline = points;
    this.sparks = this.createBatch(sparkleGeometry, spark);
    this.sparks.renderOrder = 1;
    // The trail cycles through the same shapes, so no head uses more than this share of a batch.
    const trailCapacity = CAPACITY * Math.ceil(TRAIL_PARTICLE_LIMIT / this.sharpGeometries.length);
    const trailParticles = this.sharpGeometries.map(geometry => {
      const batch = this.createBatch(geometry.clone(), gold, trailCapacity);
      batch.renderOrder = -0.5;
      return batch;
    });
    this.trails = new MotionTrails(trailParticles, this.sharpChipRadius);
    this.scene.add(this.trails.mesh);

    const colorType = this.isWebGL && !renderer.backend.extensions.has('EXT_color_buffer_float')
      ? THREE.UnsignedByteType : THREE.HalfFloatType;
    this.supportsSSR = colorType === THREE.HalfFloatType;
    this.supportsBloom = colorType === THREE.HalfFloatType;
    const makeTarget = (depthBuffer, type = colorType) => new THREE.RenderTarget(1, 1, {
      type, depthBuffer, colorSpace: THREE.LinearSRGBColorSpace,
    });
    this.samples = makeTarget(true);
    this.accumulation = makeTarget(false);
    this.exposureBounds = new ExposureBounds();
    this.sky = makeTarget(false);
    this.output = makeTarget(false, THREE.UnsignedByteType);

    this.weight = uniform(1);
    const exposureMaterial = new THREE.NodeMaterial();
    exposureMaterial.setValues({
      depthTest: false, depthWrite: false, transparent: true, blending: THREE.CustomBlending,
      blendSrc: THREE.OneFactor, blendDst: THREE.OneFactor,
    });
    exposureMaterial.fragmentNode = texture(this.samples.texture).mul(this.weight);
    this.exposurePass = new THREE.QuadMesh(exposureMaterial);
    this.backdropMode = uniform(0);
    this.composite = this.createComposite(texture(this.accumulation.texture));
    this.referenceDarkening = uniform(0);

    this.skyKey = '';
  }

  createComposite(sceneColor, glow) {
    const distance = uv().sub(0.5).length().mul(1.4).clamp(0, 1);
    const studio = mix(uniform(new THREE.Color(0x2c2532)), uniform(new THREE.Color(0x10141e)), distance);
    const sky = texture(this.sky.texture).rgb;
    const background = mix(studio, sky, this.backdropMode.sub(1).clamp(0, 1))
      .mul(this.backdropMode.sub(2).clamp(0, 1).oneMinus());
    const alpha = sceneColor.a.clamp(0, 1);
    const rgb = glow ? sceneColor.rgb.add(glow) : sceneColor.rgb;
    // Give the halo coverage so it survives compositing a transparent export.
    const glowAlpha = glow?.r.max(glow.g).max(glow.b).clamp(0, 1);
    const coverage = glowAlpha ? alpha.add(glowAlpha.mul(alpha.oneMinus())) : alpha;
    const opaque = this.backdropMode.min(1);
    const linear = mix(rgb.div(coverage.max(0.0001)), rgb.add(background.mul(alpha.oneMinus())), opaque);
    const displayColor = renderOutput(vec4(linear, mix(coverage, 1, opaque)), THREE.ACESFilmicToneMapping, THREE.SRGBColorSpace);
    // PNG stores straight RGB and alpha. The transparent branch has already divided out alpha.
    displayColor.premultipliedAlpha = false;
    return compositeQuad(displayColor);
  }

  createReflectionPass() {
    const surface = new THREE.RenderTarget(1, 1, {
      minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter,
      depthTexture: new THREE.DepthTexture(1, 1, THREE.UnsignedIntType),
    });
    const material = new THREE.NodeMaterial({ blending: THREE.NoBlending });
    material.fragmentNode = Fn(() => {
      const opacity = attribute('lifetimeAppearance', 'vec3').x;
      opacity.lessThan(0.04).discard();
      return vec4(packNormalToRGB(normalView), opacity);
    })();

    const beauty = texture(this.samples.texture);
    const surfaceData = texture(surface.texture);
    const normals = sample(uv => unpackRGBToNormal(surfaceData.sample(uv).rgb));
    const reflected = nodeObject(new ParticleSSRNode(beauty, surface, normals, {
      camera: this.sampleCamera, metalnessNode: this.finish.metalness, roughnessNode: this.finish.roughness,
      binaryRefine: true,
    }));
    // Each DOF and shutter sample has its own geometry and camera projection.
    reflected.updateBeforeType = THREE.NodeUpdateType.RENDER;
    reflected.resolutionScale = 0.7;
    reflected.quality.value = 0.8;
    reflected.blurQuality = 1;
    reflected.maxDistance.value = 0.8;
    reflected.thickness.value = 0.025;
    reflected.intensity.value = 0.7;
    const strength = surfaceData.a.mul(this.finish.metalness);
    const exposure = compositeQuad(vec4(beauty.rgb.add(reflected.rgb.mul(strength)), beauty.a).mul(this.weight));
    exposure.material.setValues({ transparent: true, blending: THREE.CustomBlending,
      blendSrc: THREE.OneFactor, blendDst: THREE.OneFactor });
    return { surface, material, exposure };
  }

  renderReflectionSurfaces(pass, camera) {
    const { renderer, scene } = this;
    const layers = camera.layers.mask;
    const originalMaterial = scene.overrideMaterial;
    camera.layers.set(REFLECTION_LAYER);
    scene.overrideMaterial = pass.material;
    try {
      renderer.setRenderTarget(pass.surface);
      renderer.render(scene, camera);
    } finally {
      camera.layers.mask = layers;
      scene.overrideMaterial = originalMaterial;
    }
  }

  setReferenceImage(image) {
    this.reference?.texture.dispose();
    this.reference?.quad.material.dispose();
    this.reference?.bloomQuad?.material.dispose();
    this.reference = null;
    if (!image) return;

    const map = new THREE.CanvasTexture(image);
    map.colorSpace = THREE.SRGBColorSpace;
    map.flipY = false;
    map.generateMipmaps = false;
    map.minFilter = THREE.LinearFilter;
    this.reference = { texture: map, quad: this.createReferenceComposite(map) };
  }

  createReferenceComposite(map, glow) {
    const aspect = (map.image.width / map.image.height) / (WIDTH / HEIGHT);
    const fit = vec2(Math.min(1, aspect), Math.min(1, 1 / aspect));
    const imagePoint = uv().sub(0.5).div(fit);
    const inside = imagePoint.x.abs().lessThanEqual(0.5).and(imagePoint.y.abs().lessThanEqual(0.5));
    const reference = texture(map, imagePoint.add(0.5));
    const particles = texture(this.accumulation.texture);
    const lit = glow ? vec4(particles.rgb.add(glow), particles.a) : particles;
    const foreground = lit.toneMapping(THREE.ACESFilmicToneMapping).rgb;
    const opacity = particles.a.clamp(0, 1);
    const background = reference.rgb.mul(reference.a).mul(this.referenceDarkening.oneMinus());
    const rgb = foreground.add(background.mul(inside.select(1, 0)).mul(opacity.oneMinus()));
    const display = renderOutput(vec4(rgb, 1), THREE.NoToneMapping, THREE.SRGBColorSpace);
    return compositeQuad(display);
  }

  async loadEnvironment(name, url) {
    const environment = await new HDRLoader().loadAsync(url);
    environment.mapping = THREE.EquirectangularReflectionMapping;
    this.environments[name] = environment;
  }

  setLighting(lighting) {
    const { studio, winter } = this.environments;
    const environment = this.environments[lighting] ?? winter ?? studio ?? null;
    if (this.scene.environment === environment) return;
    this.scene.environment = environment;
    const studioLighting = environment === studio;
    this.mainLight.intensity = studioLighting ? 1.5 : 3.6;
    this.rimLight.intensity = studioLighting ? 1.0 : 2.2;
    this.fillLight.intensity = studioLighting ? 0.45 : 1.1;
  }

  setChipEdges(beveled) {
    if (this.beveled === beveled) return;
    if (beveled && !this.beveledGeometries) {
      this.beveledGeometries = chipGeometries(true);
      this.beveledChipRadius = Math.max(...this.beveledGeometries.map(geometryRadius));
      this.beveledGeometries.forEach((geometry, index) => {
        const sharp = this.sharpGeometries[index];
        geometry.setAttribute('lifetimeAppearance', sharp.getAttribute('lifetimeAppearance'));
        geometry.setAttribute('paletteTint', sharp.getAttribute('paletteTint'));
      });
    }
    const geometries = beveled ? this.beveledGeometries : this.sharpGeometries;
    this.chips.forEach((mesh, index) => { mesh.geometry = geometries[index]; });
    this.beveled = beveled;
  }

  createBatch(geometry, material, capacity = CAPACITY) {
    const appearance = new THREE.InstancedBufferAttribute(new Float32Array(capacity * 3), 3);
    geometry.setAttribute('lifetimeAppearance', appearance.setUsage(THREE.DynamicDrawUsage));
    geometry.setAttribute('paletteTint',
      new THREE.InstancedBufferAttribute(new Float32Array(capacity * 3), 3).setUsage(THREE.DynamicDrawUsage));
    const mesh = new THREE.InstancedMesh(geometry, material, capacity);
    mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    mesh.setColorAt(0, new THREE.Color(1, 1, 1));
    mesh.instanceColor.setUsage(THREE.DynamicDrawUsage);
    mesh.count = 0;
    mesh.frustumCulled = false;
    this.scene.add(mesh);
    return mesh;
  }

  createPreviewTrailBatch() {
    const { map, columns, rows } = chipSilhouetteAtlas(this.sharpGeometries);
    const capacity = CAPACITY * TRAIL_PARTICLE_LIMIT;
    const geometry = new THREE.PlaneGeometry(2 / 0.92, 2 / 0.92);
    const tiles = new THREE.InstancedBufferAttribute(new Float32Array(capacity * 2), 2).setUsage(THREE.DynamicDrawUsage);
    geometry.setAttribute('trailTile', tiles);
    const atlasUV = uv().add(attribute('trailTile', 'vec2')).div(vec2(columns, rows));
    const material = setLifetimeAppearance(new THREE.MeshBasicNodeMaterial({ transparent: true, depthWrite: false }));
    material.colorNode = materialColor.mul(1.35);
    // Face-on silhouettes cover more pixels than the same chips tumbling in 3D.
    material.opacityNode = material.opacityNode.mul(texture(map, atlasUV).a).mul(0.78);
    const batch = this.createBatch(geometry, material, capacity);
    batch.renderOrder = -0.5;
    batch.userData.atlasColumns = columns;
    batch.userData.atlasRows = rows;
    return batch;
  }

  frameEffects(simulation, effects, frame) {
    const evaluated = curveSettings(effects, simulation.progressAt?.((frame - 1) * STEP) ?? 0);
    if (!Object.keys(effects.noise ?? {}).length) return evaluated;
    return modulateSettings(evaluated, EFFECT_BOUNDS, simulation.noiseAt(frame * STEP));
  }

  frameCamera(simulation, camera, effects, frame, target) {
    if (!target || (!effects.noise?.focalLength?.amount && !effects.curves?.focalLength)) return camera;
    const base = camera.getFocalLength();
    const focal = effects.curves?.focalLength
      ? curveValue(effects.curves, 'focalLength', simulation.progressAt((frame - 1) * STEP), base)
      : modulationValue(base, effects.noise.focalLength, FOCAL_LENGTH_BOUNDS, simulation.noiseAt(frame * STEP));
    const moved = this.animatedCamera.copy(camera, false);
    moved.position.sub(target).multiplyScalar(focal / base).add(target);
    moved.far = Math.max(camera.far, moved.position.distanceTo(target) + 60);
    moved.setFocalLength(focal);
    moved.updateMatrixWorld(true);
    return moved;
  }

  pickFocusDistance(camera, { x, y, width, height }) {
    const pointer = new THREE.Vector2(2 * x / width - 1, 1 - 2 * y / height);
    const ray = new THREE.Raycaster();
    ray.setFromCamera(pointer, camera);
    const particle = new THREE.Mesh(this.chips[0].geometry, this.chips[0].material);
    const center = new THREE.Vector3();
    const hits = [];
    let nearestSurface = Infinity;
    let hitDepth = null;
    let nearestPixels = 6 ** 2;
    let nearbyDepth = null;
    // Use the instance transforms from the sharp preview, including particle trails and glints.
    for (const batch of [...this.chips, this.sparks, ...this.trails.particles]) {
      particle.geometry = batch.geometry;
      particle.material = batch.material;
      const opacity = batch.geometry.getAttribute('lifetimeAppearance');
      for (let index = 0; index < batch.count; index++) {
        if (opacity.getX(index) < 0.001) continue;
        batch.getMatrixAt(index, particle.matrixWorld);
        particle.matrixWorld.premultiply(batch.matrixWorld);
        center.setFromMatrixPosition(particle.matrixWorld).applyMatrix4(camera.matrixWorldInverse);
        const depth = -center.z;
        if (depth < camera.near || depth > camera.far) continue;

        particle.raycast(ray, hits);
        for (const hit of hits) {
          if (hit.distance >= nearestSurface) continue;
          nearestSurface = hit.distance;
          hitDepth = depth;
        }
        hits.length = 0;
        if (hitDepth !== null) continue;
        center.applyMatrix4(camera.projectionMatrix);
        const pixels = ((center.x - pointer.x) * width / 2) ** 2 + ((center.y - pointer.y) * height / 2) ** 2;
        if (pixels >= nearestPixels) continue;
        nearestPixels = pixels;
        nearbyDepth = depth;
      }
    }
    return hitDepth ?? nearbyDepth;
  }

  updateInstances(simulation, time, camera, effects, width = WIDTH, height = HEIGHT, fastTrails = false, bounds) {
    const { object, chips, sparks, trails } = this;
    const chipRadius = this.beveled ? this.beveledChipRadius : this.sharpChipRadius;
    for (const [key, fallback] of Object.entries(MATERIAL_DEFAULTS)) this.finish[key].value = effects[key] ?? fallback;
    const signals = simulation.simulationNoise ? simulation.noiseAt(time) : [];
    const styles = new Map();
    chips.forEach(mesh => { mesh.count = 0; });
    sparks.count = 0;
    if (fastTrails && !trails.previewParticles && simulation.emitters.some(emitter => emitter.trailStyle === 'particles')) {
      trails.previewParticles = this.createPreviewTrailBatch();
    }
    bounds?.reset();
    trails.begin(camera, width, height, fastTrails, bounds);
    simulation.sample(time, (particle, fraction, age) => {
      const { rotation, spin, death, birth } = particle;
      const lifetime = particle.lifetime ?? (death - birth);
      const lifeScale = Math.min(1, (lifetime - age) * 7 + 0.12);
      const lifeProgress = age / lifetime;
      const opacity = THREE.MathUtils.smoothstep(1 - lifeProgress, 0, 0.75);
      const baseStyle = particle.style ?? effects;
      const curves = baseStyle.curves;
      const brightnessScale = curves?.brightnessVariation
        ? 1 + particle.brightnessJitter * curveValue(curves, 'brightnessVariation', lifeProgress, 0) / 100
        : particle.brightnessScale;
      const brightness = brightnessAt(particle.brightness ?? DEFAULT_BRIGHTNESS, lifeProgress) * brightnessScale;
      let style = baseStyle;
      if (signals.length && baseStyle.noise) {
        if (!styles.has(baseStyle)) styles.set(baseStyle, modulateSettings(baseStyle, EMITTER_BOUNDS, signals, LIVE_EMITTER_KEYS));
        style = styles.get(baseStyle);
      }
      if (curves) style = curveSettings(style, lifeProgress, key => LIVE_EMITTER_KEYS.includes(key));
      const angle = (curves?.hueVariation || baseStyle.noise?.hueVariation?.amount) && particle.hueFactor !== undefined
        ? particle.hueFactor * THREE.MathUtils.degToRad(style.hueVariation)
        : particle.hue ?? 0;
      const color = GOLD[particle.shade];
      const chipSize = particleSizeAt(particle, lifeProgress);
      const turn = curves?.rotationSpeed || curves?.rotationVariation ? particleTurnAt(particle, age, lifetime) : undefined;
      object.position.lerpVectors(particle.previous, particle.position, fraction);
      trails.add(particle, object.position, time, lifeScale, opacity, brightness, style, angle, color, chipSize, turn);
      if (particle.style?.trailOnly) return;
      object.rotation.set(...rotation);
      this.spinAxis.fromArray(spin);
      const spinSpeed = this.spinAxis.length();
      if (spinSpeed > 0) object.rotateOnAxis(this.spinAxis.divideScalar(spinSpeed), turn ?? spinSpeed * age);
      const size = chipSize * lifeScale;
      bounds?.include(object.position, size * chipRadius);
      object.scale.setScalar(size);
      object.updateMatrix();
      const mesh = chips[particle.shape];
      const index = mesh.count++;
      const tint = particleTint(particle);
      mesh.setMatrixAt(index, object.matrix);
      mesh.setColorAt(index, color);
      mesh.geometry.attributes.lifetimeAppearance.setXYZ(index, opacity, brightness, angle);
      mesh.geometry.attributes.paletteTint.setXYZ(index, ...tint);

      const glint = curves?.sparkleAmount
        ? particle.glintRoll < curveValue(curves, 'sparkleAmount', lifeProgress, 0) / 100 * particle.sparkleFactor
        : particle.glint;
      const pulse = glint ? Math.sin(particle.phase + age * particle.flashRate) : 0;
      if (pulse > 0.79) {
        const glintSize = chipSize * particle.glintSizeScale * lifeScale * (pulse - 0.70) * 7;
        object.position.applyMatrix4(camera.matrixWorldInverse);
        object.position.z += chipSize * 0.76;
        object.position.applyMatrix4(camera.matrixWorld);
        object.quaternion.copy(camera.quaternion);
        object.rotateZ(particle.phase * 0.35);
        bounds?.include(object.position, glintSize * this.sparkleRadius);
        object.scale.setScalar(glintSize);
        object.updateMatrix();
        const sparkle = sparks.count++;
        sparks.setMatrixAt(sparkle, object.matrix);
        this.sparkColor ??= new THREE.Color();
        this.sparkColor.setRGB(6 * pulse, 3.25 * pulse, 1.15 * pulse);
        sparks.setColorAt(sparkle, this.sparkColor);
        sparks.geometry.attributes.lifetimeAppearance.setXYZ(sparkle, opacity, brightness, angle);
        sparks.geometry.attributes.paletteTint.setXYZ(sparkle, ...tint);
      }
    });
    trails.finish();
    const batches = [...chips, sparks, ...trails.particles];
    if (trails.previewParticles) batches.push(trails.previewParticles);
    for (const batch of batches) {
      if (!batch.count) continue;
      batch.instanceMatrix.addUpdateRange(0, batch.count * 16);
      batch.instanceMatrix.needsUpdate = true;
      batch.instanceColor.addUpdateRange(0, batch.count * 3);
      batch.instanceColor.needsUpdate = true;
      for (const attribute of [batch.geometry.attributes.lifetimeAppearance, batch.geometry.attributes.paletteTint]) {
        attribute.addUpdateRange(0, batch.count * 3);
        attribute.needsUpdate = true;
      }
    }
    if (trails.previewParticles?.count) {
      const tiles = trails.previewParticles.geometry.attributes.trailTile;
      tiles.addUpdateRange(0, trails.previewParticles.count * 2);
      tiles.needsUpdate = true;
    }
  }

  setLensSample(camera, focus, amount, radius, angle, shape) {
    const sampled = this.sampleCamera;
    sampled.copy(camera, false);
    if (shape === 'soft-round') {
      // Invert the radial CDF for a disk with transmission that fades to zero at the rim.
      radius /= Math.sqrt(1 + Math.sqrt(1 - radius * radius));
    }
    let dx = Math.cos(angle) * radius * amount;
    let dy = Math.sin(angle) * radius * amount;
    if (shape === 'hexagonal') {
      const wedge = angle / (Math.PI / 3) % 6;
      const side = Math.floor(wedge);
      const t = wedge - side;
      const a = side * Math.PI / 3;
      const b = a + Math.PI / 3;
      // Sample six equal-area triangles from the center to the sides.
      dx = THREE.MathUtils.lerp(Math.cos(a), Math.cos(b), t) * radius * amount;
      dy = THREE.MathUtils.lerp(Math.sin(a), Math.sin(b), t) * radius * amount;
    } else if (shape === 'oval') {
      dx *= 0.65;
    }
    sampled.translateX(dx);
    sampled.translateY(dy);
    // Keep the focus plane fixed while shifting the lens across its aperture.
    const projection = sampled.projectionMatrix.elements;
    projection[8] -= projection[0] * dx / focus;
    projection[9] -= projection[5] * dy / focus;
    sampled.projectionMatrixInverse.copy(sampled.projectionMatrix).invert();
    sampled.updateMatrixWorld(true);
    return sampled;
  }

  draw(simulation, frame, camera, settings, width, height, options) {
    const { renderer, samples, accumulation, sky, output } = this;
    const { exporting, sampleCount, backdrop, black, overlay, updateOverlay, showReference, target, frameRate = FPS,
      fastTrails = false, supersampled = false, lensSamplesPerTime = 1, sharpPreview = false, overlayOnly = false } = options;
    const drawParticles = exporting || !overlayOnly;
    camera = this.frameCamera(simulation, camera, settings, frame, target);
    settings = this.frameEffects(simulation, settings, frame);
    if (sharpPreview) settings = { ...settings, depth: 0, shutter: 0 };
    this.setLighting(settings.lighting);
    if (drawParticles) this.setChipEdges(settings.beveled === true);
    const reference = !exporting && showReference ? this.reference : null;
    const environment = backdrop === 'active' ? this.scene.environment : this.environments[backdrop];
    const showBackdrop = environment && !black && !reference;
    const reflectionPass = drawParticles && settings.ssr && this.supportsSSR
      ? (this.reflectionPass ??= this.createReflectionPass()) : null;
    const timeCount = settings.depth || settings.shutter ? sampleCount : 1;
    const lensPasses = settings.depth ? lensSamplesPerTime : 1;
    const count = drawParticles ? timeCount * lensPasses : 0;
    const bounds = exporting && count > 1 && !reflectionPass ? this.exposureBounds : null;
    const focus = Math.max(camera.near * 2, settings.focus);
    const aperture = focus * settings.depth * 0.007;
    const bokehShape = aperture > 0 ? settings.bokehShape : 'round';
    const exposure = settings.shutter / (360 * frameRate);
    if (!exporting && (renderer.domElement.width !== width || renderer.domElement.height !== height)) {
      renderer.setSize(width, height, false);
    }
    if (drawParticles) samples.setSize(width, height);
    reflectionPass?.surface.setSize(width, height);
    accumulation.setSize(width, height);
    if (exporting) output.setSize(supersampled ? WIDTH : width, supersampled ? HEIGHT : height);
    else output.setSize(1, 1);
    if (camera.coordinateSystem !== renderer.coordinateSystem) {
      camera.coordinateSystem = renderer.coordinateSystem;
      camera.updateProjectionMatrix();
    }
    camera.updateMatrixWorld(true);
    if (drawParticles && exposure <= STEP) simulation.seek(frame);

    renderer.autoClear = true;
    renderer.setClearColor(0, 0);
    if (showBackdrop) {
      const key = [environment.uuid, width, height, ...camera.quaternion.toArray(), camera.fov].join(',');
      if (key !== this.skyKey) {
        this.backdrop.background = environment;
        sky.setSize(Math.min(width, 960), Math.min(height, 540));
        renderer.setRenderTarget(sky);
        renderer.render(this.backdrop, camera);
        this.skyKey = key;
      }
    } else if (this.skyKey === '') {
      renderer.setRenderTarget(sky);
      renderer.clear();
      this.skyKey = 'empty';
    }
    accumulation.scissorTest = false;
    renderer.setRenderTarget(accumulation);
    renderer.clear();
    if (count) this.weight.value = 1 / count;
    for (let index = 0; index < count; index++) {
      const timeIndex = Math.floor(index / lensPasses);
      const temporalIndex = exposure > STEP ? timeCount - 1 - timeIndex : timeIndex;
      const fraction = (temporalIndex + 0.5) / timeCount;
      const time = frame * STEP - exposure * fraction;
      if (exposure > STEP) simulation.seek(Math.max(1, Math.ceil(time / STEP)));
      // Pair positions from different parts of the aperture at the same shutter time.
      const lensIndex = timeIndex + index % lensPasses * timeCount;
      const radius = count === 1 ? 0 : Math.sqrt(((lensIndex * (count - 1)) % count + 0.5) / count);
      const sampled = this.setLensSample(camera, focus, aperture, radius, lensIndex * GOLDEN_ANGLE, bokehShape);
      this.updateInstances(simulation, time, sampled, settings, width, height, !exporting && fastTrails, bounds);
      if (bounds && !bounds.restrict(accumulation, sampled)) continue;
      const reflections = reflectionPass && this.finish.metalness.value > 0 && this.chips.some(mesh => mesh.count)
        ? reflectionPass : null;
      renderer.autoClear = true;
      renderer.setRenderTarget(samples);
      renderer.render(this.scene, sampled);
      if (reflections) this.renderReflectionSurfaces(reflections, sampled);
      renderer.autoClear = false;
      renderer.setRenderTarget(accumulation);
      (reflections?.exposure ?? this.exposurePass).render(renderer);
    }

    accumulation.scissorTest = false;
    renderer.autoClear = true;
    renderer.setRenderTarget(exporting ? output : null);
    this.backdropMode.value = black ? 3 : showBackdrop ? 2 : Number(!exporting);
    const supersampleOutput = exporting && supersampled;
    let composite;
    if (drawParticles && settings.bloom > 0 && this.supportsBloom) {
      const pass = this.bloomPass ??= nodeObject(new ParticleBloomNode(accumulation));
      pass.strength.value = settings.bloom;
      pass.threshold.value = settings.bloomThreshold ?? DEFAULT_BLOOM_THRESHOLD;
      if (reference) {
        composite = reference.bloomQuad ??= this.createReferenceComposite(reference.texture, pass.rgb);
      } else if (supersampleOutput) {
        composite = this.supersampledBloomComposite ??=
          this.createComposite(resolveSupersampled(texture(accumulation.texture)), pass.rgb);
      } else {
        composite = this.bloomComposite ??= this.createComposite(texture(accumulation.texture), pass.rgb);
      }
    } else {
      composite = reference?.quad ?? (supersampleOutput
        ? (this.supersampledComposite ??= this.createComposite(resolveSupersampled(texture(accumulation.texture))))
        : this.composite);
    }
    composite.render(renderer);
    if (overlay) {
      updateOverlay?.();
      renderer.autoClear = false;
      renderer.render(overlay, camera);
      renderer.autoClear = true;
    }
    renderer.setRenderTarget(null);
    return camera;
  }

  async readImage() {
    const { width, height } = this.output;
    const pixels = await this.renderer.readRenderTargetPixelsAsync(this.output, 0, 0, width, height);
    if (this.isWebGL) {
      const stride = width * 4;
      const rowData = new Uint8Array(stride);
      for (let row = 0; row < Math.floor(height / 2); row++) {
        const top = row * stride;
        const bottom = (height - 1 - row) * stride;
        rowData.set(pixels.subarray(top, top + stride));
        pixels.copyWithin(top, bottom, bottom + stride);
        pixels.set(rowData, bottom);
      }
    }
    return new ImageData(new Uint8ClampedArray(pixels.buffer), width, height);
  }
}

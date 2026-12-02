import {
  BufferAttribute, BufferGeometry, Color, DoubleSide, DynamicDrawUsage, Euler, Matrix4, Mesh, MeshBasicNodeMaterial, Vector3,
} from 'three/webgpu';
import { attribute, uniform } from 'three/tsl';
import { CAPACITY } from './simulation.js';
import { colorWithPalette, particleTint } from './palette-color.js';
import { TrailCurve, TRAIL_SEGMENT_LIMIT } from './trail-curve.js';

export const TRAIL_PARTICLE_LIMIT = 32;
const PREVIEW_SILHOUETTE_RADIUS = 2.5;
const HEAD_SPIN_FACTOR = 3;
const TIP_SPIN_FACTOR = 0.1;

export class MotionTrails {
  constructor(particles, particleExtent) {
    const capacity = CAPACITY * (TRAIL_SEGMENT_LIMIT + 1) * 2;
    this.positions = new BufferAttribute(new Float32Array(capacity * 3), 3).setUsage(DynamicDrawUsage);
    this.appearance = new BufferAttribute(new Float32Array(capacity * 3), 3).setUsage(DynamicDrawUsage);
    this.tint = new BufferAttribute(new Float32Array(capacity * 3), 3).setUsage(DynamicDrawUsage);
    this.indices = new BufferAttribute(new Uint32Array(CAPACITY * TRAIL_SEGMENT_LIMIT * 6), 1).setUsage(DynamicDrawUsage);
    this.ribbonStarts = new Uint32Array(CAPACITY + 1);
    const geometry = new BufferGeometry();
    geometry.setAttribute('position', this.positions);
    geometry.setAttribute('trailAppearance', this.appearance);
    geometry.setAttribute('paletteTint', this.tint);
    geometry.setIndex(this.indices);
    const material = new MeshBasicNodeMaterial({
      transparent: true, depthWrite: false, side: DoubleSide, forceSinglePass: true,
    });
    const appearance = attribute('trailAppearance', 'vec3');
    material.opacityNode = appearance.x;
    material.colorNode = colorWithPalette(uniform(new Color(0xffb62e).multiplyScalar(2.1)), appearance.z).mul(appearance.y);
    this.mesh = new Mesh(geometry, material);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = -1;
    this.particles = particles;
    this.particleExtent = particleExtent;
    this.particleRotation = new Euler();
    this.particleMatrix = new Matrix4();
    this.particlePosition = new Vector3();
    this.particleScale = new Vector3();
    this.previewRotation = new Matrix4();
    this.previewSpin = new Matrix4();
    this.cameraPosition = new Vector3();
    this.distances = new Float64Array(TRAIL_SEGMENT_LIMIT + 1);
    this.curve = new TrailCurve();
    this.view = new Vector3();
    this.sides = Array.from({ length: TRAIL_SEGMENT_LIMIT }, () => new Vector3());
    this.offset = new Vector3();
    this.count = 0;
  }

  begin(camera, width, height, fastTrails = false, bounds) {
    this.count = this.vertexCount = this.ribbonCount = 0;
    for (const batch of this.particles) batch.count = 0;
    if (this.previewParticles) this.previewParticles.count = 0;
    this.fastTrails = fastTrails && Boolean(this.previewParticles);
    this.bounds = bounds;
    if (this.fastTrails) {
      this.previewRotation.makeRotationFromQuaternion(camera.quaternion);
      camera.getWorldPosition(this.cameraPosition);
      this.pixelsPerUnit = Math.abs(camera.projectionMatrix.elements[0]) * width / 2;
      this.near = camera.near;
    }
    camera.getWorldDirection(this.view);
    this.curve.setCamera(camera, width, height);
  }

  add(particle, head, time, scale, opacity, brightness, style, angle, color, size = particle.size, turn) {
    const { historyCount, trailLengthJitter = 0, trailWidthJitter = 0 } = particle;
    const { trail = 0, trailWidth = 100, trailLengthVariation = 0, trailWidthVariation = 0 } = style;
    const widthScale = trailWidth * (1 + trailWidthVariation / 100 * trailWidthJitter);
    const duration = trail / 1000 * (1 + trailLengthVariation / 100 * trailLengthJitter);
    if (!historyCount || duration <= 0 || widthScale <= 0) return;

    const { curve, sides, offset } = this;
    const width = size * scale * 0.34 * widthScale / 100;
    const particleTrail = style.trailStyle === 'particles';
    const useAnchors = this.fastTrails && particleTrail &&
      width * this.pixelsPerUnit <= PREVIEW_SILHOUETTE_RADIUS * offset.subVectors(head, this.cameraPosition).dot(this.view);
    const segments = curve.tessellate(particle, head, time, duration, useAnchors);
    if (!segments) return;
    const { samples, fades } = curve;
    if (this.bounds) {
      // Trail chips interpolate between these points. Ribbon joins can reach twice their width.
      const extent = width * (particleTrail ? this.particleExtent : 2);
      for (let i = 0; i <= segments; i++) this.bounds.include(samples[i], extent);
    }
    if (particleTrail) {
      this.addParticles(particle, segments, width, opacity, brightness, angle, color, time, turn);
      return;
    }
    const tint = particleTint(particle);
    let firstSide = -1;
    for (let i = 0; i < segments; i++) {
      const side = sides[i].subVectors(samples[i], samples[i + 1]).cross(this.view);
      if (side.lengthSq() > 1e-9) {
        side.normalize();
        if (firstSide < 0) firstSide = i;
        else if (side.dot(sides[i - 1]) < 0) side.negate();
      } else if (firstSide >= 0) {
        side.copy(sides[i - 1]);
      }
    }
    if (firstSide < 0) return;
    for (let i = 0; i < firstSide; i++) sides[i].copy(sides[firstSide]);

    const start = this.vertexCount;
    this.ribbonStarts[this.ribbonCount++] = start;
    // Both triangles at each join share the same positions and opacity.
    for (let i = 0; i <= segments; i++) {
      const before = sides[Math.max(0, i - 1)];
      const after = sides[Math.min(i, segments - 1)];
      offset.addVectors(before, after).normalize();
      if (offset.lengthSq() === 0) offset.copy(after);
      offset.multiplyScalar(width * fades[i] / Math.max(0.5, offset.dot(after)));
      const fade = fades[i] ** 1.8 * 0.68 * opacity;
      this.vertex(samples[i], 1, fade, brightness, angle, tint);
      this.vertex(samples[i], -1, fade, brightness, angle, tint);
    }
    const indices = this.indices.array;
    for (let i = 0; i < segments; i++) {
      const vertex = start + i * 2;
      indices[this.count++] = vertex;
      indices[this.count++] = vertex + 1;
      indices[this.count++] = vertex + 2;
      indices[this.count++] = vertex + 2;
      indices[this.count++] = vertex + 1;
      indices[this.count++] = vertex + 3;
    }
  }

  addParticles(particle, segments, width, opacity, brightness, angle, color, time, turn) {
    const { particles, distances, particleRotation, particleMatrix, particlePosition, particleScale } = this;
    const { samples, fades } = this.curve;
    const { birth, phase, shape, spin } = particle;
    const tint = particleTint(particle);
    for (let i = 1; i <= segments; i++) distances[i] = distances[i - 1] + samples[i].distanceTo(samples[i - 1]);
    const length = distances[segments];
    const spacing = Math.max(width * 1.75, length / TRAIL_PARTICLE_LIMIT);
    const headTurn = turn ?? Math.hypot(...spin) * (time - birth);
    let segment = 1;
    for (let slot = 0; slot < TRAIL_PARTICLE_LIMIT; slot++) {
      const noise = Math.sin(phase * 83.1 + slot * 17.7) * 43758.5453;
      const variation = noise - Math.floor(noise);
      // A fixed offset within each interval gives clusters and gaps without frame-to-frame rerolls.
      const distance = (slot + 0.12 + 0.76 * variation) * spacing;
      if (distance >= length) break;
      while (distances[segment] <= distance) segment++;
      const fraction = (distance - distances[segment - 1]) / (distances[segment] - distances[segment - 1]);
      const fade = fades[segment - 1] * (1 - fraction) + fades[segment] * fraction;
      const alpha = opacity * fade ** 1.6 * 0.9;
      if (alpha < 0.001) continue;
      const flash = Math.max(0, Math.sin(time * (9 + variation * 7) + phase + slot * 2.4)) ** 5;
      const radius = width * (0.44 + 0.37 * variation) * (0.36 + 0.64 * fade);
      const spinFactor = HEAD_SPIN_FACTOR + (TIP_SPIN_FACTOR - HEAD_SPIN_FACTOR) * distance / length;
      const orientation = phase - slot * 2.1 + headTurn * spinFactor;
      particlePosition.lerpVectors(samples[segment - 1], samples[segment], fraction);
      const shapeIndex = (shape + slot) % particles.length;
      let batch = particles[shapeIndex];
      if (this.fastTrails) {
        const depth = this.offset.subVectors(particlePosition, this.cameraPosition).dot(this.view);
        if (depth < this.near - radius) continue;
        if (radius * this.pixelsPerUnit <= PREVIEW_SILHOUETTE_RADIUS * depth) batch = this.previewParticles;
      }
      if (batch === this.previewParticles) {
        const { atlasColumns, atlasRows } = batch.userData;
        // Canvas textures flip vertically on upload. The first row is at the top of the atlas.
        batch.geometry.attributes.trailTile.setXY(batch.count, shapeIndex % atlasColumns,
          atlasRows - 1 - Math.floor(shapeIndex / atlasColumns));
        particleMatrix.multiplyMatrices(this.previewRotation, this.previewSpin.makeRotationZ(orientation));
      } else {
        particleRotation.set(phase + slot * 1.7, variation * Math.PI * 2, orientation);
        particleMatrix.makeRotationFromEuler(particleRotation);
      }
      particleMatrix.scale(particleScale.setScalar(radius)).setPosition(particlePosition);
      const { lifetimeAppearance, paletteTint } = batch.geometry.attributes;
      const index = batch.count++;
      batch.setMatrixAt(index, particleMatrix);
      batch.setColorAt(index, color);
      lifetimeAppearance.setXYZ(index, alpha, brightness * (1.12 + 1.05 * flash), angle);
      paletteTint.setXYZ(index, ...tint);
    }
  }

  vertex(point, sign, opacity, brightness, angle, tint) {
    const index = this.vertexCount++;
    const { x, y, z } = this.offset;
    this.positions.setXYZ(index, point.x + sign * x, point.y + sign * y, point.z + sign * z);
    this.appearance.setXYZ(index, opacity, brightness, angle);
    this.tint.setXYZ(index, ...tint);
  }

  finish() {
    this.ribbonStarts[this.ribbonCount] = this.vertexCount;
    this.mesh.visible = this.count > 0;
    this.mesh.geometry.setDrawRange(0, this.count);
    if (!this.count) return;
    this.indices.addUpdateRange(0, this.count);
    this.indices.needsUpdate = true;
    for (const attribute of [this.positions, this.appearance, this.tint]) {
      attribute.addUpdateRange(0, this.vertexCount * 3);
      attribute.needsUpdate = true;
    }
  }
}

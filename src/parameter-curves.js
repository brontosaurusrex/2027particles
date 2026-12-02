import { brightnessAt } from './lifetime.js';

export const PARTICLE_CURVE_KEYS = new Set([
  'size', 'sizeVariation', 'hueVariation', 'brightnessVariation', 'sparkleAmount', 'rotationSpeed', 'rotationVariation',
  'trail', 'trailWidth', 'trailLengthVariation', 'trailWidthVariation',
]);

export function curveValue(curves, key, progress, base) {
  return curves?.[key] ? brightnessAt(curves[key], progress) : base;
}

export function curveSettings(settings, progress, include) {
  if (!settings.curves) return settings;
  let result = settings;
  for (const [key, curve] of Object.entries(settings.curves)) {
    if (include && !include(key)) continue;
    if (result === settings) result = { ...settings };
    result[key] = brightnessAt(curve, progress);
  }
  return result;
}

export const isParticleCurve = key => PARTICLE_CURVE_KEYS.has(key);
export const isEmitterTimelineCurve = key => !isParticleCurve(key);

export function particleSizeAt(particle, progress) {
  const curves = particle.style?.curves;
  if (!curves?.size && !curves?.sizeVariation) return particle.size;
  const base = curveValue(curves, 'size', progress, particle.baseSize);
  const variation = curveValue(curves, 'sizeVariation', progress, particle.baseSizeVariation) / 100;
  return base * (1 + particle.sizeJitter * variation) * particle.sizeFactor;
}

export function particleTurnAt(particle, age, lifetime) {
  const curves = particle.style?.curves;
  if (!curves?.rotationSpeed && !curves?.rotationVariation) return Math.hypot(...particle.spin) * age;
  const baseSpeed = particle.baseRotationSpeed;
  const baseVariation = particle.baseRotationVariation;
  // Both parameters use the same smoothstep segments. Integrate their product to keep rotation continuous.
  const progress = Math.max(0, Math.min(1, age / lifetime)) * 4;
  let integral = 0;
  for (let index = 0; index < progress; index++) {
    const t = Math.min(1, progress - index);
    const speed = curves.rotationSpeed?.[index] ?? baseSpeed;
    const speedChange = (curves.rotationSpeed?.[index + 1] ?? baseSpeed) - speed;
    const factor = 1 + particle.rotationJitter * (curves.rotationVariation?.[index] ?? baseVariation) / 100;
    const factorChange = particle.rotationJitter *
      ((curves.rotationVariation?.[index + 1] ?? baseVariation) - (curves.rotationVariation?.[index] ?? baseVariation)) / 100;
    const blend = t ** 3 - t ** 4 / 2;
    const blendSquared = t ** 5 * (9 / 5 - 2 * t + 4 / 7 * t * t);
    integral += speed * factor * t + (speed * factorChange + speedChange * factor) * blend +
      speedChange * factorChange * blendSquared;
  }
  return integral * lifetime / 4 * Math.PI / 180 * particle.spinFactor;
}

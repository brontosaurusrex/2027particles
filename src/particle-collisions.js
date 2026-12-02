export const COLLISION_DEFAULTS = { enabled: false, bounce: 50 };
export const BOUNCE_BOUNDS = [0, 100];

const cellKey = (x, y, z) => `${x},${y},${z}`;

export class ParticleCollisions {
  constructor() {
    this.cells = new Map();
    this.bounds = [];
  }

  resolve(particles, start, end, bounce, radiusFor) {
    const { cells, bounds } = this;
    cells.clear();
    let cellSize = 0.05;
    let used = 0;
    for (const particle of particles) {
      if (particle.birth >= end || particle.death <= end) continue;
      const { position, previous } = particle;
      const size = radiusFor ? radiusFor(particle) : particle.size;
      const entry = bounds[used] ?? (bounds[used] = {});
      used++;
      entry.particle = particle;
      entry.radius = size;
      entry.minX = Math.min(position.x, previous.x) - size;
      entry.minY = Math.min(position.y, previous.y) - size;
      entry.minZ = Math.min(position.z, previous.z) - size;
      entry.maxX = Math.max(position.x, previous.x) + size;
      entry.maxY = Math.max(position.y, previous.y) + size;
      entry.maxZ = Math.max(position.z, previous.z) + size;
      // Each swept sphere fits within a cell width, so only neighboring cells can meet.
      const travel = Math.max(Math.abs(position.x - previous.x), Math.abs(position.y - previous.y),
        Math.abs(position.z - previous.z));
      cellSize = Math.max(cellSize, 2 * size + travel);
    }
    bounds.length = used;
    const midpointScale = 0.5 / cellSize;
    for (const entry of bounds) {
      const { position, previous } = entry.particle;
      const x = Math.floor((position.x + previous.x) * midpointScale);
      const y = Math.floor((position.y + previous.y) * midpointScale);
      const z = Math.floor((position.z + previous.z) * midpointScale);
      const key = cellKey(x, y, z);
      let cell = cells.get(key);
      if (!cell) {
        cell = { x, y, z, entries: [] };
        cells.set(key, cell);
      }
      cell.entries.push(entry);
    }
    for (const { entries } of cells.values()) entries.sort((a, b) => a.minX - b.minX);
    for (const { x, y, z, entries } of cells.values()) {
      for (let i = 0; i < entries.length; i++) {
        for (let j = i + 1; j < entries.length; j++) {
          if (entries[j].minX > entries[i].maxX) break;
          resolvePair(entries[i], entries[j], start, end, bounce);
        }
      }
      // Visit one half of the neighborhood so each pair is resolved once.
      for (let dx = 0; dx <= 1; dx++) {
        for (let dy = dx === 0 ? 0 : -1; dy <= 1; dy++) {
          for (let dz = dx === 0 && dy === 0 ? 1 : -1; dz <= 1; dz++) {
            const neighbor = cells.get(cellKey(x + dx, y + dy, z + dz));
            if (!neighbor) continue;
            for (const a of entries) {
              for (const b of neighbor.entries) {
                if (b.minX > a.maxX) break;
                if (b.maxX >= a.minX) resolvePair(a, b, start, end, bounce);
              }
            }
          }
        }
      }
    }
  }
}

function resolvePair(first, second, start, end, bounce) {
  if (first.minY > second.maxY || first.maxY < second.minY || first.minZ > second.maxZ || first.maxZ < second.minZ) return;
  const a = first.particle, b = second.particle;
  const radius = first.radius + second.radius;
  const radiusSquared = radius * radius;
  const dx = b.position.x - a.position.x;
  const dy = b.position.y - a.position.y;
  const dz = b.position.z - a.position.z;
  const distanceSquared = dx * dx + dy * dy + dz * dz;
  const aStart = Math.max(start, a.birth);
  const bStart = Math.max(start, b.birth);
  const overlapStart = Math.max(aStart, bStart);
  const remaining = end - overlapStart;
  // Sample both paths from the later birth so they can only meet while both are alive.
  const aFraction = remaining / (end - aStart);
  const bFraction = remaining / (end - bStart);
  const moveX = (b.position.x - b.previous.x) * bFraction - (a.position.x - a.previous.x) * aFraction;
  const moveY = (b.position.y - b.previous.y) * bFraction - (a.position.y - a.previous.y) * aFraction;
  const moveZ = (b.position.z - b.previous.z) * bFraction - (a.position.z - a.previous.z) * aFraction;
  if (Math.abs(dx) > radius + Math.abs(moveX) || Math.abs(dy) > radius + Math.abs(moveY) ||
      Math.abs(dz) > radius + Math.abs(moveZ)) return;

  const sx = dx - moveX, sy = dy - moveY, sz = dz - moveZ;
  const initialGap = sx * sx + sy * sy + sz * sz - radiusSquared;
  const approach = sx * moveX + sy * moveY + sz * moveZ;
  let impact = 1;
  let nx = dx, ny = dy, nz = dz;
  if (initialGap >= 0 && approach < 0) {
    const travelSquared = moveX * moveX + moveY * moveY + moveZ * moveZ;
    const discriminant = approach * approach - travelSquared * initialGap;
    if (discriminant >= 0) {
      const entry = initialGap / (-approach + Math.sqrt(discriminant));
      if (entry < 1) {
        impact = entry;
        nx = sx + moveX * entry;
        ny = sy + moveY * entry;
        nz = sz + moveZ * entry;
      }
    }
  }
  if (impact === 1 && distanceSquared >= radiusSquared) return;

  const vx = b.velocity.x - a.velocity.x;
  const vy = b.velocity.y - a.velocity.y;
  const vz = b.velocity.z - a.velocity.z;
  let separation = Math.sqrt(nx * nx + ny * ny + nz * nz);
  if (separation < 1e-12) {
    nx = sx; ny = sy; nz = sz;
    separation = Math.sqrt(nx * nx + ny * ny + nz * nz);
  }
  if (separation < 1e-12) {
    nx = -vx; ny = -vy; nz = -vz;
    separation = Math.sqrt(nx * nx + ny * ny + nz * nz);
  }
  if (separation < 1e-12) {
    nx = 1; ny = 0; nz = 0;
    separation = 1;
  }
  nx /= separation;
  ny /= separation;
  nz /= separation;

  // Share the impulse according to mass, approximated by particle volume.
  const massA = first.radius ** 3, massB = second.radius ** 3;
  const shareA = massB / (massA + massB);
  const shareB = 1 - shareA;
  const speed = Math.max(0, -(vx * nx + vy * ny + vz * nz));
  const impulse = (1 + bounce) * speed;
  const correction = impact < 1 ? impulse * remaining * (1 - impact) : radius - Math.sqrt(distanceSquared);
  const aShift = correction * shareA, bShift = correction * shareB;
  a.position.x -= nx * aShift;
  a.position.y -= ny * aShift;
  a.position.z -= nz * aShift;
  b.position.x += nx * bShift;
  b.position.y += ny * bShift;
  b.position.z += nz * bShift;
  const aImpulse = impulse * shareA, bImpulse = impulse * shareB;
  a.velocity.x -= nx * aImpulse;
  a.velocity.y -= ny * aImpulse;
  a.velocity.z -= nz * aImpulse;
  b.velocity.x += nx * bImpulse;
  b.velocity.y += ny * bImpulse;
  b.velocity.z += nz * bImpulse;
}

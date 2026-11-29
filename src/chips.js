import { BufferGeometry, CanvasTexture, ExtrudeGeometry, Float32BufferAttribute, Path, Shape, Vector3 } from 'three/webgpu';
import outlines from './particle-glyphs.json' with { type: 'json' };

const DEPTH = 0.22;
const BEVEL = 0.022;

function trace(path, [start, ...vertices]) {
  path.moveTo(...start);
  for (const vertex of vertices) path.lineTo(...vertex);
  path.closePath();
  return path;
}

function facetedStar() {
  // Add a pyramid to each face of a cuboctahedron. The six axial tips are longer.
  const vertices = [];
  const axial = [];
  const diagonal = [];
  for (let axis = 0; axis < 3; axis++) {
    for (const sign of [-1, 1]) {
      axial.push(new Vector3().setComponent(axis, sign));
      for (const other of [-1, 1]) {
        const point = [0.31 * sign, 0.31 * other];
        point.splice(axis, 0, 0);
        vertices.push(new Vector3(...point));
      }
    }
  }
  for (const x of [-1, 1]) {
    for (const y of [-1, 1]) {
      for (const z of [-1, 1]) diagonal.push(new Vector3(x, y, z).normalize());
    }
  }

  const facets = [];
  for (const normal of [...axial, ...diagonal]) {
    const plane = Math.max(...vertices.map(point => normal.dot(point)));
    const ring = vertices.filter(point => plane - normal.dot(point) < 1e-6);
    const tangent = new Vector3(0, 0, 1);
    if (Math.abs(normal.z) > 0.9) tangent.set(1, 0, 0);
    tangent.cross(normal).normalize();
    const bitangent = normal.clone().cross(tangent);
    const angle = point => Math.atan2(point.dot(bitangent), point.dot(tangent));
    ring.sort((a, b) => angle(a) - angle(b));
    const tip = normal.clone().multiplyScalar(ring.length === 4 ? 1 : 0.83);
    ring.forEach((point, index) => {
      facets.push([point, ring[(index + 1) % ring.length], tip].map(vertex => vertex.toArray()));
    });
  }
  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new Float32BufferAttribute(facets.flat(2), 3));
  geometry.computeVertexNormals();
  geometry.userData.symbol = 'faceted-star';
  geometry.userData.facets = facets;
  return geometry;
}

export function chipGeometries(beveled = false) {
  const depth = beveled ? DEPTH - BEVEL * 2 : DEPTH;
  const options = beveled ? {
    depth, bevelEnabled: true, bevelThickness: BEVEL, bevelSize: BEVEL, bevelOffset: -BEVEL, bevelSegments: 3,
  } : { depth, bevelEnabled: false };
  const geometries = Object.entries(outlines).map(([symbol, faces]) => {
    const shapes = faces.map(([outer, ...holes]) => {
      const shape = trace(new Shape(), outer);
      shape.holes = holes.map(hole => trace(new Path(), hole));
      return shape;
    });
    const geometry = new ExtrudeGeometry(shapes, options);
    geometry.translate(0, 0, -depth / 2);
    geometry.userData.symbol = symbol;
    geometry.userData.faces = faces;
    geometry.userData.depth = DEPTH;
    return geometry;
  });
  geometries.push(facetedStar());
  return geometries;
}

export function chipSilhouetteAtlas(geometries) {
  const tileSize = 64;
  const columns = 4;
  const rows = Math.ceil(geometries.length / columns);
  const canvas = document.createElement('canvas');
  canvas.width = columns * tileSize;
  canvas.height = rows * tileSize;
  const context = canvas.getContext('2d');
  context.fillStyle = '#fff';
  for (const [index, geometry] of geometries.entries()) {
    context.save();
    context.translate((index % columns + 0.5) * tileSize, (Math.floor(index / columns) + 0.5) * tileSize);
    context.scale(tileSize * 0.46, -tileSize * 0.46);
    const { faces, facets } = geometry.userData;
    if (facets) {
      for (const triangle of facets) {
        context.beginPath();
        trace(context, triangle);
        context.fill();
      }
    } else {
      for (const contours of faces) {
        context.beginPath();
        for (const contour of contours) trace(context, contour);
        context.fill('evenodd');
      }
    }
    context.restore();
  }
  return { map: new CanvasTexture(canvas), columns, rows };
}

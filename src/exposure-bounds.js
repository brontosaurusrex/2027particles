import { Box3, Matrix4, Vector4 } from 'three/webgpu';

// Leave room for rasterization, texture filtering and Float32 geometry.
const PIXEL_PADDING = 4;

export class ExposureBounds {
  constructor() {
    this.box = new Box3();
    this.projection = new Matrix4();
    this.corner = new Vector4();
  }

  reset() {
    this.box.makeEmpty();
  }

  include({ x, y, z }, radius) {
    const { min, max } = this.box;
    min.set(Math.min(min.x, x - radius), Math.min(min.y, y - radius), Math.min(min.z, z - radius));
    max.set(Math.max(max.x, x + radius), Math.max(max.y, y + radius), Math.max(max.z, z + radius));
  }

  restrict(target, camera) {
    target.scissorTest = false;
    if (this.box.isEmpty()) return false;

    const { min, max } = this.box;
    const { width, height } = target;
    const { corner, projection } = this;
    projection.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    let left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity;
    for (let i = 0; i < 8; i++) {
      corner.set(i & 1 ? max.x : min.x, i & 2 ? max.y : min.y, i & 4 ? max.z : min.z, 1);
      corner.applyMatrix4(projection);
      // Near-plane intersections need the renderer's homogeneous clipping.
      if (corner.w <= camera.near) return true;
      const x = (0.5 + 0.5 * corner.x / corner.w) * width;
      const y = (0.5 - 0.5 * corner.y / corner.w) * height;
      if (!Number.isFinite(x) || !Number.isFinite(y)) return true;
      left = Math.min(left, x);
      top = Math.min(top, y);
      right = Math.max(right, x);
      bottom = Math.max(bottom, y);
    }

    left = Math.max(0, Math.floor(left) - PIXEL_PADDING);
    top = Math.max(0, Math.floor(top) - PIXEL_PADDING);
    right = Math.min(width, Math.ceil(right) + PIXEL_PADDING);
    bottom = Math.min(height, Math.ceil(bottom) + PIXEL_PADDING);
    if (left >= right || top >= bottom) return false;
    target.scissor.set(left, top, right - left, bottom - top);
    target.scissorTest = true;
    return true;
  }
}

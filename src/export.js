import { BlobReader, ZipWriter } from '@zip.js/zip.js';
import { Simulation, simulationFrameAtRate } from './simulation.js';
import { ANIMATION_SUPERSAMPLE, WIDTH, HEIGHT } from './renderer.js';
import { DEFAULT_EXPORT_GPU_FRAMES, MAX_EXPORT_GPU_FRAMES } from './project.js';

export const ARCHIVE_NAME = '2027particles.zip';
export const FULL_DOF_SAMPLES = 24;
export const HIGH_DOF_SAMPLES = FULL_DOF_SAMPLES * 2;
const PRINT_WIDTH = WIDTH * 2;
const PRINT_HEIGHT = HEIGHT * 2;
const PRINT_PPI = 300;

export async function numberedExportName(filename) {
  let database;
  let suffix;
  try {
    database = await new Promise((resolve, reject) => {
      const open = indexedDB.open('2027particles-export-names', 1);
      open.onupgradeneeded = () => open.result.createObjectStore('numbers', { autoIncrement: true });
      open.onsuccess = () => resolve(open.result);
      open.onerror = () => reject(open.error);
    });
    const number = await new Promise((resolve, reject) => {
      const transaction = database.transaction('numbers', 'readwrite');
      const numbers = transaction.objectStore('numbers');
      const entry = numbers.add(null);
      // IndexedDB keeps advancing the key generator even after a row is deleted.
      entry.onsuccess = () => numbers.delete(entry.result);
      transaction.oncomplete = () => resolve(entry.result);
      transaction.onabort = () => reject(transaction.error);
    });
    suffix = String(number).padStart(3, '0');
  } catch {
    // Keep export available when this browser blocks persistent storage.
    const random = crypto.getRandomValues(new Uint32Array(1))[0].toString(36);
    suffix = `${Date.now()}-${random}`;
  } finally {
    database?.close();
  }
  const extension = filename.lastIndexOf('.');
  return `${filename.slice(0, extension)}_${suffix}${filename.slice(extension)}`;
}

function exportSampling(snapshot) {
  if (!(snapshot.effects.depth > 0 || snapshot.effects.noise?.depth?.amount ||
      snapshot.effects.curves?.depth?.some(value => value > 0))) return { sampleCount: 16 };
  const sampleCount = snapshot.dofSamples ?? FULL_DOF_SAMPLES;
  return sampleCount === HIGH_DOF_SAMPLES
    ? { sampleCount: FULL_DOF_SAMPLES, lensSamplesPerTime: 2 }
    : { sampleCount };
}

export async function renderPrintFrame(view, snapshot, signal, onProgress) {
  const simulation = new Simulation(snapshot.forces, snapshot.emitters, view.particleShapes, snapshot.visibleEmitterIds,
    snapshot.noiseSources, snapshot.durationFrames);
  const camera = snapshot.camera.clone();
  const canvas = new OffscreenCanvas(PRINT_WIDTH, PRINT_HEIGHT);
  const context = canvas.getContext('2d');
  // Reflections and bloom can cross tile boundaries.
  const fullFrame = (snapshot.effects.ssr && view.supportsSSR) || (snapshot.effects.bloom > 0 && view.supportsBloom);
  const width = fullFrame ? PRINT_WIDTH : WIDTH;
  const height = fullFrame ? PRINT_HEIGHT : HEIGHT;
  const tileCount = PRINT_WIDTH * PRINT_HEIGHT / (width * height);
  const sampling = exportSampling(snapshot);
  let completed = 0;
  for (let y = 0; y < PRINT_HEIGHT; y += height) {
    for (let x = 0; x < PRINT_WIDTH; x += width) {
      signal.throwIfAborted();
      camera.setViewOffset(PRINT_WIDTH, PRINT_HEIGHT, x, y, width, height);
      view.draw(simulation, snapshot.frame, camera, snapshot.effects, width, height, {
        exporting: true, ...sampling, black: snapshot.black, frameRate: snapshot.frameRate, target: snapshot.target,
      });
      const tile = await view.readImage();
      signal.throwIfAborted();
      context.putImageData(tile, x, y);
      onProgress(++completed, tileCount);
    }
  }
  const png = await canvas.convertToBlob({ type: 'image/png' });
  signal.throwIfAborted();
  return pngWithMetadata(png, PRINT_PPI);
}

function pngChunk(type, data) {
  const bytes = new Uint8Array(12 + data.length);
  const chunk = new DataView(bytes.buffer);
  chunk.setUint32(0, data.length);
  chunk.setUint32(4, type);
  bytes.set(data, 8);
  let crc = 0xffffffff;
  for (const byte of bytes.subarray(4, 8 + data.length)) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
  }
  chunk.setUint32(8 + data.length, (crc ^ 0xffffffff) >>> 0);
  return bytes;
}

const SRGB = 0x73524742;
const PHYS = 0x70485973;
const colorChunks = new Set([SRGB, 0x69434350, 0x67414d41, 0x6348524d, 0x63494350]);
const srgbChunk = pngChunk(SRGB, Uint8Array.of(0));

async function pngWithMetadata(png, ppi) {
  // The encoder receives sRGB canvas pixels. Use one unambiguous color declaration.
  const parts = [png.slice(0, 8)];
  for (let offset = 8; offset + 8 <= png.size;) {
    const header = new DataView(await png.slice(offset, offset + 8).arrayBuffer());
    const next = offset + header.getUint32(0) + 12;
    const type = header.getUint32(4);
    if (type === 0x49444154) {
      if (ppi) {
        const data = new DataView(new ArrayBuffer(9));
        const ppm = Math.round(ppi / 0.0254);
        data.setUint32(0, ppm);
        data.setUint32(4, ppm);
        data.setUint8(8, 1);
        parts.push(pngChunk(PHYS, new Uint8Array(data.buffer)));
      }
      return new Blob([...parts, png.slice(offset)], { type: 'image/png' });
    }
    if (!colorChunks.has(type) && (type !== PHYS || !ppi)) parts.push(png.slice(offset, next));
    if (type === 0x49484452) parts.push(srgbChunk);
    offset = next;
  }
  throw new Error('Could not tag the exported PNG.');
}

export async function temporaryExport(extension) {
  const directory = await navigator.storage.getDirectory();
  const temporaryName = `particles-${crypto.randomUUID()}.${extension}`;
  const handle = await directory.getFileHandle(temporaryName, { create: true });
  return { handle, directory, temporaryName };
}

export async function chooseDestination(filename = ARCHIVE_NAME) {
  if (typeof window.showSaveFilePicker === 'function') {
    try {
      const handle = await window.showSaveFilePicker({
        suggestedName: filename,
        types: [{ description: 'ZIP archive', accept: { 'application/zip': ['.zip'] } }],
      });
      return { handle };
    } catch (error) {
      if (error.name === 'AbortError') throw error;
      if (error.name !== 'SecurityError' && error.name !== 'NotSupportedError') throw error;
    }
  }
  return temporaryExport('zip');
}

export async function discardDestination(destination) {
  if (destination?.directory) await destination.directory.removeEntry(destination.temporaryName);
}

export async function renderFrames(view, snapshot, signal, receive, onProgress, onFrame) {
  const simulation = new Simulation(snapshot.forces, snapshot.emitters, view.particleShapes, snapshot.visibleEmitterIds,
    snapshot.noiseSources, snapshot.durationFrames);
  const { firstFrame = 1, frameCount, frameRate } = snapshot;
  const sampling = exportSampling(snapshot);
  const supersampled = snapshot.renderScale === 150;
  const scale = supersampled ? ANIMATION_SUPERSAMPLE : 1;
  const selectedLimit = Number.isInteger(snapshot.gpuFrames)
    ? Math.max(1, Math.min(snapshot.gpuFrames, MAX_EXPORT_GPU_FRAMES)) : DEFAULT_EXPORT_GPU_FRAMES;
  const readbackLimit = view.isWebGL ? 1 : selectedLimit;
  const pendingReads = [];
  let pendingWrite = Promise.resolve();
  let lastYield = performance.now();

  async function writeNextFrame() {
    const { frame, read } = pendingReads.shift();
    const image = await read;
    await pendingWrite;
    signal.throwIfAborted();
    onFrame?.(image, frame);
    pendingWrite = Promise.resolve(receive(image, frame)).then(() => {
      signal.throwIfAborted();
      onProgress(frame - firstFrame + 1);
    });
    // Encoding can fail while later frames are rendering or being read back.
    pendingWrite.catch(() => {});
  }

  try {
    for (let frame = firstFrame; frame < firstFrame + frameCount; frame++) {
      if (readbackLimit > DEFAULT_EXPORT_GPU_FRAMES && performance.now() - lastYield >= 48) {
        // Large batches can spend several frames on the main thread before awaiting a read.
        await new Promise(resolve => setTimeout(resolve, 0));
        lastYield = performance.now();
      }
      signal.throwIfAborted();
      view.draw(simulation, simulationFrameAtRate(frame, frameRate), snapshot.camera, snapshot.effects, WIDTH * scale, HEIGHT * scale, {
        exporting: true, supersampled, ...sampling, frameRate, target: snapshot.target, backdrop: snapshot.winter ? 'winter' : undefined,
        black: snapshot.black,
      });
      // The WebGPU backend submits the copy into its own buffer before returning.
      const read = view.readImage();
      read.catch(() => {});
      pendingReads.push({ frame, read });
      if (pendingReads.length === readbackLimit) await writeNextFrame();
    }
    while (pendingReads.length) await writeNextFrame();
    await pendingWrite;
    signal.throwIfAborted();
  } finally {
    // Drain the GPU reads and active writer before releasing the export.
    await Promise.allSettled([pendingWrite, ...pendingReads.map(({ read }) => read)]);
  }
}

export async function renderArchive(view, snapshot, destination, signal, onProgress, onFrame) {
  const png = new OffscreenCanvas(WIDTH, HEIGHT);
  const context = png.getContext('2d');
  const writer = (await destination.handle.createWritable()).getWriter();
  const stream = new WritableStream({
    write: chunk => writer.write(chunk),
    close: () => writer.close(),
    abort: reason => writer.abort(reason),
  });
  const zip = new ZipWriter(stream);

  try {
    await renderFrames(view, snapshot, signal, async (image, frame) => {
      context.putImageData(image, 0, 0);
      const blob = await pngWithMetadata(await png.convertToBlob({ type: 'image/png' }));
      signal.throwIfAborted();
      await zip.add(`frame_${String(frame).padStart(4, '0')}.png`, new BlobReader(blob), {
        level: 0, useWebWorkers: false, signal,
      });
    }, onProgress, onFrame);
    await zip.close();
    return destination.directory ? await destination.handle.getFile() : null;
  } catch (error) {
    await writer.abort(error).catch(() => {});
    throw error;
  } finally {
    writer.releaseLock();
  }
}

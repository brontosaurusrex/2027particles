import { MAX_FILE_BYTES, decodeProject } from './project.js';

const UUID_ATOM = 0x75756964; // 'uuid'
const PROJECT_UUID = Uint8Array.of(
  0xa0, 0xcd, 0x74, 0x4e, 0x29, 0x53, 0x42, 0xa7, 0x9e, 0x3b, 0x2a, 0x5d, 0x5a, 0xed, 0xeb, 0x25,
);
const HEADER_BYTES = 8;
const EXTENDED_HEADER_BYTES = 16;

export function encodeMovieProject(json) {
  const payload = new TextEncoder().encode(json);
  if (payload.length > MAX_FILE_BYTES) throw new Error('The project exceeds the 4 MB MOV attachment limit.');
  const payloadStart = HEADER_BYTES + PROJECT_UUID.length;
  const atom = new Uint8Array(payloadStart + payload.length);
  const header = new DataView(atom.buffer);
  header.setUint32(0, atom.length);
  header.setUint32(4, UUID_ATOM);
  atom.set(PROJECT_UUID, HEADER_BYTES);
  atom.set(payload, payloadStart);
  return atom.buffer;
}

function invalidMovie() {
  return new Error('Could not read the MOV container.');
}

export async function readMovieProject(file) {
  // Walk top-level headers by size and skip over the media payload, even in multi-GB files.
  for (let offset = 0; offset < file.size;) {
    const remaining = file.size - offset;
    if (remaining < HEADER_BYTES) throw invalidMovie();
    const header = new DataView(await file.slice(offset, offset + EXTENDED_HEADER_BYTES).arrayBuffer());
    const size = header.getUint32(0);
    const headerBytes = size === 1 ? EXTENDED_HEADER_BYTES : HEADER_BYTES;
    if (remaining < headerBytes) throw invalidMovie();
    let length = size || remaining;
    if (size === 1) {
      const extended = header.getBigUint64(HEADER_BYTES);
      if (extended > BigInt(remaining)) throw invalidMovie();
      length = Number(extended);
    }
    if (length < headerBytes || length > remaining) throw invalidMovie();
    const end = offset + length;
    if (header.getUint32(4) === UUID_ATOM) {
      const idStart = offset + headerBytes;
      const payloadStart = idStart + PROJECT_UUID.length;
      if (payloadStart > end) throw invalidMovie();
      const id = new Uint8Array(await file.slice(idStart, payloadStart).arrayBuffer());
      if (PROJECT_UUID.every((byte, index) => byte === id[index])) {
        if (end - payloadStart > MAX_FILE_BYTES) throw new Error('The project exceeds the 4 MB MOV attachment limit.');
        return decodeProject(await file.slice(payloadStart, end).text());
      }
    }
    offset = end;
  }
  throw new Error('This MOV does not contain an embedded 2027 Particles project.');
}

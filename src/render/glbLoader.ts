import type { MeshGeometry } from './vehicleMeshes';

interface GltfAccessor {
  bufferView?: number;
  byteOffset?: number;
  componentType: number;
  count: number;
  type: string;
}

interface GltfBufferView {
  buffer: number;
  byteOffset?: number;
  byteLength: number;
  byteStride?: number;
}

interface GltfPrimitive {
  attributes?: { POSITION?: number; NORMAL?: number };
  indices?: number;
  mode?: number;
}

interface GltfJson {
  accessors?: GltfAccessor[];
  bufferViews?: GltfBufferView[];
  meshes?: { primitives?: GltfPrimitive[] }[];
}

function readVec3Accessor(
  json: GltfJson,
  bin: DataView,
  accIdx: number
): Float32Array | null {
  const acc = json.accessors?.[accIdx];
  if (!acc || acc.bufferView === undefined || acc.type !== 'VEC3' || acc.componentType !== 5126) {
    return null;
  }
  const bv = json.bufferViews?.[acc.bufferView];
  if (!bv) return null;
  const base = (bv.byteOffset ?? 0) + (acc.byteOffset ?? 0);
  const stride = bv.byteStride ?? 12;
  const out = new Float32Array(acc.count * 3);
  for (let i = 0; i < acc.count; i++) {
    const o = base + i * stride;
    out[i * 3] = bin.getFloat32(o, true);
    out[i * 3 + 1] = bin.getFloat32(o + 4, true);
    out[i * 3 + 2] = bin.getFloat32(o + 8, true);
  }
  return out;
}

function readIndexAccessor(
  json: GltfJson,
  bin: DataView,
  accIdx: number
): Uint32Array | null {
  const acc = json.accessors?.[accIdx];
  if (!acc || acc.bufferView === undefined) return null;
  const bv = json.bufferViews?.[acc.bufferView];
  if (!bv) return null;
  const base = (bv.byteOffset ?? 0) + (acc.byteOffset ?? 0);
  const out = new Uint32Array(acc.count);
  if (acc.componentType === 5123) {
    for (let i = 0; i < acc.count; i++) out[i] = bin.getUint16(base + i * 2, true);
  } else if (acc.componentType === 5125) {
    for (let i = 0; i < acc.count; i++) out[i] = bin.getUint32(base + i * 4, true);
  } else if (acc.componentType === 5121) {
    for (let i = 0; i < acc.count; i++) out[i] = bin.getUint8(base + i);
  } else {
    return null;
  }
  return out;
}

/**
 * Zero-dependency GLB v2 binary parser that merges all triangle primitives,
 * converts glTF Y-up -> SUMO Z-up, and normalizes to exact front-bumper origin
 * (x centered at 0, y in [-targetLength, 0], z grounded at 0).
 */
export function parseGlbToMeshGeometry(
  buffer: ArrayBuffer,
  targetLength: number,
  targetWidth: number
): MeshGeometry | null {
  if (buffer.byteLength < 20) return null;
  const dv = new DataView(buffer);
  const magic = dv.getUint32(0, true);
  const version = dv.getUint32(4, true);
  if (magic !== 0x46546c67 || version !== 2) return null;

  let offset = 12;
  let json: GltfJson | null = null;
  let binView: DataView | null = null;

  while (offset + 8 <= buffer.byteLength) {
    const chunkLen = dv.getUint32(offset, true);
    const chunkType = dv.getUint32(offset + 4, true);
    const chunkStart = offset + 8;
    if (chunkStart + chunkLen > buffer.byteLength) break;
    if (chunkType === 0x4e4f534a) {
      const text = new TextDecoder('utf-8').decode(new Uint8Array(buffer, chunkStart, chunkLen));
      json = JSON.parse(text) as GltfJson;
    } else if (chunkType === 0x004e4942) {
      binView = new DataView(buffer, chunkStart, chunkLen);
    }
    offset = chunkStart + chunkLen;
  }

  if (!json || !binView || !json.meshes?.length) return null;

  const positions: number[] = [];
  const normals: number[] = [];
  const indices: number[] = [];
  let vertexOffset = 0;

  for (const mesh of json.meshes) {
    for (const prim of mesh.primitives ?? []) {
      if (prim.mode !== undefined && prim.mode !== 4) continue;
      if (prim.attributes?.POSITION === undefined) continue;
      const pos = readVec3Accessor(json, binView, prim.attributes.POSITION);
      if (!pos || pos.length === 0) continue;
      const vCount = pos.length / 3;
      if (vertexOffset + vCount > 65500) break;

      const norm =
        prim.attributes.NORMAL !== undefined
          ? readVec3Accessor(json, binView, prim.attributes.NORMAL)
          : null;

      // glTF is Y-up (X right, Y up, Z forward) -> deck.gl SimpleMeshLayer is Z-up (X right, Y forward, Z up)
      for (let i = 0; i < vCount; i++) {
        positions.push(pos[i * 3], pos[i * 3 + 2], pos[i * 3 + 1]);
        if (norm) {
          normals.push(norm[i * 3], norm[i * 3 + 2], norm[i * 3 + 1]);
        } else {
          normals.push(0, 0, 1);
        }
      }

      if (prim.indices !== undefined) {
        const idx = readIndexAccessor(json, binView, prim.indices);
        if (idx) {
          for (let i = 0; i < idx.length; i++) indices.push(vertexOffset + idx[i]);
        }
      } else {
        for (let i = 0; i < vCount; i++) indices.push(vertexOffset + i);
      }
      vertexOffset += vCount;
    }
  }

  if (positions.length < 9 || indices.length < 3) return null;

  let minX = Infinity, maxX = -Infinity;
  let minY = Infinity, maxY = -Infinity;
  let minZ = Infinity, maxZ = -Infinity;
  for (let i = 0; i < positions.length; i += 3) {
    const x = positions[i], y = positions[i + 1], z = positions[i + 2];
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
    if (z < minZ) minZ = z;
    if (z > maxZ) maxZ = z;
  }

  let spanX = maxX - minX;
  let spanY = maxY - minY;
  const spanZ = maxZ - minZ;
  if (spanX < 1e-5 || spanY < 1e-5 || spanZ < 1e-5) return null;

  // If the model's long axis is along X instead of Y (for elongated vehicles), rotate 90 deg around Z
  const rotate90 = targetLength > targetWidth * 1.2 && spanX > spanY * 1.15;
  if (rotate90) {
    for (let i = 0; i < positions.length; i += 3) {
      const x = positions[i], y = positions[i + 1];
      positions[i] = -y;
      positions[i + 1] = x;
      const nx = normals[i], ny = normals[i + 1];
      normals[i] = -ny;
      normals[i + 1] = nx;
    }
    minX = Infinity; maxX = -Infinity;
    minY = Infinity; maxY = -Infinity;
    for (let i = 0; i < positions.length; i += 3) {
      const x = positions[i], y = positions[i + 1];
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
    }
    spanX = maxX - minX;
    spanY = maxY - minY;
  }

  // Uniform scale anchored to targetLength, with exact front bumper at y = 0 and ground at z = 0
  const scale = targetLength / spanY;
  const cx = (minX + maxX) * 0.5;
  const outPos = new Float32Array(positions.length);
  for (let i = 0; i < positions.length; i += 3) {
    outPos[i] = (positions[i] - cx) * scale;
    outPos[i + 1] = (positions[i + 1] - maxY) * scale;
    outPos[i + 2] = (positions[i + 2] - minZ) * scale;
  }

  return {
    attributes: {
      POSITION: { value: outPos, size: 3 },
      NORMAL: { value: new Float32Array(normals), size: 3 },
    },
    indices: new Uint16Array(indices),
  };
}

export async function loadGlbMesh(
  url: string,
  targetLength: number,
  targetWidth: number
): Promise<MeshGeometry | null> {
  try {
    const res = await fetch(url);
    if (!res.ok) return null;
    const buf = await res.arrayBuffer();
    return parseGlbToMeshGeometry(buf, targetLength, targetWidth);
  } catch {
    return null;
  }
}

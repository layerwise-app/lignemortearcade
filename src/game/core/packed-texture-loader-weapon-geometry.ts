import { BufferAttribute, BufferGeometry, Group, Mesh, Texture } from 'three';
import { MeshoptDecoder } from 'meshoptimizer';
import { TEXTURE_PACK_INDEX } from './texture-pack-index';
import { t } from '../i18n';

interface TexturePackDownload {
  data: Promise<any>;
  used: Set<string>;
}

interface BitmapDecodeRequest {
  blob: Blob;
  options: ImageBitmapOptions;
  resolve: (bitmap: ImageBitmap | Promise<ImageBitmap>) => void;
}

export const texturePackEntries: Record<string, [string, number, number, number, number]> =
  typeof TEXTURE_PACK_INDEX > 'u' ? {} : TEXTURE_PACK_INDEX;
export const texturePackDownloads = new Map<string, TexturePackDownload>();
export const ASSET_BASE_URL = './';

/** Downloads a file as a blob, trying three times before giving up. */
export async function fetchBlobWithRetry(url: string, expectedSize?: number): Promise<Blob | undefined> {
  for (let attempt = 0; attempt < 3; attempt++)
    try {
      const response = await fetch(url, { cache: attempt ? 'reload' : 'default' });
      if (!response.ok) throw Error('Asset unavailable');
      const blob = await response.blob();
      if (expectedSize && expectedSize !== blob.size) throw Error('Incomplete file');
      return blob;
    } catch {
      if (attempt === 2) throw Error(t('Could not load station textures. Check your connection and reload.'));
      await new Promise((resolve) => setTimeout(resolve, (attempt + 1) * 580 + Math.random() * 180));
    }
}

/**
 * Returns the blob of one texture. Textures listed in the pack index are cut
 * out of their pack file, which is downloaded once and dropped as soon as all
 * of its textures have been handed out.
 */
export async function loadTextureBlob(url: string): Promise<Blob | undefined> {
  const key = url.startsWith(ASSET_BASE_URL) ? url.slice(ASSET_BASE_URL.length) : url;
  const entry = texturePackEntries[key];
  if (!entry) return fetchBlobWithRetry(url);
  const [packFile, byteOffset, byteLength, packSize, textureCount] = entry;
  let download = texturePackDownloads.get(packFile);
  if (!download) {
    download = { data: fetchBlobWithRetry(ASSET_BASE_URL + packFile, packSize), used: new Set() };
    texturePackDownloads.set(packFile, download);
  }
  const pack = await download.data;
  download.used.add(key);
  if (download.used.size === textureCount) texturePackDownloads.delete(packFile);
  return pack.slice(byteOffset, byteOffset + byteLength, 'image/webp');
}

export function clearTexturePackDownloads(): void {
  texturePackDownloads.clear();
}

export let bitmapPremultiplyMode: PremultiplyAlpha = 'none';
export let decodeBitmapInWorkerPool: ((blob: Blob, options: ImageBitmapOptions) => Promise<ImageBitmap>) | null = null;

export function decodeTextureBitmap(blob: Blob): Promise<ImageBitmap> {
  const options: ImageBitmapOptions = { premultiplyAlpha: bitmapPremultiplyMode, colorSpaceConversion: 'none' };
  return decodeBitmapInWorkerPool ? decodeBitmapInWorkerPool(blob, options) : createImageBitmap(blob, options);
}

/**
 * Starts a pool of workers that decode images off the main thread, and
 * returns the function that shuts the pool down. Any worker failure shuts the
 * pool down and decoding falls back to the main thread.
 */
export function startBitmapWorkerPool(force: boolean = false): () => void {
  if ((!force && bitmapPremultiplyMode !== 'premultiply') || typeof Worker > 'u') return () => {};
  const queue: BitmapDecodeRequest[] = [];
  const idleWorkers: Worker[] = [];
  let stopped = false;
  function runNext(worker: Worker): void {
    const request = queue.shift();
    if (!request) {
      if (stopped) {
        worker.terminate();
      } else {
        worker.onerror = (event) => {
          event.preventDefault();
          stop();
        };
        idleWorkers.push(worker);
      }
      return;
    }
    const { resolve, blob, options } = request;
    function decodeOnMainThread(): void {
      worker.terminate();
      resolve(createImageBitmap(blob, options));
      stop();
    }
    worker.onmessage = ({ data: bitmap }) => {
      if (!bitmap) {
        decodeOnMainThread();
        return;
      }
      worker.onmessage = worker.onerror = worker.onmessageerror = null;
      resolve(bitmap);
      runNext(worker);
    };
    worker.onerror = worker.onmessageerror = (event: Event) => {
      event.preventDefault();
      decodeOnMainThread();
    };
    try {
      worker.postMessage({ blob: blob, options: options });
    } catch {
      decodeOnMainThread();
    }
  }
  function stop(): void {
    if (!stopped) {
      stopped = true;
      decodeBitmapInWorkerPool = null;
      for (const worker of idleWorkers) worker.terminate();
      for (const request of queue) request.resolve(createImageBitmap(request.blob, request.options));
      queue.length = idleWorkers.length = 0;
    }
  }
  try {
    const workerCount = Math.min(force ? 2 : 6, navigator.hardwareConcurrency || 4);
    for (let index = 0; index < workerCount; index++)
      runNext(new Worker(new URL('../workers/bitmap.worker.ts', import.meta.url), { type: 'module' }));
    decodeBitmapInWorkerPool = (blob, options) =>
      new Promise((resolve) => {
        queue.push({ blob: blob, options: options, resolve: resolve });
        if (idleWorkers.length) runNext(idleWorkers.pop()!);
      });
  } catch {
    stop();
  }
  return stop;
}

/**
 * Uploads a tiny translucent WebP to the GPU and reads it back to find out
 * whether this browser premultiplies alpha even when asked not to.
 */
export async function detectWebpAlphaMode(device: GPUDevice): Promise<PremultiplyAlpha> {
  const webpBytes = Uint8Array.from(atob('UklGRh4AAABXRUJQVlA4TBEAAAAvAUAAEAdQsiKXp2aBiOh/AAA='), (character) =>
    character.charCodeAt(0),
  );
  const bitmap = await createImageBitmap(new Blob([webpBytes], { type: 'image/webp' }), {
    premultiplyAlpha: 'none',
    colorSpaceConversion: 'none',
  });
  const texture = device.createTexture({
    label: 'WebP straight alpha',
    size: [2, 2],
    format: 'rgba8unorm',
    usage: GPUTextureUsage.COPY_DST | GPUTextureUsage.COPY_SRC | GPUTextureUsage.RENDER_ATTACHMENT,
  });
  const readback = device.createBuffer({ size: 256, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST });
  try {
    device.queue.copyExternalImageToTexture({ source: bitmap }, { texture: texture }, [2, 2]);
    const encoder = device.createCommandEncoder();
    encoder.copyTextureToBuffer({ texture: texture }, { buffer: readback, bytesPerRow: 256 }, [1, 1]);
    device.queue.submit([encoder.finish()]);
    await readback.mapAsync(GPUMapMode.READ);
    bitmapPremultiplyMode = new Uint8Array(readback.getMappedRange())[0] < 140 ? 'premultiply' : 'none';
    return bitmapPremultiplyMode;
  } finally {
    bitmap.close();
    readback.destroy();
    texture.destroy();
  }
}

export async function loadPackedTexture(url: string): Promise<Texture> {
  const bitmap = await decodeTextureBitmap((await loadTextureBlob(url)) as Blob);
  const texture = new Texture(bitmap);
  texture.flipY = false;
  texture.needsUpdate = true;
  return texture;
}

export const WEAPON_ASSET_URL = './weapon/';

/** Reads the JSON header at the start of a weapon geometry file. */
export function parseWeaponGeometryHeader(buffer: ArrayBuffer): any {
  const headerLength = new DataView(buffer).getUint32(0, true);
  const header = JSON.parse(new TextDecoder().decode(new Uint8Array(buffer, 4, headerLength)));
  if (header.version !== 1 && header.version !== 2) throw Error(t('Unsupported weapon geometry version'));
  return { ...header, offset: 4 + ((headerLength + 3) & -4) };
}

/** Builds one group per weapon part, with one mesh per material zone. */
export function buildWeaponPartGroups(buffer: ArrayBuffer, materials: any): Record<string, Group> {
  const { draws, offset } = parseWeaponGeometryHeader(buffer);
  let cursor = offset;
  const parts: Record<string, Group> = {};
  for (const { part, zone, vertices: vertexCount, indices: indexCount, target } of draws) {
    const stride = target ? 6 : 8;
    const packed = new Int16Array(buffer, cursor, vertexCount * stride);
    cursor += packed.byteLength;
    const indexData =
      vertexCount > 65535 ? new Uint32Array(buffer, cursor, indexCount) : new Uint16Array(buffer, cursor, indexCount);
    cursor += (indexData.byteLength + 3) & -4;
    const positions = new Float32Array(vertexCount * 3);
    const normals = new Float32Array(vertexCount * 3);
    const uvs = target ? null : new Float32Array(vertexCount * 2);
    for (let vertex = 0, source = 0; vertex < vertexCount; vertex++, source += stride) {
      for (let axis = 0; axis < 3; axis++) {
        positions[3 * vertex + axis] = packed[source + axis] / 4e4;
        normals[3 * vertex + axis] = packed[source + 3 + axis] / 32767;
      }
      if (uvs) {
        uvs[2 * vertex] = (packed[source + 6] & 65535) / 65535;
        uvs[2 * vertex + 1] = (packed[source + 7] & 65535) / 65535;
      }
    }
    const geometry = new BufferGeometry();
    geometry.setAttribute('position', new BufferAttribute(positions, 3));
    geometry.setAttribute('normal', new BufferAttribute(normals, 3));
    if (!target) {
      geometry.setAttribute('uv', new BufferAttribute(uvs as Float32Array, 2));
      geometry.setIndex(new BufferAttribute(indexData.slice(), 1));
      geometry.computeBoundingSphere();
    }
    const mesh = new Mesh(geometry, materials[zone]);
    mesh.name = part + '/' + zone;
    mesh.castShadow = mesh.receiveShadow = true;
    const group = (parts[part] ??= new Group());
    group.name = part;
    group.add(mesh);
  }
  if (cursor !== buffer.byteLength) throw Error(t('Incomplete weapon asset'));
  return parts;
}

/**
 * Copy of a weapon geometry whose positions and normals can be rewritten
 * every frame; index and uv are shared with the original.
 */
export function cloneDynamicWeaponGeometry(source: BufferGeometry, radiusMargin: number): BufferGeometry {
  const geometry = new BufferGeometry();
  geometry.setIndex(source.index);
  geometry.setAttribute('uv', source.attributes.uv);
  geometry.setAttribute('position', source.attributes.position.clone());
  geometry.setAttribute('normal', source.attributes.normal.clone());
  geometry.boundingSphere = source.boundingSphere!.clone();
  geometry.boundingSphere.radius += radiusMargin;
  geometry.userData.dynamic = true;
  if (source.userData.shadowIndex) geometry.userData.shadowIndex = source.userData.shadowIndex;
  return geometry;
}

/**
 * Decodes the optional file of simplified shadow index buffers and attaches
 * them to the weapon meshes. Returns false, changing nothing, when the file
 * does not match the geometry file.
 */
export async function attachWeaponShadowIndices(
  parts: Record<string, Group>,
  geometryBuffer: ArrayBuffer,
  shadowBuffer?: ArrayBuffer,
): Promise<boolean> {
  if (!shadowBuffer || shadowBuffer.byteLength <= 12) return false;
  const view = new DataView(shadowBuffer);
  if (
    view.getUint32(0) !== 1465076017 ||
    view.getUint32(4, true) !== geometryBuffer.byteLength ||
    view.getUint32(8, true) !== shadowBuffer.byteLength
  )
    return false;
  await MeshoptDecoder.ready;
  const { draws } = parseWeaponGeometryHeader(geometryBuffer);
  const decoded: [BufferGeometry, Uint16Array][] = [];
  let cursor = 12;
  let lastDrawIndex = -1;
  for (; cursor < shadowBuffer.byteLength;) {
    if (cursor + 16 > shadowBuffer.byteLength) return false;
    const drawIndex = view.getUint16(cursor, true);
    const draw = draws[drawIndex];
    const indexCount = view.getUint32(cursor + 8, true);
    const encodedLength = view.getUint32(cursor + 12, true);
    if (
      !draw ||
      drawIndex <= lastDrawIndex ||
      draw.vertices !== view.getUint16(cursor + 2, true) ||
      draw.indices !== view.getUint32(cursor + 4, true) ||
      !indexCount ||
      indexCount % 3 ||
      indexCount >= draw.indices
    )
      return false;
    lastDrawIndex = drawIndex;
    cursor += 16;
    if (!encodedLength || cursor + encodedLength > shadowBuffer.byteLength) return false;
    const shadowIndices = new Uint16Array(indexCount);
    try {
      MeshoptDecoder.decodeIndexBuffer(
        new Uint8Array(shadowIndices.buffer),
        indexCount,
        2,
        new Uint8Array(shadowBuffer, cursor, encodedLength),
      );
    } catch {
      return false;
    }
    for (let index = 0; index < indexCount; index++) if (shadowIndices[index] >= draw.vertices) return false;
    const mesh: any = parts[draw.part].getObjectByName(draw.part + '/' + draw.zone);
    decoded.push([mesh.geometry, shadowIndices]);
    cursor += encodedLength;
  }
  for (const [geometry, shadowIndices] of decoded) geometry.userData.shadowIndex = shadowIndices;
  return true;
}

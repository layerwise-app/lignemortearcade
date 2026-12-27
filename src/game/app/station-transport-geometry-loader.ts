import { createStationRayCaster, decodeStationGeometry } from './station-ray-geometry';
import { locale, t } from '../i18n';

export const ASSET_BASE_PATH = './';

export async function fetchGameAsset(path: string): Promise<Response> {
  const response = await fetch(ASSET_BASE_PATH + path);
  if (!response.ok) throw Error(t('Unable to load {path}. Check your connection and reload.', { path }));
  return response;
}

/** Fetches a transport binary, inflating it here when the server did not already do so. */
export async function fetchTransportBinary(name: string): Promise<ArrayBuffer> {
  const bytes = await (await fetchGameAsset('transport/' + name + '.bin.gz')).arrayBuffer();
  return new Uint8Array(bytes)[0] !== 31
    ? bytes
    : new Response(new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer();
}

/**
 * Downloads the packed station meshes and decodes them in the geometry worker,
 * falling back to decoding on the main thread when no worker can be used.
 */
export async function loadStationMeshBuffers(meta: any, withSurfaces?: boolean): Promise<any> {
  const fetchBytes = async (file: string) =>
    new Uint8Array(await (await fetchGameAsset('transport/' + file)).arrayBuffer());
  const downloads: Promise<Uint8Array>[] = [fetchBytes('vertices.mesh'), fetchBytes('indices.mesh')];
  if (withSurfaces) {
    downloads.push(
      Promise.all([fetchBytes('surfaces-0.mesh'), fetchBytes('surfaces-1.mesh')]).then(
        ([firstHalf, secondHalf]) => {
          const joined = new Uint8Array(firstHalf.length + secondHalf.length);
          joined.set(firstHalf);
          joined.set(secondHalf, firstHalf.length);
          return joined;
        },
      ),
    );
    downloads.push(fetchTransportBinary('ray-index').then((buffer) => new Uint8Array(buffer)));
  }
  const [vertexBytes, indexBytes, surfaceBytes, rayBytes] = await Promise.all(downloads);
  const decodeOnMainThread = () => decodeStationGeometry(meta, vertexBytes, indexBytes, surfaceBytes, rayBytes);
  if (typeof Worker > 'u') return decodeOnMainThread();
  let worker: Worker;
  try {
    worker = new Worker(new URL('../workers/geometry.worker.ts', import.meta.url), { type: 'module', name: locale });
  } catch {
    return decodeOnMainThread();
  }
  try {
    return await new Promise((resolve, reject) => {
      worker.onerror = (event) => {
        event.preventDefault();
        // The inputs are still usable here unless they were already transferred.
        if (vertexBytes.byteLength) resolve(decodeOnMainThread());
        else reject(Error(event.message || t('Unable to decode station')));
      };
      worker.onmessage = ({ data: message }) => {
        if (!message.ready) return message.error ? reject(Error(message.error)) : resolve(message);
        const { vertices, stride, surfaceStride, triangles, coordinates } = meta;
        const transfer = [vertexBytes.buffer, indexBytes.buffer];
        if (surfaceBytes) transfer.push(surfaceBytes.buffer, rayBytes.buffer);
        try {
          worker.postMessage(
            {
              meta: { vertices, stride, surfaceStride, triangles, coordinates },
              v: vertexBytes,
              i: indexBytes,
              s: surfaceBytes,
              rays: rayBytes,
            },
            transfer as Transferable[],
          );
        } catch (error) {
          if (vertexBytes.byteLength) resolve(decodeOnMainThread());
          else reject(error);
        }
      };
    });
  } finally {
    worker.terminate();
  }
}

/** Loads the decoded station geometry together with its ray-tracing tree. */
export async function loadStationGeometryWithTrace(meta: any, withSurfaces: boolean = true): Promise<any> {
  const [geometry, treeBuffer] = await Promise.all([loadStationMeshBuffers(meta, withSurfaces), fetchTransportBinary('tree')]);
  const tree = new Float32Array(treeBuffer);
  return { ...geometry, tree, trace: createStationRayCaster(meta, geometry.bytes, geometry.indices, tree) };
}

/**
 * Builds the 24 x 56 grid of light lists: each cell holds a count followed by
 * up to 23 indices of the lights whose radius reaches it.
 */
export function buildStationLightGrid(lights: any[]): Uint32Array {
  const cells: number[] = [];
  for (let row = 0; row < 56; row++)
    for (let column = 0; column < 24; column++) {
      const cellX = 2 * column - 23;
      const cellZ = 2 * row - 55;
      const reaching: number[] = [];
      for (const [lightIndex, light] of lights.entries()) {
        const distanceX = Math.max(0, Math.abs(cellX - light.p[0]) - 1);
        const distanceZ = Math.max(0, Math.abs(cellZ - light.p[2]) - 1);
        if (distanceX * distanceX + distanceZ * distanceZ < light.radius * light.radius)
          reaching.push(lightIndex);
      }
      if (reaching.length > 23) throw Error(t('Light grid overflow'));
      cells.push(reaching.length, ...reaching, ...Array(23 - reaching.length).fill(0));
    }
  return new Uint32Array(cells);
}

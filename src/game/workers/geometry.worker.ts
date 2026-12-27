/// <reference lib="webworker" />
// Decodes the packed station meshes (meshopt streams, fixed-point vertices and
// the ray tree) off the main thread.
import { decodeStationGeometry } from '../app/station-geometry-decode';

const scope = self as unknown as DedicatedWorkerGlobalScope;

scope.onmessage = async ({ data: { meta, v, i, s, rays } }: MessageEvent<any>) => {
  try {
    const decoded = await decodeStationGeometry(meta, v, i, s, rays);
    const { bytes, indices, surface, secondary } = decoded as any;
    const transfer: Transferable[] = [bytes.buffer, indices.buffer];
    if (surface) transfer.push(surface.buffer);
    if (secondary) transfer.push(secondary.buffer);
    scope.postMessage(decoded, transfer);
  } catch (error) {
    scope.postMessage({ error: String(error) });
  }
};
scope.postMessage({ ready: true });

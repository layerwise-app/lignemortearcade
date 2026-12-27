import { MeshoptDecoder } from 'meshoptimizer';
import { t } from '../i18n';

/** High bit of a ray-tree node's fourth word: the node is a leaf. */
export const RAY_TREE_LEAF_FLAG = 2147483648;

/**
 * Expands the packed ray geometry of the station into the tree the GPU
 * traverses: 4 words per node (quantised x, y, z bounds as min | max << 16,
 * then a skip link or a leaf record), followed by one 4-word record of
 * triangle references per leaf.
 */
export function expandStationRayTree(packed: Uint8Array, vertexBytes: Uint8Array, indices: Uint32Array): Uint32Array {
  if (packed.length < 15) throw Error(t('Missing ray geometry'));
  const header = new Uint32Array(packed.buffer, packed.byteOffset, 3);
  const nodeCount = header[1];
  const triangleCount = header[2];
  if (
    header[0] !== 826431059 ||
    nodeCount < 3 ||
    !(nodeCount & 1) ||
    triangleCount * 3 > indices.length ||
    nodeCount > 2 * triangleCount ||
    packed.length < nodeCount + 12 + triangleCount
  )
    throw Error(t('Invalid ray geometry'));
  const recordCount = nodeCount + ((nodeCount + 1) >> 1);
  const tree = new Uint32Array(recordCount * 4);
  const positions = new Float32Array(vertexBytes.buffer, vertexBytes.byteOffset, vertexBytes.byteLength / 4);
  let cursor = nodeCount + 12;
  let triangle = 0;
  let trianglesSeen = 0;
  let nextLeafRecord = nodeCount;
  for (let node = nodeCount - 1; node >= 0; --node) {
    const offset = node * 4;
    const leafSize = packed[12 + node];
    if (!leafSize) {
      const leftOffset = offset + 4;
      const leftLink = tree[offset + 7];
      const rightChild = leftLink >= RAY_TREE_LEAF_FLAG ? node + 2 : leftLink;
      const rightOffset = rightChild * 4;
      const rightLink = tree[rightOffset + 3];
      if (rightChild <= node + 1 || rightChild >= nodeCount) throw Error(t('Invalid ray branch'));
      for (let axis = 0; axis < 3; axis++) {
        const leftBounds = tree[leftOffset + axis];
        const rightBounds = tree[rightOffset + axis];
        tree[offset + axis] =
          Math.min(leftBounds & 65535, rightBounds & 65535) | (Math.max(leftBounds >>> 16, rightBounds >>> 16) << 16);
      }
      tree[offset + 3] = rightLink >= RAY_TREE_LEAF_FLAG ? rightChild + 1 : rightLink;
      continue;
    }
    if (leafSize > 4) throw Error(t('Invalid ray leaf'));
    let minX = Infinity;
    let minY = Infinity;
    let minZ = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    let maxZ = -Infinity;
    const leafOffset = nextLeafRecord * 4;
    tree[offset + 3] = RAY_TREE_LEAF_FLAG | nextLeafRecord++;
    trianglesSeen += leafSize;
    for (let slot = 0; slot < leafSize; slot++) {
      let delta = packed[cursor++];
      if (delta >= 128) {
        delta = (delta & 127) | (packed[cursor++] << 7);
        if (delta >= 16384) {
          delta = (delta & 16383) | (packed[cursor++] << 14);
          if (delta >= 2097152) delta = (delta & 2097151) | (packed[cursor++] << 21);
        }
      }
      triangle += (delta >>> 1) ^ -(delta & 1);
      if (triangle < 0 || triangle >= triangleCount) throw Error(t('Triangle out of range'));
      const firstIndex = triangle * 3;
      tree[leafOffset + slot] = firstIndex + 1;
      for (let corner = firstIndex; corner < firstIndex + 3; corner++) {
        const vertex = indices[corner] * 4;
        const x = positions[vertex];
        const y = positions[vertex + 1];
        const z = positions[vertex + 2];
        minX = Math.min(minX, x);
        minY = Math.min(minY, y);
        minZ = Math.min(minZ, z);
        maxX = Math.max(maxX, x);
        maxY = Math.max(maxY, y);
        maxZ = Math.max(maxZ, z);
      }
    }
    tree[offset] = (Math.floor(minX * 1024 + 32768) - 1) | ((Math.ceil(maxX * 1024 + 32768) + 1) << 16);
    tree[offset + 1] = (Math.floor(minY * 1024 + 32768) - 1) | ((Math.ceil(maxY * 1024 + 32768) + 1) << 16);
    tree[offset + 2] = (Math.floor(minZ * 256 + 32768) - 1) | ((Math.ceil(maxZ * 256 + 32768) + 1) << 16);
  }
  if (cursor !== packed.length || nextLeafRecord !== recordCount || trianglesSeen !== triangleCount || tree[3] !== nodeCount)
    throw Error(t('Incomplete ray geometry'));
  return tree;
}

/** Signed 18.14 fixed point to float. */
export const fixed14ToFloat = (fixed: number): number => (fixed === -2147483648 ? -0 : fixed / 16384);

/** Converts the fixed-point fields of a decoded station vertex buffer to floats, in place. */
export function convertFixed14StationVertices(bytes: Uint8Array, layout: any, surface: boolean = false): void {
  if (layout.coordinates !== 'fixed14') return;
  const stride = surface ? layout.surfaceStride : layout.stride;
  if (bytes.byteLength !== layout.vertices * stride) throw Error(t('Station vertex layout mismatch'));
  const fixedWords = new Int32Array(bytes.buffer, bytes.byteOffset, bytes.byteLength / 4);
  const floatWords = new Float32Array(bytes.buffer, bytes.byteOffset, fixedWords.length);
  if (surface && stride === 20)
    for (let word = 0; word < fixedWords.length; word += 5) {
      floatWords[word + 1] = fixed14ToFloat(fixedWords[word + 1]);
      floatWords[word + 2] = fixed14ToFloat(fixedWords[word + 2]);
    }
  else if (!surface && (stride === 16 || stride === 36)) {
    const wordsPerVertex = stride / 4;
    for (let word = 0; word < fixedWords.length; word += wordsPerVertex) {
      floatWords[word] = fixed14ToFloat(fixedWords[word]);
      floatWords[word + 1] = fixed14ToFloat(fixedWords[word + 1]);
      floatWords[word + 2] = fixed14ToFloat(fixedWords[word + 2]);
      if (wordsPerVertex === 9) {
        floatWords[word + 4] = fixed14ToFloat(fixedWords[word + 4]);
        floatWords[word + 5] = fixed14ToFloat(fixedWords[word + 5]);
      }
    }
  } else throw Error(t('Station vertex layout mismatch'));
}

/** Decodes the meshopt-compressed station mesh, and its surface stream and ray tree when given. */
export async function decodeStationGeometry(
  layout: any,
  vertexData: Uint8Array,
  indexData: Uint8Array,
  surfaceData?: Uint8Array,
  rayData?: Uint8Array,
): Promise<any> {
  await MeshoptDecoder.ready;
  const bytes = new Uint8Array(layout.vertices * layout.stride);
  const indices = new Uint32Array(layout.triangles * 3);
  MeshoptDecoder.decodeVertexBuffer(bytes, layout.vertices, layout.stride, vertexData);
  convertFixed14StationVertices(bytes, layout);
  MeshoptDecoder.decodeIndexBuffer(new Uint8Array(indices.buffer), indices.length, 4, indexData);
  if (!surfaceData) return { bytes: bytes, indices: indices };
  const surface = new Uint8Array(layout.vertices * layout.surfaceStride);
  MeshoptDecoder.decodeVertexBuffer(surface, layout.vertices, layout.surfaceStride, surfaceData);
  convertFixed14StationVertices(surface, layout, true);
  return rayData
    ? { bytes: bytes, indices: indices, surface: surface, secondary: expandStationRayTree(rayData, bytes, indices) }
    : { bytes: bytes, indices: indices, surface: surface };
}

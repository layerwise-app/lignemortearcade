/// <reference lib="webworker" />
// Decodes image blobs off the main thread and hands the bitmap back.
const scope = self as unknown as DedicatedWorkerGlobalScope;

scope.onmessage = async ({ data: { blob, options } }: MessageEvent<{ blob: Blob; options?: ImageBitmapOptions }>) => {
  try {
    const bitmap = await createImageBitmap(blob, options);
    try {
      scope.postMessage(bitmap, [bitmap]);
    } catch {
      bitmap.close();
      scope.postMessage(null);
    }
  } catch {
    scope.postMessage(null);
  }
};

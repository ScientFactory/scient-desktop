// SCIENT-FORK:START — decode through an <img> with the response's type so Chromium bounds the
// intrinsic dimensions before rasterizing, including formats the header parser does not recognize.
(async (base64, maxBytes, mimeType) => {
  const source = Uint8Array.fromBase64(base64);
  const sourceUrl = URL.createObjectURL(new Blob([source], { type: mimeType }));
  let timer;
  try {
    const image = new Image();
    // Bound Chromium's intrinsic dimensions before creating the raster
    // surface, including formats the header parser does not recognize.
    const { promise, resolve, reject } = Promise.withResolvers();
    image.onload = () => resolve();
    image.onerror = () => reject(new Error("Image could not be decoded"));
    timer = setTimeout(() => reject(new Error("Image decoding timed out")), 10_000);
    image.src = sourceUrl;
    await promise;
    clearTimeout(timer);
    const width = image.naturalWidth;
    const height = image.naturalHeight;
    if (width <= 0 || height <= 0 || width * height > maxBytes / 4) {
      throw new Error("Image dimensions exceed the size limit");
    }
    const canvas = new OffscreenCanvas(width, height);
    const context = canvas.getContext("2d");
    if (!context) throw new Error("Image could not be decoded");
    context.drawImage(image, 0, 0);
    const output = await canvas.convertToBlob({ type: "image/png" });
    if (output.size > maxBytes) throw new Error("PNG exceeded the size limit");
    return await output.arrayBuffer();
  } finally {
    clearTimeout(timer);
    URL.revokeObjectURL(sourceUrl);
  }
})("__base64__", __maxBytes__, __mimeType__);
// SCIENT-FORK:END

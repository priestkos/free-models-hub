const MAX_BYTES = 16 * 1024 * 1024;

export async function readCatalog(response) {
  // Fetch yields decompressed bytes; Content-Length may describe compressed data.
  // Throwing out of the async iterator cancels the unfinished response stream.
  const bytes = new Uint8Array(MAX_BYTES);
  let size = 0;
  if (response.body) {
    for await (const chunk of response.body) {
      if (size + chunk.byteLength > MAX_BYTES) {
        throw new Error(`Catalog response exceeds ${MAX_BYTES} bytes`);
      }
      bytes.set(chunk, size);
      size += chunk.byteLength;
    }
  }
  return JSON.parse(new TextDecoder().decode(bytes.subarray(0, size)));
}

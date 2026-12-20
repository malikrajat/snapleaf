/** Decodes a base64 image data URL. Main-process only, because it returns a Node Buffer. */

/** Largest accepted image payload (decoded). Keeps a compromised renderer bounded. */
export const MAX_IMAGE_BYTES = 64 * 1024 * 1024;

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

export function parseDataUrl(dataUrl: string): { mime: string; buffer: Buffer } {
  if (typeof dataUrl !== 'string' || dataUrl.length === 0 || dataUrl.length > 100 * 1024 * 1024) {
    throw new Error('Unsupported image payload');
  }
  const match = /^data:(image\/(?:png|jpeg));base64,([A-Za-z0-9+/]+={0,2})$/i.exec(dataUrl);
  if (!match) throw new Error('Unsupported image payload');
  if (match[2].length % 4 === 1) throw new Error('Unsupported image payload');
  const buffer = Buffer.from(match[2], 'base64');
  if (buffer.byteLength === 0 || buffer.byteLength > MAX_IMAGE_BYTES) {
    throw new Error('Image payload is too large');
  }
  const mime = match[1].toLowerCase();
  if (mime === 'image/png') {
    if (buffer.byteLength < PNG_SIGNATURE.length || !buffer.subarray(0, PNG_SIGNATURE.length).equals(PNG_SIGNATURE)) {
      throw new Error('Image payload is not a valid PNG');
    }
  } else if (
    buffer.byteLength < 3 ||
    buffer[0] !== 0xff ||
    buffer[1] !== 0xd8 ||
    buffer[2] !== 0xff
  ) {
    throw new Error('Image payload is not a valid JPEG');
  }
  return { mime, buffer };
}

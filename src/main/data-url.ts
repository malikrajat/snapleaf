/** Decodes a base64 data URL. Main-process only, because it returns a Node Buffer. */
export function parseDataUrl(dataUrl: string): { mime: string; buffer: Buffer } {
  const match = /^data:([^;,]+);base64,(.+)$/s.exec(dataUrl);
  if (!match) throw new Error('Unsupported image payload');
  return { mime: match[1], buffer: Buffer.from(match[2], 'base64') };
}

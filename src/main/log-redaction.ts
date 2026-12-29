/**
 * Metadata-only summaries for failed IPC calls. Never include user strings,
 * OCR text, settings objects, image data, URLs or arbitrary payload contents in
 * logs; only bounded identifiers/types/byte counts are safe to record.
 */
const SAFE_FIELDS = [
  'id',
  'captureId',
  'recordingId',
  'sessionId',
  'displayId',
  'kind',
  'action',
  'level',
  'format',
  'language',
  'platform'
] as const;

function summarizeSafeField(value: unknown): string | number | boolean | null {
  if (typeof value === 'string' && value.length <= 120) return value;
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'boolean') return value;
  return null;
}

export function summarizeIpcArg(arg: unknown): unknown {
  if (arg === null || arg === undefined) return arg;
  if (typeof arg === 'boolean') return arg;
  if (typeof arg === 'number') return Number.isFinite(arg) ? arg : '[non-finite number]';
  if (typeof arg === 'string') return `[string ${arg.length} chars]`;
  if (typeof arg === 'bigint') return `[bigint ${arg.toString().length} digits]`;
  if (typeof arg === 'function') return '[function]';
  if (typeof arg === 'symbol') return '[symbol]';
  if (arg instanceof ArrayBuffer) return `[ArrayBuffer ${arg.byteLength} bytes]`;
  if (ArrayBuffer.isView(arg)) {
    return `[${arg.constructor.name} ${arg.byteLength} bytes]`;
  }
  if (Array.isArray(arg)) return `[array ${arg.length}]`;
  if (typeof arg === 'object') {
    const record = arg as Record<string, unknown>;
    const summary: Record<string, unknown> = {
      fields: Object.keys(record).slice(0, 12).map((key) => key.slice(0, 64))
    };
    for (const key of SAFE_FIELDS) {
      if (!(key in record)) continue;
      const value = summarizeSafeField(record[key]);
      if (value !== null) summary[key] = value;
    }
    return summary;
  }
  return `[${typeof arg}]`;
}

export function summarizeIpcArgs(args: readonly unknown[]): unknown[] {
  return args.map((arg) => summarizeIpcArg(arg));
}

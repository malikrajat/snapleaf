import { describe, expect, it } from 'vitest';
import { summarizeIpcArg, summarizeIpcArgs } from './log-redaction';

describe('IPC log redaction', () => {
  it('does not leak short strings or arbitrary object payloads', () => {
    const secretText = 'Confidential OCR text';
    const summary = summarizeIpcArgs([
      secretText,
      { text: secretText, dataUrl: 'data:image/png;base64,AAAA', suggestedName: 'my secret.txt' },
      ['a', 'b'],
      new Uint8Array(128)
    ]);
    const serialized = JSON.stringify(summary);
    expect(serialized).not.toContain(secretText);
    expect(serialized).not.toContain('data:image');
    expect(serialized).not.toContain('my secret');
    expect(summary[0]).toBe(`[string ${secretText.length} chars]`);
    expect(summary[1]).toMatchObject({ fields: ['text', 'dataUrl', 'suggestedName'] });
    expect(summary[2]).toBe('[array 2]');
    expect(summary[3]).toBe('[Uint8Array 128 bytes]');
  });

  it('keeps only allowlisted bounded metadata fields', () => {
    expect(
      summarizeIpcArg({
        id: 'cap_abc123',
        displayId: 1234567890,
        language: 'en',
        maliciousId: 'x'.repeat(200),
        action: 'save'
      })
    ).toEqual({
      fields: ['id', 'displayId', 'language', 'maliciousId', 'action'],
      id: 'cap_abc123',
      displayId: 1234567890,
      language: 'en',
      action: 'save'
    });
  });

  it('summarizes array buffers and primitive values safely', () => {
    expect(summarizeIpcArg(new ArrayBuffer(64))).toBe('[ArrayBuffer 64 bytes]');
    expect(summarizeIpcArg(Number.NaN)).toBe('[non-finite number]');
    expect(summarizeIpcArg(true)).toBe(true);
    expect(summarizeIpcArg(null)).toBeNull();
  });
});

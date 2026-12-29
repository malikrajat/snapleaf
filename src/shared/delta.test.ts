import { describe, expect, it } from 'vitest';
import { applyBlockDelta, createBlockDelta } from './delta';

describe('block delta updates', () => {
  it('round-trips an identical file with no literal payload', () => {
    const oldData = new Uint8Array(64 * 1024 * 3).map((_, index) => index % 251);
    const delta = createBlockDelta(oldData, oldData);
    expect(delta.length).toBeLessThan(64);
    expect(Array.from(applyBlockDelta(oldData, delta))).toEqual(Array.from(oldData));
  });

  it('reconstructs a changed file with mixed copy and literal blocks', () => {
    const block = (seed: number) =>
      new Uint8Array(64 * 1024).map((_, index) => (index + seed) % 256);
    const first = block(1);
    const second = block(2);
    const third = block(3);
    const oldData = new Uint8Array([...first, ...second]);
    const newData = new Uint8Array([...first, ...third, ...second]);
    const delta = createBlockDelta(oldData, newData);
    expect(delta.length).toBeLessThan(newData.length);
    expect(Array.from(applyBlockDelta(oldData, delta))).toEqual(Array.from(newData));
  });

  it('rejects corrupt patches', () => {
    const oldData = new Uint8Array(1024);
    const delta = createBlockDelta(oldData, oldData.slice(0, 512));
    expect(() => applyBlockDelta(oldData, new Uint8Array([1, 2, 3]))).toThrow(/delta/i);
    const bad = delta.slice();
    bad[4] = 9;
    expect(() => applyBlockDelta(oldData, bad)).toThrow(/opcode/i);
  });

  it('rejects patches whose output exceeds the requested ceiling', () => {
    const oldData = new Uint8Array(64 * 1024 * 4).map((_, index) => index % 251);
    const delta = createBlockDelta(oldData, oldData);
    expect(() => applyBlockDelta(oldData, delta, { maxOutputBytes: 64 * 1024 })).toThrow(
      /allowed size/i
    );
    expect(applyBlockDelta(oldData, delta, { maxOutputBytes: oldData.length })).toHaveLength(
      oldData.length
    );
    expect(() => applyBlockDelta(oldData, delta, { maxOutputBytes: -1 })).toThrow(/limit/i);
  });
});

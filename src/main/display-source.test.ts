import { describe, expect, it } from 'vitest';
import { pickDisplaySourceIndex } from './display-source';

const source = (displayId: string, name: string, width: number, height: number) => ({
  displayId,
  name,
  width,
  height
});

describe('display source matching', () => {
  it('prefers an exact display id match', () => {
    const sources = [
      source('10', 'Screen 1', 1920, 1080),
      source('20', 'Screen 2', 1920, 1080)
    ];
    expect(pickDisplaySourceIndex(sources, { id: 20, label: 'Screen 2', width: 1920, height: 1080 })).toBe(1);
  });

  it('uses a unique label when ids are missing', () => {
    const sources = [source('', 'Left', 1920, 1080), source('', 'Right', 2560, 1440)];
    expect(pickDisplaySourceIndex(sources, { id: 99, label: 'Right', width: 2560, height: 1440 })).toBe(1);
  });

  it('uses a unique size match instead of picking sources[0]', () => {
    const sources = [source('', 'Screen A', 1920, 1080), source('', 'Screen B', 2560, 1440)];
    expect(pickDisplaySourceIndex(sources, { id: 77, label: 'Unknown', width: 2560, height: 1440 })).toBe(1);
  });

  it('returns -1 rather than guessing when candidates are ambiguous', () => {
    const sources = [
      source('', 'Display', 1920, 1080),
      source('', 'Display', 1920, 1080)
    ];
    expect(pickDisplaySourceIndex(sources, { id: 5, label: 'Display', width: 1920, height: 1080 })).toBe(-1);
    expect(pickDisplaySourceIndex([], { id: 5, width: 1920, height: 1080 })).toBe(-1);
  });

  it('accepts the only available source', () => {
    const sources = [source('', 'Screen 1', 800, 600)];
    expect(pickDisplaySourceIndex(sources, { id: 3, label: 'Other', width: 1920, height: 1080 })).toBe(0);
  });
});

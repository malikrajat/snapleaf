import { describe, expect, it } from 'vitest';
import {
  MEMORY_THRESHOLDS,
  classifyMemoryPressure,
  formatMemoryBytes
} from './memory';

describe('software garbage collector memory policy', () => {
  const healthy = {
    totalWorkingSetBytes: 200 * 1024 * 1024,
    mainRssBytes: 120 * 1024 * 1024,
    systemFreeRatio: 0.4
  };

  it('stays idle while memory is healthy', () => {
    expect(classifyMemoryPressure(healthy)).toBeNull();
  });

  it('classifies working-set pressure in two levels', () => {
    expect(
      classifyMemoryPressure({
        ...healthy,
        totalWorkingSetBytes: MEMORY_THRESHOLDS.pressureWorkingSetBytes + 1
      })
    ).toBe('pressure');
    expect(
      classifyMemoryPressure({
        ...healthy,
        totalWorkingSetBytes: MEMORY_THRESHOLDS.criticalWorkingSetBytes + 1
      })
    ).toBe('critical');
  });

  it('classifies main-process RSS and low free system RAM', () => {
    expect(
      classifyMemoryPressure({
        ...healthy,
        mainRssBytes: MEMORY_THRESHOLDS.criticalRssBytes + 1
      })
    ).toBe('critical');
    expect(
      classifyMemoryPressure({
        ...healthy,
        systemFreeRatio: MEMORY_THRESHOLDS.lowSystemFreeRatio - 0.001
      })
    ).toBe('pressure');
    expect(
      classifyMemoryPressure({
        ...healthy,
        systemFreeRatio: MEMORY_THRESHOLDS.lowSystemFreeRatio / 2
      })
    ).toBe('critical');
  });

  it('formats byte counts for diagnostics and settings', () => {
    expect(formatMemoryBytes(0)).toBe('0 B');
    expect(formatMemoryBytes(1536)).toBe('1.5 KB');
    expect(formatMemoryBytes(64 * 1024 * 1024)).toBe('64 MB');
  });
});

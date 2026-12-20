import { describe, it, expect } from 'vitest';
import { indexToTime, timeToIndex } from '../barCoords.ts';
import { segmentDistance } from '../TrendLinePrimitive.ts';

const T = [1000, 1300, 1600, 1900];

describe('bar index and time', () => {
  it('finds the bar holding a time that no bar starts at', () => {
    expect(timeToIndex(T, 1300)).toBe(1);
    expect(timeToIndex(T, 1599)).toBe(1);
    expect(timeToIndex(T, 1900)).toBe(3);
  });

  it('carries on at the bar length left and right of the data, both ways', () => {
    for (const i of [-5, -1, 0, 2, 3, 4, 40]) {
      expect(timeToIndex(T, indexToTime(T, i)!)).toBe(i);
    }
    expect(indexToTime(T, 5)).toBe(2500);
    expect(indexToTime(T, -2)).toBe(400);
  });

  it('answers null only without bars', () => {
    expect(timeToIndex([], 5)).toBeNull();
    expect(indexToTime([], 0)).toBeNull();
    expect(indexToTime([1000], 1)).toBe(1060);
  });
});

describe('segmentDistance', () => {
  const e = { x1: 0, y1: 0, x2: 10, y2: 0 };
  it('measures to the segment, not the infinite line', () => {
    expect(segmentDistance(e, 5, 3)).toBe(3);
    expect(segmentDistance(e, 14, 3)).toBe(5);
    expect(segmentDistance({ x1: 1, y1: 1, x2: 1, y2: 1 }, 1, 4)).toBe(3);
  });
});

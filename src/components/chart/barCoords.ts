import type { ISeriesApi, SeriesAttachedParameter, SeriesType, Time } from 'lightweight-charts';

type Chart = SeriesAttachedParameter<Time, SeriesType>['chart'];
type Series = ISeriesApi<SeriesType, Time>;

/** Bar length (s) used to extend the axis past one end of the data. */
function step(times: number[], end: 'first' | 'last'): number {
  if (times.length < 2) return 60;
  const i = end === 'first' ? 1 : times.length - 1;
  return Math.max(1, times[i] - times[i - 1]);
}

/**
 * Index of the bar holding time `t`. Times before the first or after the last bar get the index
 * they would have if bars went on at the same length, so it can be negative or past the end.
 */
export function timeToIndex(times: number[], t: number): number | null {
  if (times.length === 0) return null;
  const last = times.length - 1;
  if (t < times[0]) return Math.floor((t - times[0]) / step(times, 'first'));
  if (t >= times[last]) return last + Math.floor((t - times[last]) / step(times, 'last'));
  let lo = 0;
  let hi = last;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (times[mid] <= t) lo = mid; else hi = mid;
  }
  return lo;
}

/** Inverse of timeToIndex: the bar time at an index, on or off the data. */
export function indexToTime(times: number[], i: number): number | null {
  if (times.length === 0) return null;
  const last = times.length - 1;
  if (i < 0) return times[0] + i * step(times, 'first');
  if (i > last) return times[last] + (i - last) * step(times, 'last');
  return times[i];
}

/** Bar times of a series, chart seconds. Copies the data, so call it once per draw or event. */
export function barTimes(series: Series): number[] {
  return series.data().map(d => d.time as number);
}

/** Pane x of time `t`, including times no bar on this interval starts at and times off the data. */
export function timeToX(chart: Chart, times: number[], t: number): number | null {
  const i = timeToIndex(times, t);
  return i === null ? null : chart.timeScale().logicalToCoordinate(i as never);
}

/** Bar index under pane x; unlike coordinateToTime it also answers left and right of the data. */
export function xToIndex(chart: Chart, x: number): number | null {
  return chart.timeScale().coordinateToLogical(x);
}

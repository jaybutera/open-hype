import type {
  ISeriesPrimitive,
  SeriesAttachedParameter,
  ISeriesPrimitivePaneView,
  ISeriesPrimitivePaneRenderer,
  PrimitiveHoveredItem,
  ISeriesApi,
  IChartApi,
  Time,
  SeriesType,
} from 'lightweight-charts';
import type { CanvasRenderingTarget2D } from 'fancy-canvas';
import { HLINE_COLOR } from './HLinePrimitive.ts';
import { barTimes, indexToTime, timeToIndex, timeToX, xToIndex } from './barCoords.ts';

/** A line between two points; times are chart-shifted seconds. */
export interface TrendLine {
  id: string;
  p1: number;
  p2: number;
  t1: number;
  t2: number;
}

export type TrendPoints = Omit<TrendLine, 'id'>;

const HIT_TOLERANCE = 6;
const HANDLE_R = 4;
const CLOSE_SIZE = 16;

type Part = 'p1' | 'p2' | 'body';
interface Ends { x1: number; y1: number; x2: number; y2: number }
interface Drag { id: string; part: Part; startIndex: number; startPrice: number; from: TrendPoints; to: TrendPoints }

interface Callbacks {
  onMove: (id: string, points: TrendPoints) => void;
  onRemove: (id: string) => void;
}

/** Distance from (x, y) to the segment. */
export function segmentDistance(e: Ends, x: number, y: number): number {
  const dx = e.x2 - e.x1;
  const dy = e.y2 - e.y1;
  const len2 = dx * dx + dy * dy;
  const k = len2 === 0 ? 0 : Math.max(0, Math.min(1, ((x - e.x1) * dx + (y - e.y1) * dy) / len2));
  return Math.hypot(x - (e.x1 + k * dx), y - (e.y1 + k * dy));
}

/**
 * The user's point-to-point lines on one pane. Hovering a line shows its end handles and a ×:
 * drag a handle to move that end, drag the line to move it whole.
 */
export class TrendLinePrimitive implements ISeriesPrimitive<Time> {
  private _series: ISeriesApi<SeriesType, Time> | null = null;
  private _chart: IChartApi | null = null;
  private _requestUpdate: (() => void) | null = null;
  private _paneViews: [TrendPaneView];
  private _lines: TrendLine[] = [];
  private _preview: TrendPoints | null = null;
  private _drag: Drag | null = null;
  private _hoverId: string | null = null;
  private _cb: Callbacks;

  constructor(cb: Callbacks) {
    this._cb = cb;
    this._paneViews = [new TrendPaneView(this)];
  }

  get hoverId() { return this._drag?.id ?? this._hoverId; }
  get isDragging() { return this._drag !== null; }

  setLines(lines: TrendLine[]) {
    this._lines = lines;
    this._requestUpdate?.();
  }

  /** The line being drawn, from its first point to the cursor; null when none is. */
  setPreview(preview: TrendPoints | null) {
    if (!preview && !this._preview) return;
    this._preview = preview;
    this._requestUpdate?.();
  }

  attached(param: SeriesAttachedParameter<Time, SeriesType>) {
    this._series = param.series;
    this._chart = param.chart;
    this._requestUpdate = param.requestUpdate;
  }

  detached() {
    this._series = null;
    this._chart = null;
    this._requestUpdate = null;
  }

  paneViews() { return this._paneViews; }
  updateAllViews() {}

  /** Every line with its pixel ends, the one being drawn last (id null). */
  layout(): Array<{ id: string | null; ends: Ends }> {
    if (!this._series || !this._chart || (this._lines.length === 0 && !this._preview)) return [];
    const times = barTimes(this._series);
    const out: Array<{ id: string | null; ends: Ends }> = [];
    const add = (id: string | null, p: TrendPoints) => {
      const x1 = timeToX(this._chart!, times, p.t1);
      const x2 = timeToX(this._chart!, times, p.t2);
      const y1 = this._series!.priceToCoordinate(p.p1);
      const y2 = this._series!.priceToCoordinate(p.p2);
      if (x1 === null || x2 === null || y1 === null || y2 === null) return;
      out.push({ id, ends: { x1, y1, x2, y2 } });
    };
    for (const l of this._lines) add(l.id, this._drag?.id === l.id ? this._drag.to : l);
    if (this._preview) add(null, this._preview);
    return out;
  }

  /** Where the hovered line's × goes: just past its right-hand end, or where the line leaves the pane. */
  closeRect(e: Ends) {
    const [l, r] = e.x2 >= e.x1
      ? [{ x: e.x1, y: e.y1 }, { x: e.x2, y: e.y2 }]
      : [{ x: e.x2, y: e.y2 }, { x: e.x1, y: e.y1 }];
    const edge = (this._chart?.timeScale().width() ?? Infinity) - CLOSE_SIZE;
    const past = r.x + HANDLE_R + 2;
    if (past <= edge || l.x >= edge) return { x: past, y: r.y - CLOSE_SIZE / 2, w: CLOSE_SIZE, h: CLOSE_SIZE };
    const k = r.x === l.x ? 1 : Math.min(1, (edge - l.x) / (r.x - l.x));
    // Above the line, so it does not sit on the stroke or the end handle.
    return { x: edge, y: l.y + k * (r.y - l.y) - CLOSE_SIZE - HANDLE_R, w: CLOSE_SIZE, h: CLOSE_SIZE };
  }

  private _at(x: number, y: number): { id: string; part: Part | 'close' } | null {
    const lines = this.layout();
    // The × only exists on the hovered line, and wins over whatever it sits on.
    const hovered = lines.find(l => l.id !== null && l.id === this._hoverId);
    if (hovered) {
      const r = this.closeRect(hovered.ends);
      if (x >= r.x && x <= r.x + r.w && y >= r.y && y <= r.y + r.h) return { id: hovered.id!, part: 'close' };
    }
    for (const { id, ends } of lines.reverse()) {
      if (id === null) continue;
      if (Math.hypot(x - ends.x2, y - ends.y2) <= HIT_TOLERANCE + 2) return { id, part: 'p2' };
      if (Math.hypot(x - ends.x1, y - ends.y1) <= HIT_TOLERANCE + 2) return { id, part: 'p1' };
      if (segmentDistance(ends, x, y) <= HIT_TOLERANCE) return { id, part: 'body' };
    }
    return null;
  }

  hitTest(x: number, y: number): PrimitiveHoveredItem | null {
    if (this._drag) return { cursorStyle: 'grabbing', externalId: `trend-${this._drag.id}` } as PrimitiveHoveredItem;
    const hit = this._at(x, y);
    if ((hit?.id ?? null) !== this._hoverId) {
      this._hoverId = hit?.id ?? null;
      this._requestUpdate?.();
    }
    if (!hit) return null;
    return { cursorStyle: hit.part === 'body' ? 'move' : 'pointer', externalId: `trend-${hit.part}-${hit.id}` } as PrimitiveHoveredItem;
  }

  /** Consumes a press on the × (removes the line), an end or the line itself (starts a drag). */
  handleMouseDown(x: number, y: number): boolean {
    const hit = this._at(x, y);
    if (!hit || !this._chart || !this._series) return false;
    if (hit.part === 'close') {
      this._hoverId = null;
      this._cb.onRemove(hit.id);
      return true;
    }
    const line = this._lines.find(l => l.id === hit.id);
    const startIndex = xToIndex(this._chart, x);
    const startPrice = this._series.coordinateToPrice(y);
    if (!line || startIndex === null || startPrice === null) return false;
    const { id, ...from } = line;
    this._drag = { id, part: hit.part, startIndex, startPrice, from, to: from };
    return true;
  }

  handleMouseMove(x: number, y: number): boolean {
    const d = this._drag;
    if (!d || !this._chart || !this._series) return false;
    const index = xToIndex(this._chart, x);
    const price = this._series.coordinateToPrice(y);
    if (index === null || price === null) return true;
    const times = barTimes(this._series);
    const bars = index - d.startIndex;
    const dp = price - d.startPrice;
    const shift = (t: number) => (bars === 0 ? t : indexToTime(times, timeToIndex(times, t)! + bars)!);
    const { from } = d;
    d.to = {
      ...(d.part === 'p2' ? { p1: from.p1, t1: from.t1 } : { p1: from.p1 + dp, t1: shift(from.t1) }),
      ...(d.part === 'p1' ? { p2: from.p2, t2: from.t2 } : { p2: from.p2 + dp, t2: shift(from.t2) }),
    };
    this._requestUpdate?.();
    return true;
  }

  handleMouseUp(): boolean {
    const d = this._drag;
    if (!d) return false;
    this._drag = null;
    if (d.to !== d.from) this._cb.onMove(d.id, d.to);
    return true;
  }
}

class TrendPaneView implements ISeriesPrimitivePaneView {
  private _renderer: TrendRenderer;

  constructor(primitive: TrendLinePrimitive) {
    this._renderer = new TrendRenderer(primitive);
  }

  zOrder(): 'top' { return 'top'; }

  renderer(): ISeriesPrimitivePaneRenderer | null { return this._renderer; }
}

class TrendRenderer implements ISeriesPrimitivePaneRenderer {
  private _primitive: TrendLinePrimitive;

  constructor(primitive: TrendLinePrimitive) {
    this._primitive = primitive;
  }

  draw(target: CanvasRenderingTarget2D): void {
    const lines = this._primitive.layout();
    if (lines.length === 0) return;
    target.useMediaCoordinateSpace(({ context: ctx }) => {
      ctx.save();
      ctx.strokeStyle = HLINE_COLOR;
      ctx.fillStyle = HLINE_COLOR;
      for (const { id, ends } of lines) {
        const active = id === null || id === this._primitive.hoverId;
        ctx.lineWidth = active ? 2 : 1.5;
        ctx.beginPath();
        ctx.moveTo(ends.x1, ends.y1);
        ctx.lineTo(ends.x2, ends.y2);
        ctx.stroke();
        if (!active) continue;
        for (const [x, y] of [[ends.x1, ends.y1], [ends.x2, ends.y2]]) {
          ctx.beginPath();
          ctx.arc(x, y, HANDLE_R, 0, Math.PI * 2);
          ctx.fill();
        }
        if (id === null) continue;
        const r = this._primitive.closeRect(ends);
        ctx.save();
        ctx.font = '14px monospace';
        ctx.fillStyle = '#e1e4e8';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText('×', r.x + r.w / 2, r.y + r.h / 2);
        ctx.restore();
      }
      ctx.restore();
    });
  }
}

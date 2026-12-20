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
import { barTimes, timeToX } from './barCoords.ts';

export interface FibRetracement {
  id: string;
  p1: number; // first click price: level 1 (start of the move)
  p2: number; // second click price: level 0 (end of the move)
  t1: number; // first click time (chart-shifted seconds)
  t2: number; // second click time (chart-shifted seconds)
}

const FIB_LEVELS = [0, 0.236, 0.382, 0.5, 0.618, 0.786, 1];
const LINE_COLOR = 'rgba(255, 255, 255, 0.35)';
const LABEL_COLOR = 'rgba(255, 255, 255, 0.5)';
const LINE_DASH = [4, 4];
const CLOSE_SIZE = 14;
/** Narrowest a fib draws, so two points on the same bar still show. */
const MIN_W = 60;
/** Room the level labels and the × need right of the lines. */
const LABEL_ROOM = 56;
/** Id of the fib being drawn, which has no × yet. */
export const FIB_PREVIEW_ID = '__preview';

interface Rect { x: number; y: number; w: number; h: number }

export class FibPrimitive implements ISeriesPrimitive<Time> {
  private _series: ISeriesApi<SeriesType, Time> | null = null;
  private _chart: IChartApi | null = null;
  private _requestUpdate: (() => void) | null = null;
  private _paneViews: [FibPaneView];
  private _fibs: FibRetracement[] = [];
  private _preview: FibRetracement | null = null;
  /** Where the last draw put each fib's × (keyed by fib id), in media px. */
  _closeRects = new Map<string, Rect>();

  constructor() {
    this._paneViews = [new FibPaneView(this)];
  }

  get series() { return this._series; }
  get chart() { return this._chart; }
  get fibs() { return this._preview ? [...this._fibs, this._preview] : this._fibs; }

  setFibs(fibs: FibRetracement[]) {
    this._fibs = fibs;
    this._requestUpdate?.();
  }

  /** The fib being drawn, from its first point to the cursor; null when none is. */
  setPreview(points: Omit<FibRetracement, 'id'> | null) {
    if (!points && !this._preview) return;
    this._preview = points && { id: FIB_PREVIEW_ID, ...points };
    this._requestUpdate?.();
  }

  addFib(fib: FibRetracement) {
    this._fibs.push(fib);
    this._requestUpdate?.();
  }

  removeFib(id: string) {
    this._fibs = this._fibs.filter(f => f.id !== id);
    this._requestUpdate?.();
  }

  clearFibs() {
    this._fibs = [];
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

  private _closeAt(x: number, y: number): string | null {
    for (const [id, r] of this._closeRects) {
      if (x >= r.x && x <= r.x + r.w && y >= r.y && y <= r.y + r.h) return id;
    }
    return null;
  }

  hitTest(x: number, y: number): PrimitiveHoveredItem | null {
    const id = this._closeAt(x, y);
    return id ? ({ cursorStyle: 'pointer', externalId: `fib-close-${id}` } as PrimitiveHoveredItem) : null;
  }

  /** Returns the id of the fib whose × was pressed, or null when the press was elsewhere. */
  handleMouseDown(x: number, y: number): string | null {
    return this._closeAt(x, y);
  }
}

class FibPaneView implements ISeriesPrimitivePaneView {
  private _primitive: FibPrimitive;
  private _renderer: FibRenderer;

  constructor(primitive: FibPrimitive) {
    this._primitive = primitive;
    this._renderer = new FibRenderer(primitive);
  }

  zOrder(): 'bottom' { return 'bottom'; }

  renderer(): ISeriesPrimitivePaneRenderer | null {
    return this._renderer;
  }
}

class FibRenderer implements ISeriesPrimitivePaneRenderer {
  private _primitive: FibPrimitive;

  constructor(primitive: FibPrimitive) {
    this._primitive = primitive;
  }

  draw(target: CanvasRenderingTarget2D): void {
    const { series, chart, fibs } = this._primitive;
    // Cleared first: the × of a fib just removed must not stay clickable.
    this._primitive._closeRects.clear();
    if (!series || !chart || fibs.length === 0) return;

    const times = barTimes(series);

    target.useMediaCoordinateSpace(({ context: ctx, mediaSize }) => {
      ctx.save();
      ctx.font = '10px monospace';
      ctx.textBaseline = 'middle';

      for (const fib of fibs) {
        // Level 0 sits at the second click (the end of the move) and 1 at the first,
        // so a low-to-high draw retraces down from the high and a high-to-low draw
        // retraces up from the low.
        const range = fib.p1 - fib.p2;
        const x1 = timeToX(chart, times, fib.t1);
        const x2 = timeToX(chart, times, fib.t2);
        if (x1 === null || x2 === null) continue;
        const left = Math.min(x1, x2);
        const right = Math.max(x1, x2, left + MIN_W);

        // A fib running to the price axis keeps its labels and × inside the pane.
        const edge = mediaSize.width - LABEL_ROOM;
        const labelX = (right > edge && left < mediaSize.width ? edge : right) + 4;

        for (const level of range === 0 ? [0] : FIB_LEVELS) {
          const price = fib.p2 + level * range;
          const y = series.priceToCoordinate(price);
          if (y === null) continue;

          ctx.strokeStyle = LINE_COLOR;
          ctx.lineWidth = 1;
          ctx.setLineDash(LINE_DASH);
          ctx.beginPath();
          ctx.moveTo(left, y);
          ctx.lineTo(right, y);
          ctx.stroke();

          // Label on right end, above the line where it overlaps it
          const label = `${level}`;
          ctx.fillStyle = LABEL_COLOR;
          ctx.textAlign = 'left';
          ctx.fillText(label, labelX, labelX < right ? y - 7 : y - 1);

          // × after the top level's label deletes the fib
          if (level === 0 && fib.id !== FIB_PREVIEW_ID) {
            const labelW = ctx.measureText(label).width;
            const r: Rect = { x: labelX + labelW + 4, y: (labelX < right ? y - 7 : y) - CLOSE_SIZE / 2, w: CLOSE_SIZE, h: CLOSE_SIZE };
            ctx.fillStyle = 'rgba(255, 255, 255, 0.45)';
            ctx.textAlign = 'center';
            ctx.fillText('×', r.x + r.w / 2, r.y + r.h / 2);
            ctx.textAlign = 'left';
            this._primitive._closeRects.set(fib.id, r);
          }
        }
      }

      ctx.restore();
    });
  }
}

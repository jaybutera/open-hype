import Decimal from 'decimal.js';

/**
 * Chase close: work a position out with a reduce-only post-only limit at the touch
 * (best ask to close a long, best bid to close a short) instead of a market order.
 *
 * - The order stays put while it is at the touch, keeping its queue place.
 * - When the touch moves past it, it follows, at most once per `moveEveryMs`.
 * - After `improveMs` at the touch with no fill it steps one tick inside the spread, if there is room.
 * - After a partial fill it keeps working what is left.
 * - On `timeoutMs`, or once the mid has moved `maxAdverse` against the position from the start,
 *   it cancels the limit and market closes the rest.
 * Existing TP/SL orders are left alone.
 */

export interface Book { bid: Decimal; ask: Decimal }

export type ChaseOrderResult =
  | { kind: 'resting'; oid: string }
  | { kind: 'filled' }
  /** Accepted, but the venue did not say which order id it now has. */
  | { kind: 'unknown' }
  | { kind: 'rejected'; message: string };

export interface ChaseVenue {
  /** Signed position size, zero when flat. */
  position(): Promise<Decimal>;
  book(): Book | null;
  /** Price step at this price. */
  tick(px: Decimal): Decimal;
  /** Round a price to what the venue accepts. */
  round(px: Decimal): Decimal;
  place(isBuy: boolean, px: Decimal, size: Decimal): Promise<ChaseOrderResult>;
  move(oid: string, isBuy: boolean, px: Decimal, size: Decimal): Promise<ChaseOrderResult>;
  /** Id of the chase's resting order, when a move did not report it. */
  findOrder?(): Promise<string | null>;
  cancel(oid: string): Promise<void>;
  marketClose(): Promise<{ ok: boolean; message: string }>;
  /** False once the mode or account the chase started on has changed. */
  valid(): boolean;
}

export interface ChaseConfig {
  timeoutMs: number;
  /** Fraction of the start mid, e.g. 0.0003 for 0.03%. */
  maxAdverse: number;
  improveMs: number;
  moveEveryMs: number;
  /** How often the position is re-read when nothing suggests a fill. */
  positionEveryMs: number;
  /** Consecutive rejected orders before giving up to a market close. */
  maxRejects: number;
}

export const DEFAULT_CHASE: ChaseConfig = {
  timeoutMs: 20_000,
  maxAdverse: 0.0003,
  improveMs: 5_000,
  moveEveryMs: 1_000,
  positionEveryMs: 1_500,
  maxRejects: 5,
};

export type ChasePhase = 'chasing' | 'filled' | 'market' | 'stopped' | 'failed';

export interface ChaseState {
  coin: string;
  phase: ChasePhase;
  startedAt: number;
  /** Price of the resting limit, if any. */
  px?: string;
  /** Size left to close. */
  remaining?: string;
  message?: string;
}

export class Chase {
  private order?: { oid: string; px: Decimal };
  private isBuy = false;
  private size = new Decimal(0);
  private startMid?: Decimal;
  private startedAt: number;
  private lastMoveAt = 0;
  /** Last placement, move or partial fill: the improve timer runs from here. */
  private lastProgressAt = 0;
  private lastPosAt = -Infinity;
  private needPos = true;
  private rejects = 0;
  private stopRequested = false;
  private finished = false;
  state: ChaseState;

  constructor(
    readonly coin: string,
    private venue: ChaseVenue,
    private cfg: ChaseConfig,
    private onUpdate: (s: ChaseState) => void = () => {},
    private now: () => number = Date.now,
  ) {
    this.startedAt = now();
    this.state = { coin, phase: 'chasing', startedAt: this.startedAt };
  }

  get done(): boolean { return this.finished; }

  /** Ask the chase to stop; the next step cancels its limit and leaves the position open. */
  stop(): void { this.stopRequested = true; }

  /** Run one cycle. Returns false once the chase has ended. */
  async step(): Promise<boolean> {
    if (this.finished) return false;
    if (this.stopRequested) {
      await this.cancelOrder();
      return this.finish('stopped', 'Chase stopped; position left open');
    }
    if (!this.venue.valid()) {
      await this.cancelOrder();
      return this.finish('failed', 'Mode or account changed; chase stopped');
    }
    const t = this.now();

    if (this.needPos || t - this.lastPosAt >= this.cfg.positionEveryMs) {
      const pos = await this.venue.position();
      this.lastPosAt = t;
      this.needPos = false;
      if (pos.isZero()) return this.finish('filled', 'Closed with limit orders');
      const isBuy = pos.lt(0);
      if (this.size.isZero()) this.isBuy = isBuy;
      else if (isBuy !== this.isBuy) {
        await this.cancelOrder();
        return this.finish('failed', 'Position changed side; chase stopped');
      }
      if (!pos.abs().eq(this.size)) {
        // A partial fill counts as progress: wait the full improve time again before stepping inside.
        if (!this.size.isZero()) this.lastProgressAt = t;
        this.size = pos.abs();
      }
    }

    const book = this.venue.book();
    if (!book) {
      if (t - this.startedAt >= this.cfg.timeoutMs) return this.giveUp('time limit reached with no order book');
      return this.publish('Waiting for the order book');
    }
    const mid = book.bid.plus(book.ask).div(2);
    this.startMid ??= mid;

    const adverse = (this.isBuy ? mid.minus(this.startMid) : this.startMid.minus(mid)).div(this.startMid);
    if (t - this.startedAt >= this.cfg.timeoutMs) return this.giveUp(`not filled in ${Math.round(this.cfg.timeoutMs / 1000)}s`);
    if (adverse.gte(this.cfg.maxAdverse)) return this.giveUp(`price moved ${adverse.mul(100).toFixed(3)}% against the position`);

    const touch = this.isBuy ? book.bid : book.ask;
    if (!this.order) {
      const res = await this.venue.place(this.isBuy, touch, this.size);
      return this.apply(res, touch, t);
    }

    const ours = this.order.px;
    const behind = this.isBuy ? touch.gt(ours) : touch.lt(ours);
    // Our order should be at or behind the touch; inside it means it filled or left the book.
    const gone = this.isBuy ? touch.lt(ours) : touch.gt(ours);
    if (gone) this.needPos = true;

    let target: Decimal | undefined;
    if (behind) target = touch;
    else if (touch.eq(ours) && t - Math.max(this.lastMoveAt, this.lastProgressAt) >= this.cfg.improveMs) {
      const tick = this.venue.tick(touch);
      const better = this.venue.round(this.isBuy ? touch.plus(tick) : touch.minus(tick));
      const far = this.isBuy ? book.ask : book.bid;
      if (!better.eq(ours) && (this.isBuy ? better.lt(far) : better.gt(far))) target = better;
    }
    if (target && t - this.lastMoveAt >= this.cfg.moveEveryMs) {
      const res = await this.venue.move(this.order.oid, this.isBuy, target, this.size);
      return this.apply(res, target, t, true);
    }
    return this.publish();
  }

  private async apply(res: ChaseOrderResult, px: Decimal, t: number, isMove = false): Promise<boolean> {
    switch (res.kind) {
      case 'resting':
        this.order = { oid: res.oid, px };
        this.lastMoveAt = t;
        this.rejects = 0;
        return this.publish();
      case 'unknown': {
        const oid = await this.venue.findOrder?.();
        this.order = oid ? { oid, px } : undefined;
        this.lastMoveAt = t;
        this.rejects = 0;
        this.needPos = true;
        return this.publish();
      }
      case 'filled':
        this.order = undefined;
        this.needPos = true;
        this.rejects = 0;
        return this.publish();
      case 'rejected':
        // A rejected modify may leave the old order resting or gone; cancel it so nothing is orphaned.
        if (isMove) await this.cancelOrder();
        this.order = undefined;
        this.needPos = true;
        if (++this.rejects >= this.cfg.maxRejects) return this.giveUp(`orders rejected: ${res.message}`);
        return this.publish(res.message);
    }
  }

  private async giveUp(reason: string): Promise<boolean> {
    await this.cancelOrder();
    const pos = await this.venue.position();
    if (pos.isZero()) return this.finish('filled', 'Closed with limit orders');
    const r = await this.venue.marketClose();
    return this.finish(r.ok ? 'market' : 'failed', `${reason}; market close ${r.ok ? 'sent' : 'failed'}: ${r.message}`);
  }

  private async cancelOrder(): Promise<void> {
    if (!this.order) return;
    const { oid } = this.order;
    this.order = undefined;
    try { await this.venue.cancel(oid); } catch { /* already filled or gone */ }
  }

  private publish(message?: string): boolean {
    this.state = {
      coin: this.coin,
      phase: 'chasing',
      startedAt: this.startedAt,
      px: this.order?.px.toString(),
      remaining: this.size.isZero() ? undefined : this.size.toString(),
      message,
    };
    this.onUpdate(this.state);
    return true;
  }

  private finish(phase: ChasePhase, message: string): false {
    this.finished = true;
    this.state = { coin: this.coin, phase, startedAt: this.startedAt, message };
    this.onUpdate(this.state);
    return false;
  }
}

/** Price step on Hyperliquid perps: 5 significant figures, at most 6 - szDecimals decimals, whole numbers always valid. */
export function hlTick(px: Decimal, szDecimals: number): Decimal {
  if (px.gte(100_000)) return new Decimal(1);
  const intDigits = Math.floor(Math.log10(px.toNumber())) + 1;
  const decimals = Math.max(0, Math.min(6 - szDecimals, 5 - intDigits));
  return new Decimal(10).pow(-decimals);
}

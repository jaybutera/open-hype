/** Best bid and ask per coin from the bbo feed, kept unthrottled for order logic (the chase close). */
export interface TopOfBook { bid: number; ask: number; t: number }

const books = new Map<string, TopOfBook>();

export function setTopOfBook(coin: string, bid: string | undefined, ask: string | undefined, t = Date.now()): void {
  const b = bid ? parseFloat(bid) : NaN;
  const a = ask ? parseFloat(ask) : NaN;
  if (b > 0 && a > 0 && a >= b) books.set(coin, { bid: b, ask: a, t });
  else books.delete(coin);
}

/** Top of book no older than `maxAgeMs`, or null. */
export function topOfBook(coin: string, maxAgeMs = 5000, now = Date.now()): TopOfBook | null {
  const b = books.get(coin);
  return b && now - b.t <= maxAgeMs ? b : null;
}

export function clearTopOfBook(coin: string): void {
  books.delete(coin);
}

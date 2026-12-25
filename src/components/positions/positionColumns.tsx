/**
 * Fixed columns for the positions tables, so a changing mark or uPnL never moves a neighbour.
 * TP/SL has no width and takes what is left.
 */
const COLS = { asset: 100, size: 74, entry: 72, mark: 72, upnl: 84, liq: 72, actions: 200 };

export const POSITION_TABLE_STYLE = {
  width: '100%', borderCollapse: 'collapse', tableLayout: 'fixed', fontVariantNumeric: 'tabular-nums',
} as const;

/** Wide enough for every column; the orders table next to it gives way first. */
export const POSITIONS_SECTION_STYLE = { flex: '3 1 0', minWidth: 796, overflow: 'hidden' } as const;
export const ORDERS_SECTION_STYLE = { flex: '2 1 0', minWidth: 0, overflow: 'hidden', borderLeft: '1px solid #1a1f2e' } as const;

export function PositionCols({ liq = false }: { liq?: boolean }) {
  return (
    <colgroup>
      <col style={{ width: COLS.asset }} />
      <col style={{ width: COLS.size }} />
      <col style={{ width: COLS.entry }} />
      <col style={{ width: COLS.mark }} />
      <col style={{ width: COLS.upnl }} />
      {liq && <col style={{ width: COLS.liq }} />}
      <col />
      <col style={{ width: COLS.actions }} />
    </colgroup>
  );
}

/** Decimals that show `px` to six significant digits. Taken from the entry, so a row's prices keep one format. */
export const pxDecimals = (px: number) =>
  px > 0 ? Math.min(8, Math.max(0, 5 - Math.floor(Math.log10(px)))) : 2;

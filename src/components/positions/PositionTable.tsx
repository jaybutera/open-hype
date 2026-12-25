import { tpOrderType, paperExitPx } from '../../services/tpOrder.ts';
import { ChaseButton } from './ChaseButton.tsx';
import { ORDERS_SECTION_STYLE, POSITIONS_SECTION_STYLE, POSITION_TABLE_STYLE, PositionCols } from './positionColumns.tsx';
import { useState } from 'react';
import { useSettingsStore } from '../../store/useSettingsStore.ts';
import { useAccountStore } from '../../store/useAccountStore.ts';
import { useMarketStore } from '../../store/useMarketStore.ts';
import type { PaperEngine } from '../../engine/paper/PaperEngine.ts';
import type { PaperPosition } from '../../engine/paper/positions.ts';
import type { Side } from '../../types/order.ts';

interface Props {
  engine: PaperEngine;
}

const fmtTime = (t: number) => {
  const d = new Date(t);
  return `${d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })} ${d.toLocaleTimeString(undefined, { hour12: false })}`;
};

function TpSlInput({ position, engine, allMids }: {
  position: PaperPosition;
  engine: PaperEngine;
  allMids: Record<string, string>;
}) {
  const [tp, setTp] = useState('');
  const [sl, setSl] = useState('');
  const [show, setShow] = useState(false);

  const isLong = position.szi.gt(0);
  const closeSide: Side = isLong ? 'sell' : 'buy';
  const size = position.szi.abs().toString();

  const handleSetTp = () => {
    if (!tp) return;
    engine.placeOrder({
      coin: position.coin,
      side: closeSide,
      price: tp,
      size,
      reduceOnly: true,
      orderType: tpOrderType(tp, closeSide),
    });
    setTp('');
  };

  const handleSetSl = () => {
    if (!sl) return;
    engine.placeOrder({
      coin: position.coin,
      side: closeSide,
      price: sl,
      size,
      reduceOnly: true,
      orderType: { trigger: { isMarket: true, triggerPx: sl, tpsl: 'sl' } },
    });
    setSl('');
  };

  if (!show) {
    return (
      <button
        className="btn-chip"
        onClick={() => setShow(true)}
        style={{ padding: '3px 8px', whiteSpace: 'nowrap' }}
      >
        + TP/SL
      </button>
    );
  }

  return (
    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4, alignItems: 'center' }}>
      <span style={{ display: 'inline-flex', gap: 4 }}>
      <input
        value={tp}
        onChange={e => setTp(e.target.value)}
        placeholder="TP"
        style={{
          width: 62, boxSizing: 'border-box', padding: '3px 6px', fontSize: 11, background: '#1a1f2e',
          border: '1px solid #2a2f3e', borderRadius: 0, color: 'var(--up)', outline: 'none',
        }}
        onKeyDown={e => e.key === 'Enter' && handleSetTp()}
      />
      <button className="btn-tp-set" onClick={handleSetTp} style={{ padding: '3px 6px' }}>Set</button>
      </span>
      <span style={{ display: 'inline-flex', gap: 4 }}>
      <input
        value={sl}
        onChange={e => setSl(e.target.value)}
        placeholder="SL"
        style={{
          width: 62, boxSizing: 'border-box', padding: '3px 6px', fontSize: 11, background: '#1a1f2e',
          border: '1px solid #2a2f3e', borderRadius: 0, color: 'var(--down)', outline: 'none',
        }}
        onKeyDown={e => e.key === 'Enter' && handleSetSl()}
      />
      <button className="btn-sl-set" onClick={handleSetSl} style={{ padding: '3px 6px' }}>Set</button>
      </span>
    </div>
  );
}

export function PositionTable({ engine }: Props) {
  const mode = useSettingsStore(s => s.mode);
  const paperPositions = useAccountStore(s => s.paperPositions);
  const paperOrders = useAccountStore(s => s.paperOrders);
  const paperBalance = useAccountStore(s => s.paperBalance);
  const paperFills = useAccountStore(s => s.paperFills);
  const allMids = useMarketStore(s => s.allMids);

  const positions = mode === 'paper' ? paperPositions : [];
  const orders = mode === 'paper' ? paperOrders : [];

  const handleMarketClose = (coin: string) => {
    const mid = allMids[coin];
    if (!mid) return;
    engine.marketClose(coin, mid);
  };

  // Find TP/SL orders associated with a position
  const getPositionOrders = (coin: string) => {
    return orders.filter(o => o.coin === coin && o.reduceOnly);
  };

  return (
    <div style={{
      background: '#0d1117',
      borderTop: '1px solid #1a1f2e',
      overflow: 'hidden',
      fontSize: 13,
    }}>
      {/* Balance bar */}
      <div style={{
        display: 'flex', gap: 24, padding: '8px 16px',
        borderBottom: '1px solid #1a1f2e', color: '#8a8f98', fontSize: 12,
      }}>
        <span>Balance: <b style={{ color: '#e1e4e8' }}>${parseFloat(paperBalance).toFixed(2)}</b></span>
        <span>Positions: <b style={{ color: '#e1e4e8' }}>{positions.length}</b></span>
        <span>Open Orders: <b style={{ color: '#e1e4e8' }}>{orders.length}</b></span>
      </div>

      <div style={{ display: 'flex' }}>
        {/* Positions section */}
        <div style={POSITIONS_SECTION_STYLE}>
          <div style={{
            padding: '8px 16px', fontWeight: 600, color: '#e1e4e8',
            borderBottom: '1px solid #1a1f2e', fontSize: 13,
          }}>
            Positions
          </div>
          {positions.length === 0 ? (
            <div style={{ padding: '20px 16px', color: '#555', textAlign: 'center' }}>
              No open positions
            </div>
          ) : (
            <table style={POSITION_TABLE_STYLE}>
              <PositionCols />
              <thead>
                <tr style={{ color: '#8a8f98', fontSize: 11 }}>
                  <th style={{ padding: '6px 16px', textAlign: 'left' }}>Asset</th>
                  <th style={{ textAlign: 'right', padding: '6px 8px' }}>Size</th>
                  <th style={{ textAlign: 'right', padding: '6px 8px' }}>Entry</th>
                  <th style={{ textAlign: 'right', padding: '6px 8px' }}>Mark</th>
                  <th style={{ textAlign: 'right', padding: '6px 8px' }}>uPnL</th>
                  <th style={{ textAlign: 'left', padding: '6px 8px' }}>TP/SL</th>
                  <th style={{ textAlign: 'right', padding: '6px 16px' }}>Actions</th>
                </tr>
              </thead>
              <tbody>
                {positions.map(pos => {
                  const isLong = pos.szi.gt(0);
                  const mark = allMids[pos.coin] ?? '0';
                  const upnl = pos.unrealizedPnl.toNumber();
                  const posOrders = getPositionOrders(pos.coin);
                  const tpOrder = posOrders.find(o => o.tpsl === 'tp');
                  const slOrder = posOrders.find(o => o.tpsl === 'sl');

                  return (
                    <tr key={pos.coin} style={{ borderBottom: '1px solid #1a1f2e' }}>
                      <td style={{ padding: '8px 16px' }}>
                        <span style={{ color: isLong ? 'var(--up)' : 'var(--down)', fontWeight: 600 }}>
                          {pos.coin} {isLong ? 'LONG' : 'SHORT'}
                        </span>
                      </td>
                      <td style={{ textAlign: 'right', padding: '8px' }}>
                        <div>{pos.szi.abs().toString()}</div>
                        <div style={{ fontSize: 10, color: '#555' }}>
                          ${pos.szi.abs().mul(parseFloat(mark) || 0).toFixed(0)} USDC
                        </div>
                      </td>
                      <td style={{ textAlign: 'right', padding: '8px' }}>
                        ${pos.entryPx.toFixed(2)}
                      </td>
                      <td style={{ textAlign: 'right', padding: '8px' }}>
                        ${parseFloat(mark).toFixed(2)}
                      </td>
                      <td style={{
                        textAlign: 'right', padding: '8px',
                        color: upnl >= 0 ? 'var(--up)' : 'var(--down)',
                        fontWeight: 600,
                      }}>
                        ${upnl.toFixed(2)}
                      </td>
                      <td style={{ padding: '8px' }}>
                        <div style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
                          {tpOrder && (
                            <div style={{ display: 'flex', alignItems: 'center', gap: 4, fontSize: 11 }}>
                              <span style={{ color: 'var(--up)' }}>TP ${paperExitPx(tpOrder).toFixed(1)}</span>
                              <button
                                className="btn-inline"
                                onClick={() => engine.cancelOrder(tpOrder.id)}
                                style={{ fontSize: 9, color: '#555' }}
                              >x</button>
                            </div>
                          )}
                          {slOrder && (
                            <div style={{ display: 'flex', alignItems: 'center', gap: 4, fontSize: 11 }}>
                              <span style={{ color: 'var(--down)' }}>SL ${(slOrder.triggerPx ?? slOrder.price).toFixed(1)}</span>
                              <button
                                className="btn-inline"
                                onClick={() => engine.cancelOrder(slOrder.id)}
                                style={{ fontSize: 9, color: '#555' }}
                              >x</button>
                            </div>
                          )}
                          {(!tpOrder || !slOrder) && (
                            <TpSlInput position={pos} engine={engine} allMids={allMids} />
                          )}
                        </div>
                      </td>
                      <td style={{ textAlign: 'right', padding: '8px 16px' }}>
                        <ChaseButton mode="paper" coin={pos.coin} engine={engine} />{' '}
                        <button
                          className="btn-danger"
                          onClick={() => handleMarketClose(pos.coin)}
                          style={{ fontSize: 12, padding: '5px 12px', fontWeight: 600 }}
                        >
                          Close
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
        </div>

        {/* Orders section */}
        <div style={ORDERS_SECTION_STYLE}>
          <div style={{
            padding: '8px 16px', fontWeight: 600, color: '#e1e4e8',
            borderBottom: '1px solid #1a1f2e', fontSize: 13,
            display: 'flex', justifyContent: 'space-between',
          }}>
            <span>Open Orders</span>
            {orders.length > 0 && (
              <button
                className="btn-ghost"
                onClick={() => engine.cancelAllOrders()}
                style={{ fontSize: 11, color: 'var(--down)' }}
              >
                Cancel All
              </button>
            )}
          </div>
          {orders.length === 0 ? (
            <div style={{ padding: '20px 16px', color: '#555', textAlign: 'center' }}>
              No open orders
            </div>
          ) : (
            <table style={{ width: '100%', borderCollapse: 'collapse' }}>
              <thead>
                <tr style={{ color: '#8a8f98', fontSize: 11 }}>
                  <th style={{ padding: '6px 16px', textAlign: 'left' }}>Asset</th>
                  <th style={{ textAlign: 'left', padding: '6px 8px' }}>Type</th>
                  <th style={{ textAlign: 'right', padding: '6px 8px' }}>Price</th>
                  <th style={{ textAlign: 'right', padding: '6px 8px' }}>Size</th>
                  <th style={{ textAlign: 'right', padding: '6px 16px' }}></th>
                </tr>
              </thead>
              <tbody>
                {orders.map(ord => (
                  <tr key={ord.id} style={{ borderBottom: '1px solid #1a1f2e' }}>
                    <td style={{ padding: '8px 16px' }}>
                      <span style={{ color: ord.side === 'buy' ? 'var(--up)' : 'var(--down)' }}>
                        {ord.coin} {ord.side.toUpperCase()}
                      </span>
                    </td>
                    <td style={{ padding: '8px' }}>
                      {ord.tpsl ? ord.tpsl.toUpperCase() : ord.type.toUpperCase()}
                    </td>
                    <td style={{ textAlign: 'right', padding: '8px' }}>
                      ${paperExitPx(ord).toFixed(2)}
                    </td>
                    <td style={{ textAlign: 'right', padding: '8px' }}>{ord.size.toString()}</td>
                    <td style={{ textAlign: 'right', padding: '8px 16px' }}>
                      <button
                        className="btn-danger"
                        onClick={() => engine.cancelOrder(ord.id)}
                        style={{ fontSize: 11, padding: '3px 8px' }}
                      >
                        Cancel
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      </div>

      {/* Recent Fills */}
      {paperFills.length > 0 && (
        <div style={{ borderTop: '1px solid #1a1f2e' }}>
          <div style={{ padding: '8px 16px', fontWeight: 600, color: '#e1e4e8', fontSize: 13 }}>
            Recent Fills
          </div>
          <table style={{ width: '100%', borderCollapse: 'collapse' }}>
            <thead>
              <tr style={{ color: '#8a8f98', fontSize: 11 }}>
                <th style={{ padding: '4px 16px', textAlign: 'left' }}>Time</th>
                <th style={{ textAlign: 'left', padding: '4px 8px' }}>Asset</th>
                <th style={{ textAlign: 'left', padding: '4px 8px' }}>Direction</th>
                <th style={{ textAlign: 'right', padding: '4px 8px' }}>Price</th>
                <th style={{ textAlign: 'right', padding: '4px 8px' }}>Size</th>
                <th style={{ textAlign: 'right', padding: '4px 8px' }}>Fee</th>
                <th style={{ textAlign: 'right', padding: '4px 8px' }}>Gross</th>
                <th style={{ textAlign: 'right', padding: '4px 16px' }}>Net</th>
              </tr>
            </thead>
            <tbody>
              {[...paperFills].reverse().map((fill, idx) => {
                const pnl = parseFloat(fill.realizedPnl);
                const net = pnl - parseFloat(fill.fee);
                return (
                  <tr key={fill.id} className="fill-row" style={{ borderBottom: '1px solid #1a1f2e' }}>
                    <td style={{ padding: '6px 16px', color: '#8a8f98', whiteSpace: 'nowrap' }}>{fmtTime(fill.timestamp)}</td>
                    <td style={{ padding: '6px 8px' }}>{fill.coin}</td>
                    <td style={{
                      padding: '6px 8px',
                      color: fill.side === 'buy' ? 'var(--up)' : 'var(--down)',
                    }}>
                      {fill.dir ?? fill.side.toUpperCase()}
                    </td>
                    <td style={{ textAlign: 'right', padding: '6px 8px' }}>${parseFloat(fill.price).toFixed(2)}</td>
                    <td style={{ textAlign: 'right', padding: '6px 8px' }}>{fill.size}</td>
                    <td style={{ textAlign: 'right', padding: '6px 8px', color: '#8a8f98' }}>${parseFloat(fill.fee).toFixed(4)}</td>
                    <td style={{ textAlign: 'right', padding: '6px 8px', color: '#8a8f98' }}>
                      {pnl !== 0 ? `$${pnl.toFixed(2)}` : '-'}
                    </td>
                    <td style={{
                      textAlign: 'right', padding: '6px 16px',
                      color: net > 0 ? 'var(--up)' : net < 0 ? 'var(--down)' : '#8a8f98',
                    }}>
                      ${net.toFixed(2)}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { JournalConflict, JournalStore } from '../../../../journal-store.ts';
import { accountVersion, reconcile, type ServerAccount } from '../accountSync.ts';
import type { PaperAccount } from '../../../engine/paper/persistence.ts';

const acct = (id: string, over: Record<string, unknown> = {}): PaperAccount => ({
  id, name: 'Default', createdAt: 1, initialBalance: '10000', balance: '10000', positions: [], openOrders: [], fills: [], ...over,
}) as PaperAccount;
const srv = (account: PaperAccount, over: Partial<ServerAccount> = {}): ServerAccount => ({ account, active: false, rev: 3, client: 'other', ...over });

describe('reconcile', () => {
  const a = acct('a', { balance: '10500' });
  const b = acct('b', { balance: '9000' });

  it('gives an empty or unused browser every server account', () => {
    const server = [srv(a), srv(b, { active: true })];
    for (const local of [null, { activeAccountId: 'new', accounts: [acct('new')] }]) {
      expect(reconcile(local, server, {}, 'me')).toEqual({ data: { activeAccountId: 'b', accounts: [a, b] }, revs: { a: 3, b: 3 } });
    }
  });

  it('leaves a used browser alone unless another one saved its account since', () => {
    const local = { activeAccountId: 'a', accounts: [acct('a', { balance: '1' })] };
    expect(reconcile(local, [], {}, 'me')).toBeNull();
    expect(reconcile(local, [srv(b)], {}, 'me')).toBeNull();
    expect(reconcile(local, [srv(a)], { a: 3 }, 'me')).toBeNull();
    expect(reconcile(local, [srv(a, { client: 'me' })], { a: 1 }, 'me')).toBeNull();
    expect(reconcile(local, [srv(a)], { a: 2 }, 'me')).toEqual({ data: { activeAccountId: 'a', accounts: [a] }, revs: { a: 3 } });
  });
});

it('the version ignores unrealized PnL and notices size and orders', () => {
  const v = (p: object, o: object[] = []) => accountVersion(acct('a', { positions: [{ coin: 'BTC', szi: '1', unrealizedPnl: '0', ...p }], openOrders: o }), true);
  expect(v({ unrealizedPnl: '5' })).toBe(v({}));
  expect(v({ szi: '2' })).not.toBe(v({}));
  expect(v({}, [{ id: 'x' }])).not.toBe(v({}));
});

describe('server copy', () => {
  let dir: string;
  beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'accounts-')); });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));
  const open = () => new JournalStore(join(dir, 'n.json'), join(dir, 'f.json'));
  const fill = { id: 'p1', timestamp: 5, coin: 'BTC', side: 'buy' as const, size: '1', price: '9', fee: '0', realizedPnl: '0', balanceAfter: '0' };
  const push = (s: JournalStore, client: string, base: number, balance = '9000') => {
    const { fills: _f, ...account } = acct('a', { balance, openOrders: [{ id: 'o1' }] });
    return s.sync({ mode: 'paper', id: 'a', name: 'Default', fills: [fill], account, active: true, base, client });
  };

  it('returns the whole account after a restart', () => {
    expect(push(open(), 'one', 0).rev).toBe(1);
    expect(open().accounts()).toEqual([{
      account: acct('a', { balance: '9000', openOrders: [{ id: 'o1' }], fills: [fill] }), active: true, rev: 1, client: 'one',
    }]);
  });

  it('refuses a stale browser and accepts it once it is up to date', () => {
    const s = open();
    push(s, 'one', 0);
    expect(() => push(s, 'two', 0, '1')).toThrow(JournalConflict);
    expect(s.accounts()[0].account.balance).toBe('9000');
    expect(push(s, 'two', 1, '8000').rev).toBe(2);
    // the same browser whose last answer got lost
    expect(push(s, 'two', 1, '7000').rev).toBe(3);
  });

  it('does not store an unused account, and keeps the trades of a deleted one', () => {
    const s = open();
    s.sync({ mode: 'paper', id: 'new', name: 'Default', fills: [], account: acct('new'), client: 'one' });
    expect(s.view().books).toEqual([]);
    push(s, 'one', 0);
    s.sync({ mode: 'paper', id: 'a', closed: true });
    expect(open().accounts()).toEqual([]);
    expect(open().view().trades).toHaveLength(1);
  });
});

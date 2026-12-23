// @vitest-environment jsdom
import { beforeEach, expect, it } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import { useRemembered } from '../useRemembered.ts';

beforeEach(() => localStorage.clear());

it('keeps a toggle when the component is unmounted and mounted again', () => {
  const a = renderHook(() => useRemembered('k', true));
  act(() => a.result.current[1](v => !v));
  expect(a.result.current[0]).toBe(false);
  a.unmount();
  expect(renderHook(() => useRemembered('k', true)).result.current[0]).toBe(false);
});

it('stores nothing until the user changes it', () => {
  renderHook(() => useRemembered('k', true));
  expect(localStorage.getItem('k')).toBeNull();
});

it('reads the 1 and 0 the older toggles stored', () => {
  localStorage.setItem('k', '1');
  expect(renderHook(() => useRemembered('k', false)).result.current[0]).toBe(true);
});

it('falls back on a value it cannot use', () => {
  const tab = () => renderHook(() => useRemembered('k', 'a', t => ['a', 'b'].includes(t))).result.current[0];
  localStorage.setItem('k', '"b"');
  expect(tab()).toBe('b');
  for (const bad of ['"gone"', '3', 'null', '{oops']) {
    localStorage.setItem('k', bad);
    expect(tab()).toBe('a');
  }
});

import { useCallback, useState } from 'react';

function read<T>(key: string, initial: T, valid?: (v: T) => boolean): T {
  try {
    const raw = localStorage.getItem(key);
    if (raw === null) return initial;
    // Booleans are kept as 1 and 0.
    const v: unknown = typeof initial === 'boolean' && (raw === '1' || raw === '0') ? raw === '1' : JSON.parse(raw);
    if (typeof v !== typeof initial || v === null || Array.isArray(v) !== Array.isArray(initial)) return initial;
    return valid && !valid(v as T) ? initial : (v as T);
  } catch { return initial; }
}

function write(key: string, v: unknown) {
  try { localStorage.setItem(key, typeof v === 'boolean' ? (v ? '1' : '0') : JSON.stringify(v)); } catch {}
}

/**
 * useState for a setting of the UI: the value is kept in the browser under
 * `key`, so it survives leaving the page (which unmounts the component), a
 * reload and a restart. Use it for every toggle, tab and filter the user sets;
 * plain useState is for passing state such as an open menu or typed text.
 * A stored value of another type, or one `valid` refuses, reads as `initial`.
 */
export function useRemembered<T>(key: string, initial: T, valid?: (v: T) => boolean) {
  const [value, setValue] = useState<T>(() => read(key, initial, valid));
  const set = useCallback((next: T | ((prev: T) => T)) => {
    setValue(prev => {
      const v = typeof next === 'function' ? (next as (prev: T) => T)(prev) : next;
      write(key, v);
      return v;
    });
  }, [key]);
  return [value, set] as const;
}

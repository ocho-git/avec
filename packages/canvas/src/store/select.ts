// Subscribing to part of something that changes often: the component is redrawn only when that part changes.
import { useRef, useSyncExternalStore } from 'react';

/** The part `select` picks of a store's snapshot, kept the same object while `same` says nothing in it changed. */
export function selected<T, S>(get: () => T, select: (t: T) => S, same: (a: S, b: S) => boolean): () => S {
  let last: { value: S } | undefined;
  return () => {
    const next = select(get());
    if (last && same(last.value, next)) return last.value;
    last = { value: next };
    return next;
  };
}

export function useSelected<T, S>(subscribe: (listener: () => void) => () => void, get: () => T, select: (t: T) => S, same: (a: S, b: S) => boolean): S {
  const getter = useRef<(() => S) | null>(null);
  getter.current ??= selected(get, select, same);
  return useSyncExternalStore(subscribe, getter.current);
}

import { useSyncExternalStore } from 'react'

// One matchMedia + stable subscribe/getSnapshot per query, cached so repeated
// calls and useSyncExternalStore always get the same references.
const cache = new Map()

function getEntry(mediaQuery) {
  let entry = cache.get(mediaQuery)
  if (entry) return entry
  const query = typeof window !== 'undefined' && typeof window.matchMedia === 'function'
    ? window.matchMedia(mediaQuery)
    : null
  entry = {
    subscribe: cb => {
      query?.addEventListener('change', cb)
      return () => query?.removeEventListener('change', cb)
    },
    getSnapshot: () => query?.matches ?? false,
  }
  cache.set(mediaQuery, entry)
  return entry
}

export function useMediaQuery(mediaQuery) {
  const { subscribe, getSnapshot } = getEntry(mediaQuery)
  return useSyncExternalStore(subscribe, getSnapshot)
}

// A mouse or trackpad is the main pointer. Width says how much room there is,
// this says how the reader points: a desktop window at half a screen, or at
// 200 % zoom, is as narrow as a phone and still has a cursor.
export function useFinePointer() {
  return useMediaQuery('(hover: hover) and (pointer: fine)')
}

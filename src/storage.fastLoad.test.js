import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { CACHE_KEY } from './cacheConfig.js'
import { expandPosts, mergeRecentIntoCompact } from './storage.js'
import { hashCompactPrefix } from '../scripts/lib/compact-posts.mjs'

const MIN = 60 * 1000

function makeCompact(ids, { baseTs = 1000 } = {}) {
  return {
    avatars: ['/img/a.png'],
    authors: ['Romeopro', 'Other'],
    regData: ['2020'],
    posts: ids.map((id, idx) => ({
      i: String(id),
      a: idx % 2,
      t: baseTs + idx * 10,
      l: idx + 1,
      x: `post ${id}`,
      v: 0,
      g: 0,
    })),
  }
}

function makeRecent(ids, { totalPosts = ids.length, totalAuthors = 42, baseTs = 1000, topPosts = [], prefixHash = null } = {}) {
  const out = {
    version: 1,
    totalPosts,
    totalAuthors,
    tailStartId: String(ids[0]),
    avatars: ['/img/a.png', '/img/new.png'],
    authors: ['Romeopro', 'NewUser'],
    regData: ['2020', '2026'],
    posts: ids.map((id, idx) => ({
      i: String(id),
      a: idx === ids.length - 1 ? 1 : 0,
      t: baseTs + idx * 10,
      l: idx + 5,
      x: `recent ${id}`,
      v: idx === ids.length - 1 ? 1 : 0,
      g: idx === ids.length - 1 ? 1 : 0,
    })),
    topPosts,
  }
  if (prefixHash != null) out.prefixHash = prefixHash
  return out
}

async function loadStorage() {
  vi.resetModules()
  vi.stubEnv('MODE', 'production')
  return import('./storage.js')
}

function slowFetch(route) {
  const log = []
  const fetchSpy = vi.fn((url, init) => {
    const href = String(url)
    const entry = { href, aborted: false, done: false }
    log.push(entry)
    const { delay = 0, body, fail = false, hang = false, status = 200 } = route(href)
    return new Promise((resolve, reject) => {
      init?.signal?.addEventListener('abort', () => {
        entry.aborted = true
        reject(new DOMException('aborted', 'AbortError'))
      })
      if (hang) return
      setTimeout(() => {
        entry.done = true
        if (fail || status >= 400) {
          resolve({ ok: false, status: fail ? 500 : status, statusText: 'err', json: async () => ({}) })
        } else {
          resolve({ ok: true, status: 200, json: async () => body })
        }
      }, delay)
    })
  })
  return { fetchSpy, log }
}

async function settle(promise, limitMs = 30_000) {
  let outcome = null
  promise.then((value) => { outcome = { ok: true, value } }, (error) => { outcome = { ok: false, error } })
  const startedAt = Date.now()
  while (!outcome && Date.now() - startedAt < limitMs) {
    await vi.advanceTimersByTimeAsync(25)
  }
  return { outcome, elapsed: Date.now() - startedAt }
}

const isRaw = (href) => href.includes('raw.githubusercontent.com')
const isMeta = (href) => href.endsWith('/meta.json')
const isRecent = (href) => href.endsWith('/posts.recent.json')
const isHeavy = (href) => href.endsWith('/posts.min.json')

describe('mergeRecentIntoCompact', () => {
  it('merges overlapping tail and new posts while remapping dictionaries and matching prefixHash', () => {
    const base = makeCompact(['1', '2', '3', '4', '5'])
    const prefixHash = hashCompactPrefix(base.posts, 3)
    const recent = makeRecent(['4', '5', '6', '7'], { totalPosts: 7, baseTs: 1030, prefixHash })
    const merged = mergeRecentIntoCompact(base, recent, { totalPosts: 7 })

    expect(merged).not.toBeNull()
    expect(merged.posts.map((p) => p.i)).toEqual(['1', '2', '3', '4', '5', '6', '7'])
    const expanded = expandPosts(merged)
    expect(expanded[0].text).toBe('post 1')
    expect(expanded[6].author).toBe('NewUser')
    expect(expanded[6].avatar).toBe('https://forum.gipsyteam.com/img/new.png')
    expect(expanded[6].regData).toBe('2026')
    expect(expanded[3].likes).toBe(5)
  })

  it('returns null when prefixHash mismatches (older post edited/translated/re-extracted before tailStartId)', () => {
    const base = makeCompact(['1', '2', '3', '4', '5'])
    const edited = makeCompact(['1', '2', '3', '4', '5'])
    edited.posts[0].te = 'translated older post'
    const upstreamPrefixHash = hashCompactPrefix(edited.posts, 3)
    const recent = makeRecent(['4', '5', '6'], { totalPosts: 6, baseTs: 1030, prefixHash: upstreamPrefixHash })

    expect(mergeRecentIntoCompact(base, recent, { totalPosts: 6 })).toBeNull()
  })

  it('returns null when tailStartId is absent or totalPosts mismatches (forces full fallback)', () => {
    const base = makeCompact(['1', '2', '3'])
    const gapRecent = makeRecent(['10', '11'], { totalPosts: 11 })
    expect(mergeRecentIntoCompact(base, gapRecent, { totalPosts: 11 })).toBeNull()

    const prunedRecent = makeRecent(['2', '3', '4'], { totalPosts: 5 })
    expect(mergeRecentIntoCompact(base, prunedRecent, { totalPosts: 5 })).toBeNull()

    const mismatchMeta = makeRecent(['2', '3', '4'], { totalPosts: 4 })
    expect(mergeRecentIntoCompact(base, mismatchMeta, { totalPosts: 5 })).toBeNull()
  })
})

describe('fast loading: SWR, progressive bootstrap, and delta merges', () => {
  beforeEach(() => {
    localStorage.clear()
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
  })
  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
    vi.unstubAllEnvs()
    vi.restoreAllMocks()
  })

  const BASE = {
    lastUpdated: '2026-12-04T10:00:00.000Z',
    postsChangedAt: '2026-12-04T10:00:00.000Z',
    lastScrapeRun: '2026-12-04T10:00:00.000Z',
    totalPosts: 5,
    totalTournaments: 100,
    bankroll: 50000,
    brHistory: [],
    recentCount: 3,
  }
  const AHEAD = {
    ...BASE,
    lastUpdated: '2026-12-04T10:15:00.000Z',
    postsChangedAt: '2026-12-04T10:15:00.000Z',
    lastScrapeRun: '2026-12-04T10:15:00.000Z',
    totalPosts: 7,
    recentCount: 4,
  }

  it('SWR: returning visitor with stale cache renders immediately and delta-updates via onFresher without downloading posts.min.json', async () => {
    const { fetchPublicData } = await loadStorage()
    const baseCompact = makeCompact(['1', '2', '3', '4', '5'])
    const prefixHash = hashCompactPrefix(baseCompact.posts, 3)
    localStorage.setItem(CACHE_KEY, JSON.stringify({
      ts: Date.now() - 10 * MIN,
      compact: baseCompact,
      meta: BASE,
      source: 'cached',
    }))

    const { fetchSpy, log } = slowFetch((href) => {
      const raw = isRaw(href)
      if (isMeta(href)) return { delay: raw ? 300 : 50, body: raw ? AHEAD : BASE }
      if (isRecent(href)) return { delay: 150, body: makeRecent(['4', '5', '6', '7'], { totalPosts: 7, baseTs: 1030, prefixHash }) }
      return { delay: 5000, body: makeCompact(['1', '2', '3', '4', '5', '6', '7']) }
    })
    vi.stubGlobal('fetch', fetchSpy)
    const onFresher = vi.fn()

    const { outcome, elapsed } = await settle(fetchPublicData({ onFresher, staleWhileRevalidate: true }))
    expect(outcome.ok).toBe(true)
    expect(elapsed).toBeLessThan(50)
    expect(outcome.value.posts.map((p) => p.id)).toEqual(['1', '2', '3', '4', '5'])
    expect(onFresher).not.toHaveBeenCalled()

    await vi.advanceTimersByTimeAsync(2500)

    expect(onFresher).toHaveBeenCalledTimes(1)
    expect(onFresher.mock.calls[0][0].posts.map((p) => p.id)).toEqual(['1', '2', '3', '4', '5', '6', '7'])
    expect(log.some((e) => isHeavy(e.href))).toBe(false)
    expect(log.some((e) => isRecent(e.href) && isRaw(e.href))).toBe(true)
  })

  it('SWR: no-change leaves onFresher uncalled; heartbeat-only delivers heartbeat; offline returns stale cache without unhandled rejection', async () => {
    // 1. No change
    {
      const { fetchPublicData } = await loadStorage()
      localStorage.setItem(CACHE_KEY, JSON.stringify({ ts: Date.now() - 10 * MIN, compact: makeCompact(['1', '2']), meta: BASE, source: 'cached' }))
      const { fetchSpy, log } = slowFetch((href) => (isMeta(href) ? { delay: 20, body: BASE } : { status: 500 }))
      vi.stubGlobal('fetch', fetchSpy)
      const onFresher = vi.fn()
      const { outcome } = await settle(fetchPublicData({ onFresher, staleWhileRevalidate: true }))
      expect(outcome.ok).toBe(true)
      await vi.advanceTimersByTimeAsync(2000)
      expect(onFresher).not.toHaveBeenCalled()
      expect(log.some((e) => isHeavy(e.href) || isRecent(e.href))).toBe(false)
    }

    // 2. Heartbeat-only advance
    {
      const { fetchPublicData } = await loadStorage()
      localStorage.setItem(CACHE_KEY, JSON.stringify({ ts: Date.now() - 10 * MIN, compact: makeCompact(['1', '2']), meta: BASE, source: 'cached' }))
      const beat = { ...BASE, lastScrapeRun: '2026-12-04T10:30:00.000Z' }
      const { fetchSpy } = slowFetch((href) => (isMeta(href) ? { delay: 20, body: isRaw(href) ? beat : BASE } : { status: 500 }))
      vi.stubGlobal('fetch', fetchSpy)
      const onFresher = vi.fn()
      await settle(fetchPublicData({ onFresher, staleWhileRevalidate: true }))
      await vi.advanceTimersByTimeAsync(2000)
      expect(onFresher).toHaveBeenCalledTimes(1)
      expect(onFresher.mock.calls[0][0].meta.lastScrapeRun).toBe(beat.lastScrapeRun)
    }

    // 3. Offline (all sources fail)
    {
      const { fetchPublicData } = await loadStorage()
      localStorage.setItem(CACHE_KEY, JSON.stringify({ ts: Date.now() - 10 * MIN, compact: makeCompact(['1', '2']), meta: BASE, source: 'cached' }))
      const { fetchSpy } = slowFetch(() => ({ delay: 20, fail: true }))
      vi.stubGlobal('fetch', fetchSpy)
      const onFresher = vi.fn()
      const { outcome } = await settle(fetchPublicData({ onFresher, staleWhileRevalidate: true }))
      expect(outcome.ok).toBe(true)
      expect(outcome.value.posts.map((p) => p.id)).toEqual(['1', '2'])
      await vi.advanceTimersByTimeAsync(2000)
      expect(onFresher).not.toHaveBeenCalled()
    }
  })

  it('SWR: falls back to full raw posts.min.json when raw posts.recent.json returns 404', async () => {
    const { fetchPublicData } = await loadStorage()
    localStorage.setItem(CACHE_KEY, JSON.stringify({
      ts: Date.now() - 10 * MIN,
      compact: makeCompact(['1', '2', '3', '4', '5']),
      meta: BASE,
      source: 'cached',
    }))
    const { fetchSpy, log } = slowFetch((href) => {
      const raw = isRaw(href)
      if (isMeta(href)) return { delay: 20, body: raw ? AHEAD : BASE }
      if (isRecent(href)) return { delay: 20, status: 404 }
      return { delay: 100, body: makeCompact(['1', '2', '3', '4', '5', '6', '7']) }
    })
    vi.stubGlobal('fetch', fetchSpy)
    const onFresher = vi.fn()

    await settle(fetchPublicData({ onFresher, staleWhileRevalidate: true }))
    await vi.advanceTimersByTimeAsync(2500)

    expect(onFresher).toHaveBeenCalledTimes(1)
    expect(onFresher.mock.calls[0][0].posts).toHaveLength(7)
    expect(log.some((e) => isHeavy(e.href) && isRaw(e.href))).toBe(true)
  })

  it('progressive cold load: keeps topPosts separate from posts and hydrates full archive + raw delta without raw posts.min.json', async () => {
    const { fetchPublicData } = await loadStorage()
    const baseCompact = makeCompact(['1', '2', '3', '4', '5'])
    const prefixHash = hashCompactPrefix(baseCompact.posts, 3)
    const oldTop = [{ i: '1', a: 0, t: 1000, l: 999, x: 'viral old post', v: 0, g: 0 }]
    const { fetchSpy, log } = slowFetch((href) => {
      const raw = isRaw(href)
      if (isMeta(href)) return { delay: raw ? 200 : 20, body: raw ? AHEAD : BASE }
      if (isRecent(href)) {
        return raw
          ? { delay: 120, body: makeRecent(['4', '5', '6', '7'], { totalPosts: 7, totalAuthors: 99, baseTs: 1030, prefixHash }) }
          : { delay: 30, body: makeRecent(['3', '4', '5'], { totalPosts: 5, totalAuthors: 95, baseTs: 1020, topPosts: oldTop }) }
      }
      if (isHeavy(href)) {
        return raw
          ? { delay: 10_000, body: makeCompact(['1', '2', '3', '4', '5', '6', '7']) }
          : { delay: 400, body: baseCompact }
      }
      return { status: 404 }
    })
    vi.stubGlobal('fetch', fetchSpy)
    const onFresher = vi.fn()

    const { outcome, elapsed } = await settle(fetchPublicData({ onFresher, progressive: true }))

    expect(outcome.ok).toBe(true)
    expect(elapsed).toBeLessThan(100)
    expect(outcome.value.partial).toBe(true)
    expect(outcome.value.totalAuthors).toBe(95)
    // Chronological posts stay clean (no old topPosts spliced in!)
    expect(outcome.value.posts.map((p) => p.id)).toEqual(['3', '4', '5'])
    expect(outcome.value.topPosts.map((p) => p.id)).toEqual(['1'])
    expect(onFresher).not.toHaveBeenCalled()

    await vi.advanceTimersByTimeAsync(2000)

    expect(onFresher).toHaveBeenCalledTimes(1)
    const hydrated = onFresher.mock.calls[0][0]
    expect(hydrated.partial).toBeFalsy()
    expect(hydrated.posts.map((p) => p.id)).toEqual(['1', '2', '3', '4', '5', '6', '7'])
    expect(hydrated.meta.totalPosts).toBe(7)
    expect(log.some((e) => isHeavy(e.href) && !isRaw(e.href))).toBe(true)
    expect(log.some((e) => isHeavy(e.href) && isRaw(e.href))).toBe(false)
  })

  it('progressive cold load: when raw lacks recentCount, delivers same-origin full archive first and then raw full archive', async () => {
    const { fetchPublicData } = await loadStorage()
    const aheadNoRecent = { ...AHEAD, recentCount: undefined }
    const { fetchSpy } = slowFetch((href) => {
      const raw = isRaw(href)
      if (isMeta(href)) return { delay: raw ? 150 : 20, body: raw ? aheadNoRecent : BASE }
      if (isRecent(href)) return { delay: 25, body: makeRecent(['3', '4', '5'], { totalPosts: 5, baseTs: 1020 }) }
      if (isHeavy(href)) {
        return raw
          ? { delay: 2000, body: makeCompact(['1', '2', '3', '4', '5', '6', '7']) }
          : { delay: 200, body: makeCompact(['1', '2', '3', '4', '5']) }
      }
      return { status: 404 }
    })
    vi.stubGlobal('fetch', fetchSpy)
    const onFresher = vi.fn()

    const { outcome } = await settle(fetchPublicData({ onFresher, progressive: true }))
    expect(outcome.value.partial).toBe(true)

    await vi.advanceTimersByTimeAsync(500)
    expect(onFresher).toHaveBeenCalledTimes(1)
    expect(onFresher.mock.calls[0][0].posts).toHaveLength(5)

    await vi.advanceTimersByTimeAsync(3000)
    expect(onFresher).toHaveBeenCalledTimes(2)
    expect(onFresher.mock.calls[1][0].posts).toHaveLength(7)
  })

  it('progressive cold load: still notifies full archive even if another tab populated localStorage first', async () => {
    const { fetchPublicData } = await loadStorage()
    const fullCompact = makeCompact(['1', '2', '3', '4', '5'])
    const { fetchSpy } = slowFetch((href) => {
      const raw = isRaw(href)
      if (isMeta(href)) return { delay: 20, body: BASE }
      if (isRecent(href)) return { delay: 20, body: makeRecent(['3', '4', '5'], { totalPosts: 5, baseTs: 1020 }) }
      if (isHeavy(href) && !raw) {
        // Simulate Tab B writing the exact same full archive into localStorage before Tab A finishes
        localStorage.setItem(CACHE_KEY, JSON.stringify({ ts: Date.now(), compact: fullCompact, meta: BASE, source: 'tab-b' }))
        return { delay: 200, body: fullCompact }
      }
      return { status: 404 }
    })
    vi.stubGlobal('fetch', fetchSpy)
    const onFresher = vi.fn()

    const { outcome } = await settle(fetchPublicData({ onFresher, progressive: true }))
    expect(outcome.value.partial).toBe(true)

    await vi.advanceTimersByTimeAsync(2000)
    expect(onFresher).toHaveBeenCalledTimes(1)
    expect(onFresher.mock.calls[0][0].partial).toBeFalsy()
    expect(onFresher.mock.calls[0][0].posts).toHaveLength(5)
  })

  it('progressive cold load: fails over to raw quickly when same-origin hangs', async () => {
    const { fetchPublicData } = await loadStorage()
    const { fetchSpy } = slowFetch((href) => {
      if (!isRaw(href)) return { hang: true }
      if (isMeta(href)) return { delay: 50, body: { ...AHEAD, recentCount: undefined } }
      return { delay: 100, body: makeCompact(['1', '2', '3', '4', '5', '6', '7']) }
    })
    vi.stubGlobal('fetch', fetchSpy)
    const onFresher = vi.fn()

    const { outcome, elapsed } = await settle(fetchPublicData({ onFresher, progressive: true }))
    expect(outcome.ok).toBe(true)
    expect(outcome.value.posts).toHaveLength(7)
    // BOOTSTRAP_TIMEOUT_MS (2500ms) + raw download (100ms), far below the old 13s sequential timeout
    expect(elapsed).toBeLessThan(3500)
  })

  it('cold load with onFresher (no recentCount) does not wait 1400ms settle window once raw meta is known', async () => {
    const { fetchPublicData } = await loadStorage()
    const baseNoRecent = { ...BASE, recentCount: undefined }
    const aheadNoRecent = { ...AHEAD, recentCount: undefined }
    const { fetchSpy } = slowFetch((href) => {
      const raw = isRaw(href)
      if (isMeta(href)) return { delay: raw ? 180 : 30, body: raw ? aheadNoRecent : baseNoRecent }
      if (raw) return { delay: 5000, body: makeCompact(['1', '2', '3', '4', '5', '6', '7']) }
      return { delay: 100, body: makeCompact(['1', '2', '3', '4', '5']) }
    })
    vi.stubGlobal('fetch', fetchSpy)
    const onFresher = vi.fn()

    const { outcome, elapsed } = await settle(fetchPublicData({ onFresher }))
    expect(outcome.ok).toBe(true)
    expect(elapsed).toBeLessThan(500)
    expect(outcome.value.posts.map((p) => p.id)).toEqual(['1', '2', '3', '4', '5'])

    await vi.advanceTimersByTimeAsync(6000)
    expect(onFresher).toHaveBeenCalledTimes(1)
    expect(onFresher.mock.calls[0][0].posts).toHaveLength(7)
  })
})

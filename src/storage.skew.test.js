import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { CACHE_KEY } from './cacheConfig.js'
import { hashCompactPrefix } from '../scripts/lib/compact-posts.mjs'

// meta.json and the posts files are separate objects on the CDN.
// raw.githubusercontent.com caches each of them for 300 s on its own, so right
// after a scraper commit a reader can receive the new meta.json together with
// the old posts files (or the other way round). The loader used to store such
// a pair as current: later polls saw "raw meta == cached meta" and never asked
// for the posts again, so the newest post stayed missing (while the header
// already showed the new totals) until the next structural change.

const MIN = 60 * 1000

function makeCompact(ids) {
  return {
    avatars: ['/img/a.png'],
    authors: ['Romeopro', 'Other'],
    regData: ['2020'],
    posts: ids.map((id, idx) => ({
      i: String(id),
      a: idx % 2,
      t: 1000 + idx * 10,
      l: idx + 1,
      x: `post ${id}`,
      v: 0,
      g: 0,
    })),
  }
}

// posts.recent.json exactly as the scraper would derive it from an archive
// (the generation stamp, when the archive has one, is copied from it).
function recentOf(compact, tail = 3) {
  const start = compact.posts.length - tail
  return {
    version: 1,
    totalPosts: compact.posts.length,
    totalAuthors: 2,
    tailStartId: compact.posts[start].i,
    prefixHash: hashCompactPrefix(compact.posts, start),
    ...(compact.postsChangedAt ? { postsChangedAt: compact.postsChangedAt } : {}),
    avatars: compact.avatars,
    authors: compact.authors,
    regData: compact.regData,
    posts: compact.posts.slice(start),
    topPosts: [],
  }
}

const OLD = {
  lastUpdated: '2026-12-04T10:00:00.000Z',
  postsChangedAt: '2026-12-04T10:00:00.000Z',
  lastScrapeRun: '2026-12-04T10:00:00.000Z',
  totalPosts: 5,
  totalTournaments: 100,
  bankroll: 50000,
  brHistory: [],
  recentCount: 3,
}
const NEW = {
  ...OLD,
  lastUpdated: '2026-12-04T10:15:00.000Z',
  postsChangedAt: '2026-12-04T10:15:00.000Z',
  lastScrapeRun: '2026-12-04T10:15:00.000Z',
  totalPosts: 6,
}

const isRaw = (href) => href.includes('raw.githubusercontent.com')
const isMeta = (href) => href.endsWith('/meta.json')
const isRecent = (href) => href.endsWith('/posts.recent.json')
const isHeavy = (href) => href.endsWith('/posts.min.json')

async function loadStorage() {
  vi.resetModules()
  vi.stubEnv('MODE', 'production')
  return import('./storage.js')
}

// `sources()` is read on every request, so a test can change what an origin
// serves between polls. A missing file answers 404, a missing origin 500.
function routedFetch(sources) {
  const log = []
  const fetchSpy = vi.fn((url, init) => {
    const href = String(url)
    log.push(href)
    const files = sources()[isRaw(href) ? 'raw' : 'same']
    const body = !files ? null
      : isMeta(href) ? files.meta
        : isRecent(href) ? files.recent
          : isHeavy(href) ? files.min
            : null
    return new Promise((resolve, reject) => {
      init?.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')))
      setTimeout(() => {
        if (body == null) resolve({ ok: false, status: files ? 404 : 500, statusText: 'err', json: async () => ({}) })
        else resolve({ ok: true, status: 200, json: async () => JSON.parse(JSON.stringify(body)) })
      }, 20)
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
  return outcome
}

// One 2-minute poll of the hook: not the initial load, so no SWR/progressive.
async function poll(fetchPublicData, onFresher = () => {}) {
  const outcome = await settle(fetchPublicData({ onFresher }))
  expect(outcome?.ok).toBe(true)
  return outcome.value
}

function seedCache(compact, meta) {
  localStorage.setItem(CACHE_KEY, JSON.stringify({
    ts: Date.now() - 10 * MIN,
    compact,
    meta,
    source: 'cached',
  }))
}

const ids = (payload) => payload.posts.map((post) => post.id)

// Every case runs twice: on files as they were before the scraper stamped
// them (the loader can only compare post counts), and on files that carry the
// generation stamp, i.e. the meta.postsChangedAt of the scraper run that wrote
// them, at the top level of posts.min.json and posts.recent.json.
describe.each([
  ['files without a generation stamp', false],
  ['files stamped with the generation of their scraper run', true],
])('meta.json and posts files from two different commits (CDN skew): %s', (_label, stamped) => {
  // The archive of the scraper run that wrote `meta`.
  const archiveOf = (meta, compact) => (stamped ? { postsChangedAt: meta.postsChangedAt, ...compact } : compact)
  const OLD_MIN = archiveOf(OLD, makeCompact(['1', '2', '3', '4', '5']))
  const NEW_MIN = archiveOf(NEW, makeCompact(['1', '2', '3', '4', '5', '6']))
  const OLD_FILES = { meta: OLD, recent: recentOf(OLD_MIN), min: OLD_MIN }
  const NEW_FILES = { meta: NEW, recent: recentOf(NEW_MIN), min: NEW_MIN }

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

  it('poll: new meta with old posts files is repaired from the small delta once the CDN converges', async () => {
    const { fetchPublicData } = await loadStorage()
    seedCache(OLD_MIN, OLD)
    let raw = { meta: NEW, recent: recentOf(OLD_MIN), min: OLD_MIN }
    const { fetchSpy, log } = routedFetch(() => ({ same: OLD_FILES, raw }))
    vi.stubGlobal('fetch', fetchSpy)

    const first = await poll(fetchPublicData)
    expect(ids(first)).toEqual(['1', '2', '3', '4', '5'])

    raw = NEW_FILES
    await vi.advanceTimersByTimeAsync(2 * MIN)
    log.length = 0
    const second = await poll(fetchPublicData)

    expect(ids(second)).toEqual(['1', '2', '3', '4', '5', '6'])
    expect(second.meta.totalPosts).toBe(6)
    expect(log.some(isHeavy)).toBe(false)

    // Settled: the next poll is a pure meta probe again.
    await vi.advanceTimersByTimeAsync(2 * MIN)
    log.length = 0
    const third = await poll(fetchPublicData)
    expect(ids(third)).toEqual(['1', '2', '3', '4', '5', '6'])
    expect(log.every(isMeta)).toBe(true)
  })

  it('poll: repaired through onFresher for a returning visitor (stale-while-revalidate)', async () => {
    const { fetchPublicData } = await loadStorage()
    seedCache(OLD_MIN, OLD)
    let raw = { meta: NEW, recent: recentOf(OLD_MIN), min: OLD_MIN }
    const { fetchSpy } = routedFetch(() => ({ same: OLD_FILES, raw }))
    vi.stubGlobal('fetch', fetchSpy)

    await poll(fetchPublicData)
    raw = NEW_FILES
    await vi.advanceTimersByTimeAsync(2 * MIN)

    const onFresher = vi.fn()
    const outcome = await settle(fetchPublicData({ onFresher, staleWhileRevalidate: true }))
    expect(outcome.ok).toBe(true)
    await vi.advanceTimersByTimeAsync(2000)

    expect(onFresher).toHaveBeenCalledTimes(1)
    expect(ids(onFresher.mock.calls[0][0])).toEqual(['1', '2', '3', '4', '5', '6'])
  })

  it('poll: with no usable delta the archive is asked again only after the CDN cache window, and once', async () => {
    const { fetchPublicData } = await loadStorage()
    seedCache(OLD_MIN, OLD)
    let raw = { meta: NEW, recent: null, min: OLD_MIN }
    const { fetchSpy, log } = routedFetch(() => ({ same: OLD_FILES, raw }))
    vi.stubGlobal('fetch', fetchSpy)

    await poll(fetchPublicData)
    // The archive converges at once, but posts.recent.json stays unavailable.
    raw = { meta: NEW, recent: null, min: NEW_MIN }
    log.length = 0

    await vi.advanceTimersByTimeAsync(2 * MIN)
    expect(ids(await poll(fetchPublicData))).toEqual(['1', '2', '3', '4', '5'])
    await vi.advanceTimersByTimeAsync(2 * MIN)
    expect(ids(await poll(fetchPublicData))).toEqual(['1', '2', '3', '4', '5'])
    expect(log.some(isHeavy)).toBe(false)

    await vi.advanceTimersByTimeAsync(2 * MIN)
    const healed = await poll(fetchPublicData)
    expect(ids(healed)).toEqual(['1', '2', '3', '4', '5', '6'])
    expect(log.filter(isHeavy)).toHaveLength(1)

    await vi.advanceTimersByTimeAsync(2 * MIN)
    log.length = 0
    await poll(fetchPublicData)
    expect(log.every(isMeta)).toBe(true)
  })

  it('poll: a mismatch that never goes away costs one archive retry and then stops', async () => {
    const { fetchPublicData } = await loadStorage()
    seedCache(OLD_MIN, OLD)
    const raw = { meta: NEW, recent: null, min: OLD_MIN }
    const { fetchSpy, log } = routedFetch(() => ({ same: OLD_FILES, raw }))
    vi.stubGlobal('fetch', fetchSpy)

    await poll(fetchPublicData)
    log.length = 0

    let last = null
    for (let k = 0; k < 20; k++) {
      await vi.advanceTimersByTimeAsync(2 * MIN)
      last = await poll(fetchPublicData)
    }
    expect(ids(last)).toEqual(['1', '2', '3', '4', '5'])
    expect(log.filter(isHeavy).length).toBeLessThanOrEqual(1)

    // 40 minutes later the loader has given up: metas only.
    log.length = 0
    await vi.advanceTimersByTimeAsync(2 * MIN)
    await poll(fetchPublicData)
    expect(log.every(isMeta)).toBe(true)
  })

  it('cold load: a skewed first download is repaired by the next poll', async () => {
    const { fetchPublicData } = await loadStorage()
    let raw = { meta: NEW, recent: recentOf(OLD_MIN), min: OLD_MIN }
    const { fetchSpy, log } = routedFetch(() => ({ same: null, raw }))
    vi.stubGlobal('fetch', fetchSpy)

    const first = await poll(fetchPublicData)
    expect(ids(first)).toEqual(['1', '2', '3', '4', '5'])

    raw = NEW_FILES
    await vi.advanceTimersByTimeAsync(2 * MIN)
    log.length = 0
    const second = await poll(fetchPublicData)
    expect(ids(second)).toEqual(['1', '2', '3', '4', '5', '6'])
    expect(second.meta.totalPosts).toBe(6)
    expect(log.some(isHeavy)).toBe(false)
  })

  it('progressive cold load: a skewed raw archive taken during background hydration is repaired by the next poll', async () => {
    const { fetchPublicData } = await loadStorage()
    let raw = { meta: NEW, recent: recentOf(OLD_MIN), min: OLD_MIN }
    const { fetchSpy, log } = routedFetch(() => ({ same: OLD_FILES, raw }))
    vi.stubGlobal('fetch', fetchSpy)
    const onFresher = vi.fn()

    const outcome = await settle(fetchPublicData({ onFresher, progressive: true }))
    expect(outcome.value.partial).toBe(true)
    await vi.advanceTimersByTimeAsync(3000)
    expect(onFresher).toHaveBeenCalled()
    expect(ids(onFresher.mock.calls.at(-1)[0])).toEqual(['1', '2', '3', '4', '5'])

    raw = NEW_FILES
    await vi.advanceTimersByTimeAsync(2 * MIN)
    log.length = 0
    const next = await poll(fetchPublicData)
    expect(ids(next)).toEqual(['1', '2', '3', '4', '5', '6'])
    expect(next.meta.totalPosts).toBe(6)
    expect(log.some(isHeavy)).toBe(false)
  })

  it('the other direction (old meta and old delta, new archive) keeps the newer posts and converges through the normal path', async () => {
    const { fetchPublicData } = await loadStorage()
    // The archive is already the new one; meta.json and posts.recent.json on
    // the same edge are still the old, mutually consistent pair. Merging that
    // delta would "repair" the record by dropping the newest post.
    let raw = { meta: OLD, recent: recentOf(OLD_MIN), min: NEW_MIN }
    const { fetchSpy, log } = routedFetch(() => ({ same: null, raw }))
    vi.stubGlobal('fetch', fetchSpy)

    const first = await poll(fetchPublicData)
    expect(ids(first)).toEqual(['1', '2', '3', '4', '5', '6'])

    // Still unconverged: the posts must not go back, and nothing but the
    // metas may be requested (three polls take it past the CDN window).
    log.length = 0
    for (let k = 0; k < 3; k++) {
      await vi.advanceTimersByTimeAsync(2 * MIN)
      expect(ids(await poll(fetchPublicData))).toEqual(['1', '2', '3', '4', '5', '6'])
    }
    expect(log.every(isMeta)).toBe(true)

    raw = NEW_FILES
    await vi.advanceTimersByTimeAsync(2 * MIN)
    log.length = 0
    const converged = await poll(fetchPublicData)
    expect(ids(converged)).toEqual(['1', '2', '3', '4', '5', '6'])
    expect(converged.meta.totalPosts).toBe(6)
    expect(log.some(isHeavy)).toBe(false)

    await vi.advanceTimersByTimeAsync(2 * MIN)
    log.length = 0
    await poll(fetchPublicData)
    expect(log.every(isMeta)).toBe(true)
  })

  it('a pruned post is not brought back: old meta and old delta with the newer, shorter archive', async () => {
    const { fetchPublicData } = await loadStorage()
    // Post 3 was removed. The archive on the edge is already the new one
    // (4 posts); meta.json and posts.recent.json are still the old pair that
    // counts 5. The archive is shorter than the meta says, so the record is
    // marked, but the cached side is the NEWER one here: merging the old
    // delta (it applies cleanly, post 3 sits inside its tail) would bring the
    // removed post back until the meta catches up.
    const PRUNED_MIN = archiveOf(NEW, { ...makeCompact([]), posts: OLD_MIN.posts.filter((post) => post.i !== '3') })
    const oldMeta = { ...OLD, recentCount: 4 }
    const prunedMeta = { ...NEW, totalPosts: 4, recentCount: 3 }
    let raw = { meta: oldMeta, recent: recentOf(OLD_MIN, 4), min: PRUNED_MIN }
    const { fetchSpy } = routedFetch(() => ({ same: null, raw }))
    vi.stubGlobal('fetch', fetchSpy)

    const first = await poll(fetchPublicData)
    expect(ids(first)).toEqual(['1', '2', '4', '5'])

    for (let k = 0; k < 4; k++) {
      await vi.advanceTimersByTimeAsync(2 * MIN)
      expect(ids(await poll(fetchPublicData))).toEqual(['1', '2', '4', '5'])
    }

    raw = { meta: prunedMeta, recent: recentOf(PRUNED_MIN), min: PRUNED_MIN }
    await vi.advanceTimersByTimeAsync(2 * MIN)
    const converged = await poll(fetchPublicData)
    expect(ids(converged)).toEqual(['1', '2', '4', '5'])
    expect(converged.meta.totalPosts).toBe(4)
  })

  // The 30 minutes used to run from the moment the record was written, so a tab hidden or closed right after a
  // skewed poll came back past the limit and never tried at all.
  it('a record left alone for longer than the give-up time is still repaired when the reader returns', async () => {
    const files = { same: NEW_FILES, raw: NEW_FILES }
    const { fetchSpy, log } = routedFetch(() => files)
    vi.stubGlobal('fetch', fetchSpy)
    const { fetchPublicData } = await loadStorage()
    localStorage.setItem(CACHE_KEY, JSON.stringify({
      ts: Date.now() - 45 * MIN, compact: OLD_MIN, meta: NEW, source: 'cached', skewedAt: Date.now() - 45 * MIN,
    }))
    const payload = await poll(fetchPublicData)
    expect(ids(payload)).toEqual(['1', '2', '3', '4', '5', '6'])
    expect(log.filter(isHeavy)).toHaveLength(0)
  })

  it('an old record whose sources are still out of step never costs the full archive', async () => {
    const { fetchSpy, log } = routedFetch(() => ({ same: null, raw: { meta: NEW, recent: recentOf(OLD_MIN), min: OLD_MIN } }))
    vi.stubGlobal('fetch', fetchSpy)
    for (let load = 0; load < 3; load++) { // three page loads
      const { fetchPublicData } = await loadStorage()
      localStorage.setItem(CACHE_KEY, JSON.stringify({
        ts: Date.now() - 45 * MIN, compact: OLD_MIN, meta: NEW, source: 'cached', skewedAt: Date.now() - 45 * MIN,
      }))
      const payload = await poll(fetchPublicData)
      expect(ids(payload)).toEqual(['1', '2', '3', '4', '5'])
    }
    expect(log.filter(isRecent).length).toBeGreaterThan(0)
    expect(log.filter(isHeavy)).toHaveLength(0)
  })

  it('a cache record that was not written from a skewed download is never "repaired" (legacy records, fixtures)', async () => {
    const { fetchPublicData } = await loadStorage()
    // Count differs from meta.totalPosts, but nothing marks it as skewed.
    seedCache(archiveOf(NEW, makeCompact(['1', '2'])), OLD)
    const { fetchSpy, log } = routedFetch(() => ({ same: OLD_FILES, raw: OLD_FILES }))
    vi.stubGlobal('fetch', fetchSpy)

    const payload = await poll(fetchPublicData)
    expect(ids(payload)).toEqual(['1', '2'])
    expect(log.every(isMeta)).toBe(true)
  })
})

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { CACHE_KEY } from './cacheConfig.js'
import { buildCompactPosts, buildRecentFromCompact, hashCompactPrefix } from '../scripts/lib/compact-posts.mjs'

// The scraper stamps posts.min.json and posts.recent.json with the
// meta.postsChangedAt of the run that wrote them (the "generation"). The
// three files are cached by the CDN one by one, so a reader can receive files
// of different generations. With the stamp the loader knows exactly whether an
// archive belongs to a meta, and which of the two is the newer one; comparing
// post counts (storage.skew.test.js) cannot tell
//   - "a new post arrived" from "the newest post was removed",
//   - an older consistent pair from a newer one,
//   - an older archive that is LONGER than the new meta counts,
//   - two generations with the same number of posts.

const MIN = 60 * 1000
const T0 = Date.parse('2026-12-04T10:00:00.000Z')
const iso = (ms) => new Date(ms).toISOString()

// One post as the archive stores it. Every field depends on the id only, so
// removing a post leaves the others exactly as they were.
function compactPost(id, likes) {
  const n = Number(id)
  return { i: String(id), a: n % 2, t: 1000 + n * 10, l: likes ?? n, x: `post ${id}`, v: 0, g: 0 }
}

// The three data files of one scraper run. `ord` orders the runs in time: run
// k changed the posts 15 minutes after run k - 1. `structural: false` is a run
// that changed posts without changing the totals the header shows (likes).
function commit(ids, ord, { tail = 3, likes = {}, structural = true, stamped = true, updatedOrd = null } = {}) {
  const changedAt = iso(T0 + ord * 15 * MIN)
  const min = {
    ...(stamped ? { postsChangedAt: changedAt } : {}),
    avatars: ['/img/a.png'],
    authors: ['Romeopro', 'Other'],
    regData: ['2020'],
    posts: ids.map((id) => compactPost(id, likes[id])),
  }
  const start = min.posts.length - tail
  const recent = {
    version: 1,
    totalPosts: min.posts.length,
    totalAuthors: 2,
    tailStartId: min.posts[start].i,
    prefixHash: hashCompactPrefix(min.posts, start),
    ...(stamped ? { postsChangedAt: changedAt } : {}),
    avatars: min.avatars,
    authors: min.authors,
    regData: min.regData,
    posts: min.posts.slice(start),
    topPosts: [],
  }
  const meta = {
    lastUpdated: iso(T0 + (updatedOrd ?? (structural ? ord : 0)) * 15 * MIN),
    postsChangedAt: changedAt,
    lastScrapeRun: changedAt,
    totalPosts: ids.length,
    totalTournaments: 100,
    bankroll: 50000,
    brHistory: [],
    recentCount: tail,
  }
  return { meta, recent, min }
}

// What one origin serves when its three files come from different runs.
const mix = (metaOf, recentOf, archiveOf) => ({
  meta: metaOf.meta,
  recent: recentOf ? recentOf.recent : null,
  min: archiveOf ? archiveOf.min : null,
})

const isRaw = (href) => href.includes('raw.githubusercontent.com')
const isMeta = (href) => href.endsWith('/meta.json')
const isRecent = (href) => href.endsWith('/posts.recent.json')
const isHeavy = (href) => href.endsWith('/posts.min.json')
const short = (href) => `${isRaw(href) ? 'raw' : 'same'}:${href.split('/').pop()}`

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
async function poll(fetchPublicData) {
  const outcome = await settle(fetchPublicData({ onFresher: () => {} }))
  expect(outcome?.ok).toBe(true)
  return outcome.value
}

// The part of IndexedDB the loader uses: one store, put and get by key.
function fakeIndexedDb() {
  const store = new Map()
  const db = {
    objectStoreNames: { contains: () => true },
    createObjectStore() {},
    transaction() {
      const tx = { oncomplete: null }
      tx.objectStore = () => ({
        put(value, key) {
          store.set(key, structuredClone(value))
          queueMicrotask(() => tx.oncomplete?.())
          return {}
        },
        get(key) {
          const req = { result: undefined, onsuccess: null, onerror: null }
          queueMicrotask(() => {
            req.result = store.has(key) ? structuredClone(store.get(key)) : undefined
            req.onsuccess?.()
          })
          return req
        },
      })
      return tx
    },
  }
  const indexedDB = {
    open() {
      const req = { result: db }
      queueMicrotask(() => { req.onupgradeneeded?.(); req.onsuccess?.() })
      return req
    },
  }
  return { store, indexedDB }
}

const ids = (payload) => payload.posts.map((post) => post.id)
const likes = (payload) => payload.posts.map((post) => post.likes)
const storedRecord = () => JSON.parse(localStorage.getItem(CACHE_KEY))

// A reader's session against one raw origin (same-origin answers 500 unless a
// test sets it): the first call is the cold load, `next` is one later poll.
async function session(initial) {
  const { fetchPublicData, mergeRecentIntoCompact } = await loadStorage()
  let sources = { same: null, ...initial }
  const { fetchSpy, log } = routedFetch(() => sources)
  vi.stubGlobal('fetch', fetchSpy)
  const first = await poll(fetchPublicData)
  return {
    first,
    log,
    mergeRecentIntoCompact,
    serve(patch) { sources = { ...sources, ...patch } },
    // Waits, then polls once. The request log holds this poll only.
    async next(afterMinutes = 2) {
      await vi.advanceTimersByTimeAsync(afterMinutes * MIN)
      log.length = 0
      return poll(fetchPublicData)
    },
  }
}

describe('generation stamp on posts.min.json and posts.recent.json', () => {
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

  describe('a removed newest post (newer archive, older meta.json and posts.recent.json)', () => {
    // Post 5 was removed. The edge already serves the new archive; meta.json
    // and posts.recent.json are still the older, mutually consistent pair. By
    // counts this is the same picture as "post 5 has just arrived".
    const OLD = commit(['1', '2', '3', '4', '5'], 1)
    const NEW = commit(['1', '2', '3', '4'], 2)

    it('is not brought back while the meta is behind, and the record converges when the meta arrives', async () => {
      const reader = await session({ raw: mix(OLD, OLD, NEW) })
      expect(ids(reader.first)).toEqual(['1', '2', '3', '4'])

      // Three polls take it past the CDN window and the full-archive retry.
      for (let k = 0; k < 3; k++) {
        expect(ids(await reader.next())).toEqual(['1', '2', '3', '4'])
      }

      reader.serve({ raw: NEW })
      const converged = await reader.next()
      expect(ids(converged)).toEqual(['1', '2', '3', '4'])
      expect(converged.meta.totalPosts).toBe(4)
      expect(reader.log.some(isHeavy)).toBe(false)

      await reader.next()
      expect(reader.log.every(isMeta)).toBe(true)
    })

    it('costs nothing but the meta probes while the meta is behind', async () => {
      const reader = await session({ raw: mix(OLD, OLD, NEW) })
      const asked = []
      for (let k = 0; k < 6; k++) {
        await reader.next()
        asked.push(...reader.log)
      }
      expect(asked.filter((href) => !isMeta(href)).map(short)).toEqual([])
    })
  })

  describe('the one full-archive retry', () => {
    // Post 3 was removed. The reader holds the newer archive with the older
    // meta; the older delta is refused. After the CDN window the full archive
    // is asked once, and what answers is an older pair that is consistent in
    // itself.
    const OLD = commit(['1', '2', '3', '4', '5'], 1, { tail: 4 })
    const NEW = commit(['1', '2', '4', '5'], 2)

    it('does not take an older consistent pair from the same edge (the edge went back)', async () => {
      const reader = await session({ raw: mix(OLD, OLD, NEW) })
      expect(ids(reader.first)).toEqual(['1', '2', '4', '5'])
      expect(ids(await reader.next())).toEqual(['1', '2', '4', '5'])

      reader.serve({ raw: OLD })
      expect(ids(await reader.next(4))).toEqual(['1', '2', '4', '5'])
      expect(ids(await reader.next())).toEqual(['1', '2', '4', '5'])

      reader.serve({ raw: NEW })
      const converged = await reader.next()
      expect(ids(converged)).toEqual(['1', '2', '4', '5'])
      expect(converged.meta.totalPosts).toBe(4)
    })

    it('does not take an older consistent pair from same-origin (its meta equals the cached one)', async () => {
      const reader = await session({ raw: mix(OLD, OLD, NEW) })
      expect(ids(await reader.next())).toEqual(['1', '2', '4', '5'])

      reader.serve({ same: OLD })
      expect(ids(await reader.next(4))).toEqual(['1', '2', '4', '5'])
      expect(reader.log.filter((href) => !isMeta(href)).map(short)).toEqual([])
      expect(ids(await reader.next())).toEqual(['1', '2', '4', '5'])

      reader.serve({ raw: NEW })
      const converged = await reader.next()
      expect(ids(converged)).toEqual(['1', '2', '4', '5'])
      expect(converged.meta.totalPosts).toBe(4)
    })
  })

  describe('a new meta.json with an older archive that is LONGER than the meta counts', () => {
    it('removed inside the recent window: repaired by the small delta on the next poll', async () => {
      const OLD = commit(['1', '2', '3', '4', '5'], 1)
      const NEW = commit(['1', '2', '4', '5'], 2)
      const reader = await session({ raw: mix(NEW, OLD, OLD) })
      // The first answer still shows what was downloaded.
      expect(ids(reader.first)).toEqual(['1', '2', '3', '4', '5'])
      expect(reader.first.meta.totalPosts).toBe(4)

      reader.serve({ raw: NEW })
      const repaired = await reader.next()
      expect(ids(repaired)).toEqual(['1', '2', '4', '5'])
      expect(reader.log.some(isHeavy)).toBe(false)

      await reader.next()
      expect(reader.log.every(isMeta)).toBe(true)
    })

    it('removed before the recent window: repaired by the one full download after the CDN window', async () => {
      const OLD = commit(['1', '2', '3', '4', '5', '6'], 1)
      const NEW = commit(['1', '3', '4', '5', '6'], 2)
      const reader = await session({ raw: mix(NEW, OLD, OLD) })
      expect(ids(reader.first)).toEqual(['1', '2', '3', '4', '5', '6'])

      reader.serve({ raw: NEW })
      expect(ids(await reader.next())).toEqual(['1', '2', '3', '4', '5', '6'])
      expect(reader.log.some(isHeavy)).toBe(false)
      expect(ids(await reader.next())).toEqual(['1', '2', '3', '4', '5', '6'])

      const repaired = await reader.next()
      expect(ids(repaired)).toEqual(['1', '3', '4', '5', '6'])
      expect(reader.log.filter(isHeavy)).toHaveLength(1)

      await reader.next()
      expect(reader.log.every(isMeta)).toBe(true)
    })
  })

  describe('two generations with the same number of posts', () => {
    it('likes changed: a new meta.json with the older archive is repaired by the small delta', async () => {
      const OLD = commit(['1', '2', '3', '4', '5'], 1)
      const NEW = commit(['1', '2', '3', '4', '5'], 2, { likes: { 5: 40 }, structural: false, updatedOrd: 1 })
      const reader = await session({ raw: mix(NEW, OLD, OLD) })
      expect(likes(reader.first)).toEqual([1, 2, 3, 4, 5])

      reader.serve({ raw: NEW })
      const repaired = await reader.next()
      expect(likes(repaired)).toEqual([1, 2, 3, 4, 40])
      expect(reader.log.some(isHeavy)).toBe(false)
    })

    it('one post removed and one added: repaired by the one full download', async () => {
      const OLD = commit(['1', '2', '3', '4', '5'], 1)
      const NEW = commit(['1', '2', '4', '5', '6'], 2, { updatedOrd: 1 })
      const reader = await session({ raw: mix(NEW, OLD, OLD) })
      expect(ids(reader.first)).toEqual(['1', '2', '3', '4', '5'])

      reader.serve({ raw: NEW })
      await reader.next()
      await reader.next()
      expect(ids(await reader.next())).toEqual(['1', '2', '4', '5', '6'])
    })
  })

  it('a run that removes a post inside the recent window and adds more is repaired by the first delta, not by the late full download', async () => {
    const OLD = commit(['1', '2', '3', '4', '5'], 1, { tail: 5 })
    const NEW = commit(['1', '2', '4', '5', '6', '7'], 2, { tail: 5 })
    const reader = await session({ raw: mix(NEW, OLD, OLD) })
    expect(ids(reader.first)).toEqual(['1', '2', '3', '4', '5'])

    reader.serve({ raw: mix(NEW, NEW, OLD) })
    const repaired = await reader.next()
    expect(ids(repaired)).toEqual(['1', '2', '4', '5', '6', '7'])
    expect(reader.log.some(isHeavy)).toBe(false)
  })

  it('an archive that is ahead of its meta: the meta is adopted without a download when it catches up', async () => {
    // Likes only, so the newer meta is a "light" advance the loader never
    // downloads from raw. The archive in the cache already is that generation.
    const OLD = commit(['1', '2', '3', '4', '5'], 1)
    const NEW = commit(['1', '2', '3', '4', '5'], 2, { likes: { 5: 40 }, structural: false, updatedOrd: 1 })
    const reader = await session({ raw: mix(OLD, OLD, NEW) })
    expect(likes(reader.first)).toEqual([1, 2, 3, 4, 40])
    expect(storedRecord().skewedAt).toEqual(expect.any(Number))

    const waiting = await reader.next()
    expect(likes(waiting)).toEqual([1, 2, 3, 4, 40])
    expect(reader.log.every(isMeta)).toBe(true)

    // posts.recent.json is left old on purpose: nothing has to be downloaded.
    reader.serve({ raw: mix(NEW, OLD, NEW) })
    const caughtUp = await reader.next()
    expect(likes(caughtUp)).toEqual([1, 2, 3, 4, 40])
    expect(caughtUp.meta.postsChangedAt).toBe(NEW.meta.postsChangedAt)
    expect(reader.log.every(isMeta)).toBe(true)
    expect(storedRecord().skewedAt).toBeUndefined()
    expect(storedRecord().compact.postsChangedAt).toBe(NEW.meta.postsChangedAt)
  })

  it('a stamped record is not repaired from files without a stamp', async () => {
    const OLD = commit(['1', '2', '3', '4', '5'], 1)
    const NEW = commit(['1', '2', '3', '4', '5', '6'], 2)
    const bare = commit(['1', '2', '3', '4', '5', '6'], 2, { stamped: false })
    const reader = await session({ raw: mix(NEW, OLD, OLD) })
    expect(ids(reader.first)).toEqual(['1', '2', '3', '4', '5'])

    // Same counts as the new meta, but nothing says which run wrote them.
    reader.serve({ raw: mix(NEW, bare, bare) })
    expect(ids(await reader.next())).toEqual(['1', '2', '3', '4', '5'])
    expect(ids(await reader.next(4))).toEqual(['1', '2', '3', '4', '5'])

    reader.serve({ raw: NEW })
    expect(ids(await reader.next())).toEqual(['1', '2', '3', '4', '5', '6'])
  })

  it('a record marked by counts (files without a stamp) is repaired as before, and a stamped repair leaves a consistent record', async () => {
    const OLD = commit(['1', '2', '3', '4', '5'], 1, { stamped: false })
    const NEW = commit(['1', '2', '3', '4', '5', '6'], 2)
    const reader = await session({ raw: mix(NEW, OLD, OLD) })
    expect(ids(reader.first)).toEqual(['1', '2', '3', '4', '5'])
    expect(storedRecord().skewedAt).toEqual(expect.any(Number))

    reader.serve({ raw: NEW })
    expect(ids(await reader.next())).toEqual(['1', '2', '3', '4', '5', '6'])
    expect(reader.log.some(isHeavy)).toBe(false)
    expect(storedRecord().skewedAt).toBeUndefined()
    expect(storedRecord().compact.postsChangedAt).toBe(NEW.meta.postsChangedAt)

    await reader.next()
    expect(reader.log.every(isMeta)).toBe(true)
  })

  describe('the ordinary update never swaps the stored archive for an older one', () => {
    // Three runs inside one CDN window: B adds post 6 to A, C adds post 7.
    // The freshest meta.json can then arrive with files of a run before the
    // one the reader already holds.
    const A = commit(['1', '2', '3', '4', '5'], 1)
    const B = commit(['1', '2', '3', '4', '5', '6'], 2)
    const C = commit(['1', '2', '3', '4', '5', '6', '7'], 3)
    const idsOf = (run) => run.min.posts.map((post) => post.i)

    it('a newer meta.json with an older archive: the stored archive stays, and the meta\'s own small file repairs it', async () => {
      const reader = await session({ raw: B })
      expect(ids(reader.first)).toEqual(idsOf(B))

      // The meta edge is on C, the small file on B, the archive edge still on A.
      reader.serve({ raw: mix(C, B, A) })
      const kept = await reader.next()
      expect(ids(kept)).toEqual(idsOf(B))
      expect(kept.meta.totalPosts).toBe(7)
      expect(reader.log.map(short)).toEqual(['same:meta.json', 'raw:meta.json', 'raw:posts.recent.json', 'raw:posts.min.json'])
      expect(storedRecord().compact.postsChangedAt).toBe(B.meta.postsChangedAt)
      expect(storedRecord().skewedAt).toEqual(expect.any(Number))

      reader.serve({ raw: C })
      const repaired = await reader.next()
      expect(ids(repaired)).toEqual(idsOf(C))
      expect(reader.log.some(isHeavy)).toBe(false)
      expect(storedRecord().skewedAt).toBeUndefined()
      expect(storedRecord().compact.postsChangedAt).toBe(C.meta.postsChangedAt)
    })

    it('the same when the stored archive was itself built from a small file', async () => {
      const reader = await session({ raw: A })
      reader.serve({ raw: mix(B, B, A) })
      expect(ids(await reader.next())).toEqual(idsOf(B))

      reader.serve({ raw: mix(C, B, A) })
      expect(ids(await reader.next())).toEqual(idsOf(B))
      expect(storedRecord().compact.postsChangedAt).toBe(B.meta.postsChangedAt)
    })

    it('a consistent copy of a middle run does not replace a newer archive that waits for its meta', async () => {
      // Run 2 changed likes, run 3 removed post 5. The raw edge serves the
      // newest archive with the oldest meta.json; then the site's own copy is
      // deployed from run 2. Its small file applies cleanly onto the stored
      // archive and would bring post 5 back.
      const first = commit(['1', '2', '3', '4', '5'], 1)
      const middle = commit(['1', '2', '3', '4', '5'], 2, { likes: { 4: 9 }, structural: false, updatedOrd: 1 })
      const last = commit(['1', '2', '3', '4'], 3)
      const reader = await session({ raw: mix(first, first, last) })
      expect(ids(reader.first)).toEqual(['1', '2', '3', '4'])

      reader.serve({ same: middle })
      const kept = await reader.next()
      expect(ids(kept)).toEqual(['1', '2', '3', '4'])
      expect(likes(kept)).toEqual([1, 2, 3, 4])
      expect(kept.meta.postsChangedAt).toBe(middle.meta.postsChangedAt)
      expect(storedRecord().compact.postsChangedAt).toBe(last.meta.postsChangedAt)
      expect(storedRecord().skewedAt).toEqual(expect.any(Number))

      // Nothing to repair it from yet: the meta probes only.
      await reader.next()
      expect(reader.log.every(isMeta)).toBe(true)

      reader.serve({ raw: last })
      const converged = await reader.next()
      expect(ids(converged)).toEqual(['1', '2', '3', '4'])
      expect(converged.meta.totalPosts).toBe(4)
      expect(reader.log.some(isHeavy)).toBe(false)
      expect(storedRecord().skewedAt).toBeUndefined()
    })

    it('a large archive kept in IndexedDB keeps its stamp and its mark across a reload', async () => {
      // The live archive (about 9,700 posts) is too large for localStorage:
      // the record, with the archive's stamp and the mark, lives in IndexedDB.
      const many = (count) => Array.from({ length: count }, (_, k) => String(k + 1))
      const bigA = commit(many(1600), 1)
      const bigB = commit(many(1601), 2)
      const bigC = commit(many(1602), 3)
      const idb = fakeIndexedDb()
      vi.stubGlobal('indexedDB', idb.indexedDB)

      const reader = await session({ raw: bigB })
      reader.serve({ raw: mix(bigC, bigB, bigA) })
      expect(await reader.next()).toHaveProperty('posts.length', 1601)
      // Past the deferred IndexedDB write and the cache lifetime.
      await vi.advanceTimersByTimeAsync(2 * MIN)
      expect(localStorage.getItem(CACHE_KEY)).toBeNull()
      expect(idb.store.get(CACHE_KEY).compact.postsChangedAt).toBe(bigB.meta.postsChangedAt)
      expect(idb.store.get(CACHE_KEY).skewedAt).toEqual(expect.any(Number))

      // A reload: a new instance of the loader reads the record back and
      // repairs it from the small file of the stored meta's own run.
      const reloaded = await session({ raw: bigC })
      expect(reloaded.first.posts).toHaveLength(1602)
      expect(reloaded.first.posts.at(-1).id).toBe('1602')
      expect(reloaded.log.some(isHeavy)).toBe(false)
      await vi.advanceTimersByTimeAsync(1000)
      expect(idb.store.get(CACHE_KEY).skewedAt).toBeUndefined()
      expect(idb.store.get(CACHE_KEY).compact.postsChangedAt).toBe(bigC.meta.postsChangedAt)
    })

    it('an archive of the same run is taken as it was downloaded', async () => {
      // A bankroll re-extraction rewrites the header and leaves the posts
      // alone, so the stamp stays. The archive can still differ in what the
      // posts hash does not cover (here an avatar): it must not be held back.
      const again = {
        meta: { ...B.meta, lastUpdated: iso(T0 + 3 * 15 * MIN), bankroll: 51000 },
        recent: null,
        min: { ...B.min, avatars: ['/img/b.png'] },
      }
      const reader = await session({ raw: B })
      expect(storedRecord().compact.avatars).toEqual(['/img/a.png'])

      reader.serve({ raw: again })
      const updated = await reader.next()
      expect(updated.meta.bankroll).toBe(51000)
      expect(reader.log.some(isHeavy)).toBe(true)
      expect(storedRecord().compact.avatars).toEqual(['/img/b.png'])
      expect(storedRecord().skewedAt).toBeUndefined()
    })

    it('files without a stamp are taken as they come, as before', async () => {
      const bare = (run, ord) => commit(idsOf(run), ord, { stamped: false })
      const reader = await session({ raw: bare(B, 2) })
      reader.serve({ raw: mix(bare(C, 3), bare(B, 2), bare(A, 1)) })
      // Counts cannot tell that this archive is older than the stored one.
      expect(ids(await reader.next())).toEqual(idsOf(A))
    })
  })

  describe('mergeRecentIntoCompact', () => {
    const OLD = commit(['1', '2', '3', '4', '5'], 1)
    const NEW = commit(['1', '2', '3', '4', '5'], 2, { likes: { 5: 40 } })

    it('refuses a delta of another generation than the meta, even when the totals agree', async () => {
      const { mergeRecentIntoCompact } = await loadStorage()
      expect(mergeRecentIntoCompact(OLD.min, OLD.recent, NEW.meta)).toBeNull()
      expect(mergeRecentIntoCompact(OLD.min, NEW.recent, NEW.meta)).not.toBeNull()
    })

    it('stamps the merged archive with the generation of the delta, never with that of the base', async () => {
      const { mergeRecentIntoCompact } = await loadStorage()
      const merged = mergeRecentIntoCompact(OLD.min, NEW.recent, NEW.meta)
      expect(merged.postsChangedAt).toBe(NEW.meta.postsChangedAt)
      expect(merged.posts.at(-1).l).toBe(40)

      const bare = commit(['1', '2', '3', '4', '5'], 2, { likes: { 5: 40 }, stamped: false })
      const unknown = mergeRecentIntoCompact(OLD.min, bare.recent, bare.meta)
      expect(unknown.posts.at(-1).l).toBe(40)
      expect('postsChangedAt' in unknown).toBe(false)
    })
  })

  it('files built by the scraper code: a pair from one run is consistent, a mixed pair is marked and repaired', async () => {
    const post = (id) => ({ id: String(id), author: id % 2 ? 'Romeopro' : 'Other', timestamp: 1000 + id * 10, likes: id, text: `post ${id}` })
    const run = (postIds, ord) => {
      const changedAt = iso(T0 + ord * 15 * MIN)
      const min = buildCompactPosts(postIds.map(post), { postsChangedAt: changedAt })
      const recent = buildRecentFromCompact(min, { tailCount: 3 })
      const meta = {
        lastUpdated: changedAt, postsChangedAt: changedAt, lastScrapeRun: changedAt,
        totalPosts: postIds.length, totalTournaments: 100, bankroll: 50000, brHistory: [], recentCount: recent.posts.length,
      }
      return { meta, recent, min }
    }
    const OLD = run([1, 2, 3, 4, 5], 1)
    const NEW = run([1, 2, 4, 5], 2)
    expect(OLD.min.postsChangedAt).toBe(OLD.meta.postsChangedAt)
    expect(OLD.recent.postsChangedAt).toBe(OLD.meta.postsChangedAt)

    const consistent = await session({ raw: OLD })
    expect(storedRecord().skewedAt).toBeUndefined()
    await consistent.next()
    expect(consistent.log.every(isMeta)).toBe(true)

    localStorage.clear()
    const reader = await session({ raw: mix(NEW, OLD, OLD) })
    expect(ids(reader.first)).toEqual(['1', '2', '3', '4', '5'])
    expect(storedRecord().skewedAt).toEqual(expect.any(Number))
    reader.serve({ raw: NEW })
    expect(ids(await reader.next())).toEqual(['1', '2', '4', '5'])
  })

  it('consistent stamped files cost exactly the requests of the same files without a stamp', async () => {
    // An ordinary stretch with no skew: cold load, a quiet poll, a new post on
    // raw, a quiet poll, a likes-only run, a quiet poll.
    const life = async (stamped) => {
      localStorage.clear()
      const v1 = commit(['1', '2', '3', '4', '5'], 1, { stamped })
      const v2 = commit(['1', '2', '3', '4', '5', '6'], 2, { stamped })
      const v3 = commit(['1', '2', '3', '4', '5', '6'], 3, { stamped, likes: { 6: 9 }, structural: false, updatedOrd: 2 })
      const reader = await session({ raw: v1, same: v1 })
      const trace = [reader.log.map(short), ids(reader.first)]
      const step = async (patch) => {
        if (patch) reader.serve(patch)
        const payload = await reader.next()
        trace.push(reader.log.map(short), ids(payload), likes(payload))
      }
      await step()
      await step({ raw: v2 })
      await step()
      await step({ raw: v3 })
      await step({ same: v3 })
      await step()
      return trace
    }
    expect(await life(true)).toEqual(await life(false))
  })
})

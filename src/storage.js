import { CACHE_KEY, CACHE_TTL } from './cacheConfig.js'
import { safeHttpUrl } from './utils.js'
import { hashCompactPrefix } from '../scripts/lib/compact-posts.mjs'

const IDB_NAME = 'rpt_cache_db'
const IDB_STORE = 'cache'
const IDB_READ_TIMEOUT_MS = 1500
// Payloads at or above this post count are persisted in IndexedDB when available
// (the live 9,700+ post archive is ~8.8 MiB UTF-16, already past Safari/Firefox's
// 5 MiB localStorage quota and nearing Chrome's 10 MiB origin quota).
const IDB_ONLY_POST_THRESHOLD = 1500

function hasIndexedDb() {
  return typeof indexedDB !== 'undefined' && typeof indexedDB?.open === 'function'
}

let idbPromise = null
function openIdb() {
  if (!hasIndexedDb()) return Promise.resolve(null)
  if (idbPromise) return idbPromise
  idbPromise = new Promise((resolve) => {
    try {
      const req = indexedDB.open(IDB_NAME, 1)
      req.onupgradeneeded = () => {
        const db = req.result
        if (!db.objectStoreNames.contains(IDB_STORE)) db.createObjectStore(IDB_STORE)
      }
      req.onsuccess = () => resolve(req.result)
      req.onerror = () => { idbPromise = null; resolve(null) }
      req.onblocked = () => { idbPromise = null; resolve(null) }
    } catch {
      idbPromise = null
      resolve(null)
    }
  })
  return idbPromise
}

function readIdbCache() {
  if (!hasIndexedDb()) return Promise.resolve(null)
  let timer = null
  const timeout = new Promise((resolve) => {
    timer = setTimeout(() => resolve(null), IDB_READ_TIMEOUT_MS)
    timer.unref?.()
  })
  const read = openIdb().then((db) => {
    if (!db) return null
    return new Promise((resolve) => {
      try {
        const tx = db.transaction(IDB_STORE, 'readonly')
        const req = tx.objectStore(IDB_STORE).get(CACHE_KEY)
        req.onsuccess = () => {
          const val = req.result
          resolve(val && typeof val === 'object' && !Array.isArray(val) ? val : null)
        }
        req.onerror = () => resolve(null)
      } catch {
        resolve(null)
      }
    })
  })
  return Promise.race([read, timeout]).finally(() => clearTimeout(timer))
}

let pendingIdbWrite = null
let idbFlushHandle = null
let idbFlushWired = false

function flushPendingIdbWrite() {
  if (idbFlushHandle != null) {
    if (typeof cancelIdleCallback === 'function' && idbFlushHandle.idle) {
      cancelIdleCallback(idbFlushHandle.id)
    } else {
      clearTimeout(idbFlushHandle.id)
    }
    idbFlushHandle = null
  }
  const job = pendingIdbWrite
  pendingIdbWrite = null
  if (!job || !hasIndexedDb()) return
  const { record, clearLocalStorage } = job
  openIdb().then((db) => {
    if (!db) return
    try {
      const tx = db.transaction(IDB_STORE, 'readwrite')
      tx.objectStore(IDB_STORE).put(record, CACHE_KEY)
      if (clearLocalStorage) {
        tx.oncomplete = () => {
          try {
            localStorage.removeItem(CACHE_KEY)
            if (memoryCache?.record === record) memoryCache.raw = null
          } catch { /* ignore */ }
        }
      }
    } catch { /* ignore */ }
  }).catch(() => {})
}

function wireIdbFlushListeners() {
  if (idbFlushWired || typeof window === 'undefined') return
  idbFlushWired = true
  window.addEventListener?.('pagehide', flushPendingIdbWrite)
  if (typeof document !== 'undefined') {
    document.addEventListener?.('visibilitychange', () => {
      if (document.hidden) flushPendingIdbWrite()
    })
  }
}

function writeIdbCache(record, { clearLocalStorage = false } = {}) {
  if (!hasIndexedDb()) return
  // Defer the multi-MB structuredClone inside IDB put() off the critical
  // render/hydration frame; coalesce rapid writes and flush on pagehide.
  const prevClear = pendingIdbWrite?.clearLocalStorage || false
  pendingIdbWrite = { record, clearLocalStorage: clearLocalStorage || prevClear }
  wireIdbFlushListeners()
  if (idbFlushHandle != null) return
  if (typeof requestIdleCallback === 'function') {
    idbFlushHandle = {
      idle: true,
      id: requestIdleCallback(() => { idbFlushHandle = null; flushPendingIdbWrite() }, { timeout: 2000 }),
    }
  } else {
    const id = setTimeout(() => { idbFlushHandle = null; flushPendingIdbWrite() }, 150)
    id.unref?.()
    idbFlushHandle = { idle: false, id }
  }
}

const DEFAULT_REPO = 'loremcdmx/romeoprotracker'
const IS_TEST = import.meta.env.MODE === 'test'
const JSON_FETCH_TIMEOUT_MS = IS_TEST ? 300 : 6500
const BOOTSTRAP_TIMEOUT_MS = IS_TEST ? 150 : 1800
// Budget for reading the body once the response headers are in. The multi-MB
// posts payload needs far longer than the headers do on a slow link, but a body
// that stops arriving must still end in a timeout instead of hanging forever.
const HEAVY_BODY_TIMEOUT_MS = IS_TEST ? 300 : 30000
// posts.vol.json is optional (about 25 KB): when it does not come at once, the
// full archive is the answer, and it must not wait behind a stalled request.
const OVERLAY_TIMEOUT_MS = IS_TEST ? 150 : 2500
const SOURCE_SETTLE_MS = IS_TEST ? 0 : 1400
// A raw copy cut because another source covers it is restarted when that
// source's posts have not produced response headers this long after the cut.
const HEDGE_MS = IS_TEST ? 50 : 2000
// A cache stamped slightly in the future (clock stepped back) still counts as
// fresh; a larger gap means the clock that wrote it was wrong.
const CLOCK_SKEW_TOLERANCE_MS = 5000
// meta.json and the posts files are separate objects on the CDN, and
// raw.githubusercontent.com caches each one for 300 s on its own: right after
// a scraper commit a reader can get the new meta.json with the old posts, or
// the other way round. Whether a pair matches is read from the generation
// stamp of the two files, or from the post counts when a file has none
// (postsMismatchMeta). A record built from a pair that does not match is
// repaired by the following polls (healSkewedCache): the full archive is
// asked again at most once and only after that cache window; the repair stops
// when the tab has tried for the give-up time (the next structural change
// replaces the record anyway).
const SKEW_FULL_RETRY_MS = 330 * 1000
const SKEW_GIVE_UP_MS = 30 * 60 * 1000

// Keep one decoded snapshot, keyed by the exact persisted value so another
// tab replacing/clearing the cache is still observed on the next read.
let memoryCache = null
let inFlight = null

function trimTrailingSlash(value) {
  return value.replace(/\/+$/, '')
}

function getSameOriginBase() {
  if (typeof window === 'undefined') return null
  try {
    return trimTrailingSlash(new URL(`${import.meta.env.BASE_URL}data/`, window.location.origin).toString())
  } catch {
    return null
  }
}

export function getDataBases() {
  const bases = []
  const envBase = import.meta.env.VITE_DATA_BASE_URL
  const envRepo = import.meta.env.VITE_DATA_REPO || DEFAULT_REPO
  const sameOriginBase = getSameOriginBase()
  const rawBase = `https://raw.githubusercontent.com/${envRepo}/main/data`

  if (envBase) bases.push(trimTrailingSlash(envBase))
  if (sameOriginBase) bases.push(sameOriginBase)
  bases.push(trimTrailingSlash(rawBase))

  return [...new Set(bases.filter(Boolean))]
}

function delay(ms) {
  return new Promise((resolve) => {
    const id = setTimeout(resolve, ms)
    id.unref?.()
  })
}

function getCache() {
  let raw
  try {
    raw = localStorage.getItem(CACHE_KEY)
  } catch {
    // Private/storage-blocked browsers can still reuse this tab's snapshot.
    raw = memoryCache?.raw ?? null
  }
  if (memoryCache?.fromIdb && raw == null) {
    const cache = memoryCache.record
    const age = Date.now() - memoryCache.validatedAt
    cache.stale = !(age >= -CLOCK_SKEW_TOLERANCE_MS && age < CACHE_TTL)
    return cache
  }
  if (!memoryCache || memoryCache.raw !== raw) {
    if (!raw) {
      memoryCache = null
      return null
    }
    try {
      const record = JSON.parse(raw)
      // Valid JSON of the wrong shape ('123', 'true', '"x"', 'null', '[]') must
      // read as "no cache", not throw on every load.
      if (!record || typeof record !== 'object' || Array.isArray(record)) {
        memoryCache = null
        return null
      }
      memoryCache = { raw, record, validatedAt: record.ts, payload: null, fromIdb: false }
    } catch {
      memoryCache = null
      return null
    }
  }
  const cache = memoryCache.record
  // A negative age (record stamped by a clock that was ahead) must not look
  // fresh: it would suppress every probe and poll until the clock caught up.
  const age = Date.now() - memoryCache.validatedAt
  cache.stale = !(age >= -CLOCK_SKEW_TOLERANCE_MS && age < CACHE_TTL)
  return cache
}

function setCache(payload) {
  const record = {
    ts: Date.now(),
    compact: payload.compact ?? null,
    posts: payload.posts ?? null,
    meta: payload.meta ?? {},
    source: payload.source ?? null,
  }
  // The posts do not match this meta (see fetchFromBase): still shown, but
  // remembered so the next polls repair the record instead of trusting it.
  if (payload.skewed) record.skewedAt = Date.now()
  const postCount = payload.compact?.posts?.length || payload.posts?.length || 0
  const useIdbOnly = hasIndexedDb() && postCount >= IDB_ONLY_POST_THRESHOLD
  let raw = memoryCache?.raw ?? null
  if (useIdbOnly) {
    // Large payloads live in IndexedDB so we neither freeze the main thread on
    // a multi-MB JSON.stringify nor blow Safari/Firefox/Chrome localStorage quota.
    writeIdbCache(record, { clearLocalStorage: true })
    memoryCache = { raw, record, validatedAt: record.ts, payload: null, fromIdb: true }
    return record
  }
  try {
    const serialized = JSON.stringify(record)
    localStorage.setItem(CACHE_KEY, serialized)
    raw = serialized
  } catch {
    // Multi-MB payloads can exceed storage quota. Preserve the memory cache,
    // tied to the previous persisted value, even when this write fails.
  }
  if (hasIndexedDb()) writeIdbCache(record)
  memoryCache = { raw, record, validatedAt: record.ts, payload: null, fromIdb: false }
  return record
}

function getPayloadUpdatedAt(payload) {
  const parse = (value) => {
    if (!value) return 0
    const ts = Date.parse(value)
    return Number.isFinite(ts) ? ts : 0
  }
  // postsChangedAt moves on likes/translation-only scraper runs, which leave
  // lastUpdated untouched — both must count as freshness.
  return Math.max(parse(payload?.meta?.lastUpdated), parse(payload?.meta?.postsChangedAt))
}

function getPayloadTrendSignature(payload) {
  const meta = payload?.meta || {}
  const brHistory = Array.isArray(meta.brHistory) ? meta.brHistory : []
  const last = brHistory[brHistory.length - 1] || {}
  return [
    meta.bankroll ?? '',
    meta.totalTournaments ?? '',
    meta.totalPosts ?? '',
    brHistory.length,
    last.id ?? '',
    last.timestamp ?? '',
    last.brBefore ?? '',
    last.brAfter ?? '',
    last.sessionResult ?? '',
    last.tournaments ?? '',
    last.totalTournaments ?? '',
  ].join('|')
}

function getPayloadTrendRank(payload) {
  const meta = payload?.meta || {}
  const brHistory = Array.isArray(meta.brHistory) ? meta.brHistory : []
  const last = brHistory[brHistory.length - 1] || {}
  return {
    historyLength:brHistory.length,
    lastTimestamp:Number(last.timestamp || 0),
    totalTournaments:Number(meta.totalTournaments ?? last.totalTournaments ?? 0),
    totalPosts:Number(meta.totalPosts || 0),
  }
}

function comparePayloadTrendRank(candidate, current) {
  const next = getPayloadTrendRank(candidate)
  const prev = getPayloadTrendRank(current)
  for (const key of ['historyLength', 'lastTimestamp', 'totalTournaments', 'totalPosts']) {
    if (next[key] > prev[key]) return 1
    if (next[key] < prev[key]) return -1
  }
  return 0
}

function hasPayloadAdvanced(candidate, current) {
  if (!candidate) return false
  if (!current) return true

  const currentTs = getPayloadUpdatedAt(current)
  const candidateTs = getPayloadUpdatedAt(candidate)

  if (candidateTs > currentTs) return true
  if (candidateTs < currentTs) return false

  const trendRank = comparePayloadTrendRank(candidate, current)
  if (trendRank > 0) return true
  if (trendRank < 0) return false

  if (getPayloadTrendSignature(candidate) === getPayloadTrendSignature(current)) return false
  return !(candidate.stale && !current.stale)
}

function selectFreshestPayload(current, candidate) {
  if (!candidate) return current
  if (!current) return candidate

  if (hasPayloadAdvanced(candidate, current)) return candidate

  // Content tie (neither side advances the other, e.g. a stale same-origin
  // snapshot next to raw GitHub with the same posts): without a tie-break the
  // first source to settle wins, so the footer's "scraper ran" time could be
  // older than what another source already reports. The heartbeat is only ever
  // a tie-break here, never "advanced" content (that would re-download the
  // posts on every scraper run, see hasPayloadAdvanced/inflateWithHeartbeat).
  if (!hasPayloadAdvanced(current, candidate)
    && parseTimestamp(candidate.meta?.lastScrapeRun) > parseTimestamp(current.meta?.lastScrapeRun)) {
    return candidate
  }
  return current
}

function normalizeAvatarUrl(value) {
  if (!value) return null
  const src = String(value).trim()
  if (!src) return null
  if (src.startsWith('//')) return `https:${src}`
  if (/^https?:\/\/forum\.gipsyteam\.ru\/img\//i.test(src)) {
    return src.replace(/^https?:\/\/forum\.gipsyteam\.ru/i, 'https://forum.gipsyteam.com')
  }
  if (/^https?:\/\//i.test(src)) return src
  if (src.startsWith('/upload/')) return `https://www.gipsyteam.ru${src}`
  if (src.startsWith('/img/')) return `https://forum.gipsyteam.com${src}`
  if (src.startsWith('/')) return `https://forum.gipsyteam.ru${src}`
  return null
}

function normalizePostAvatar(post) {
  if (!post || typeof post !== 'object') return post
  const hasAvatar = Object.prototype.hasOwnProperty.call(post, 'avatar')
  const hasUrl = Object.prototype.hasOwnProperty.call(post, 'url')
  if (!hasAvatar && !hasUrl) return post
  const next = { ...post }
  if (hasAvatar) next.avatar = normalizeAvatarUrl(post.avatar)
  if (hasUrl) next.url = safeHttpUrl(post.url)
  return next
}

export function expandPosts(compact) {
  const avatars = (compact?.avatars || []).map(normalizeAvatarUrl)
  const authors = Array.isArray(compact?.authors) ? compact.authors : null
  const regDataList = Array.isArray(compact?.regData) ? compact.regData : null
  const posts = compact?.posts || []
  const forumBase = 'https://forum.gipsyteam.ru/index.php?viewtopic=181676&view=findpost&p='

  return posts.map((post) => ({
    id: post.i,
    author: typeof post.a === 'number' && authors ? (authors[post.a] ?? '') : post.a,
    timestamp: post.t,
    likes: post.l || 0,
    text: post.x || '',
    date: post.d || '',
    url: forumBase + post.i,
    avatar: post.v != null ? avatars[post.v] : null,
    rating: post.r ?? 0,
    msgCount: post.m || null,
    regData: typeof post.g === 'number' && regDataList ? (regDataList[post.g] ?? null) : (post.g || null),
    images: post.p || [],
    videos: post.vd || [],
    brAfter: post.ba ?? null,
    brBefore: post.bb ?? null,
    sessionResult: post.sr ?? null,
    rooms: post.rm || null,
    translations: (post.te || post.ts) ? { en: post.te || null, es: post.ts || null } : null,
  }))
}

export function mergeRecentIntoCompact(baseCompact, recent, targetMeta = null) {
  if (!baseCompact || !Array.isArray(baseCompact.posts) || !baseCompact.posts.length) return null
  if (!recent || !Array.isArray(recent.posts) || !recent.posts.length || recent.tailStartId == null) return null
  if (targetMeta?.totalPosts != null && recent.totalPosts !== targetMeta.totalPosts) return null
  // A delta written by another scraper run than the meta it would be stored
  // with (the totals can agree: likes, one post removed and one added).
  const recentStamp = generationOf(recent)
  const targetStamp = generationOf(targetMeta)
  if (recentStamp != null && targetStamp != null && recentStamp !== targetStamp) return null

  const basePosts = baseCompact.posts
  let tailIdx = -1
  for (let i = basePosts.length - 1; i >= 0; i--) {
    if (basePosts[i]?.i === recent.tailStartId) {
      tailIdx = i
      break
    }
  }
  if (tailIdx === -1) return null
  if (recent.totalPosts != null && tailIdx + recent.posts.length !== recent.totalPosts) return null
  // Verify the older prefix before tailStartId did not change (reextract,
  // translate, full-scan edits/likes, older BR retry). On mismatch, fall back
  // to downloading full posts.min.json instead of persisting a stale prefix.
  if (recent.prefixHash != null && hashCompactPrefix(basePosts, tailIdx) !== recent.prefixHash) return null

  const buildDict = (list) => {
    const arr = Array.isArray(list) ? [...list] : []
    const map = new Map()
    for (let i = 0; i < arr.length; i++) map.set(arr[i], i)
    const intern = (value) => {
      let idx = map.get(value)
      if (idx === undefined) {
        idx = arr.length
        arr.push(value)
        map.set(value, idx)
      }
      return idx
    }
    return { arr, intern }
  }

  const avatars = buildDict(baseCompact.avatars)
  const useAuthorsDict = Array.isArray(baseCompact.authors)
  const useRegDict = Array.isArray(baseCompact.regData)
  const authors = useAuthorsDict ? buildDict(baseCompact.authors) : null
  const regData = useRegDict ? buildDict(baseCompact.regData) : null

  const recentAvatars = Array.isArray(recent.avatars) ? recent.avatars : []
  const recentAuthors = Array.isArray(recent.authors) ? recent.authors : null
  const recentRegData = Array.isArray(recent.regData) ? recent.regData : null

  const remappedTail = recent.posts.map((post) => {
    const next = { ...post }
    const authorVal = typeof post.a === 'number' && recentAuthors ? (recentAuthors[post.a] ?? '') : post.a
    if (useAuthorsDict) {
      next.a = authorVal != null ? authors.intern(authorVal) : ''
    } else {
      next.a = authorVal
    }
    if (post.v != null) {
      const avatarVal = recentAvatars[post.v]
      if (avatarVal != null) next.v = avatars.intern(avatarVal)
      else delete next.v
    }
    if (post.g != null) {
      const regVal = typeof post.g === 'number' && recentRegData ? recentRegData[post.g] : post.g
      if (regVal != null) {
        next.g = useRegDict ? regData.intern(regVal) : regVal
      } else {
        delete next.g
      }
    }
    return next
  })

  const merged = {
    avatars: avatars.arr,
    posts: basePosts.slice(0, tailIdx).concat(remappedTail),
  }
  if (useAuthorsDict) merged.authors = authors.arr
  if (useRegDict) merged.regData = regData.arr
  // The verified prefix plus the delta's tail is the archive of the delta's
  // run. Without that proof (no stamp, or a prefix that could not be checked)
  // the result is of no known generation, whatever the base was.
  if (recentStamp != null && recent.prefixHash != null) merged.postsChangedAt = recent.postsChangedAt
  return merged
}

function expandRecentPayload(recent, meta, source) {
  const tailPosts = expandPosts(recent)
  const topExpanded = Array.isArray(recent?.topPosts) && recent.topPosts.length
    ? expandPosts({
      avatars: recent.avatars,
      authors: recent.authors,
      regData: recent.regData,
      posts: recent.topPosts,
    })
    : []
  return {
    posts: tailPosts,
    topPosts: topExpanded,
    meta: { ...(meta || {}) },
    source: source || null,
    stale: false,
    partial: true,
    totalAuthors: Number.isFinite(recent?.totalAuthors) ? recent.totalAuthors : null,
  }
}

function inflateCachedPayload(cache) {
  const snapshot = memoryCache?.record === cache ? memoryCache : null
  if (!snapshot?.payload) {
    const payload = {
      posts: cache.compact ? expandPosts(cache.compact) : (cache.posts || []).map((post) => ({ ...normalizePostAvatar(post) })),
      // The hook enriches posts and replaces brHistory with its deduplicated
      // version. Keep the source meta intact for subsequent freshness probes.
      meta: { ...(cache.meta || {}) },
      source: cache.source || null,
    }
    if (snapshot) snapshot.payload = payload
    else return { ...payload, stale: Boolean(cache.stale) }
  }
  return {
    ...snapshot.payload,
    source: cache.source || null,
    stale: Boolean(cache.stale),
  }
}

async function fetchJson(url, timeoutMs = JSON_FETCH_TIMEOUT_MS, externalSignal = null, bodyTimeoutMs = timeoutMs, onHeaders = null, cacheMode = 'no-cache') {
  const controller = typeof AbortController === 'undefined' ? null : new AbortController()
  const onExternalAbort = () => controller?.abort()
  if (externalSignal) {
    if (externalSignal.aborted) controller?.abort()
    else externalSignal.addEventListener?.('abort', onExternalAbort, { once: true })
  }
  let timeoutId = null
  let fail = null
  let done = false
  const timeout = new Promise((_, reject) => { fail = reject })
  const arm = (ms) => {
    clearTimeout(timeoutId)
    if (done) return
    timeoutId = setTimeout(() => {
      done = true
      controller?.abort()
      fail(new Error(`Timeout loading ${url}`))
    }, ms)
    timeoutId.unref?.()
  }

  // The timer stays armed until the body is parsed: a connection that sends
  // headers and then stalls would otherwise leave this promise (and the shared
  // in-flight load behind it) pending forever.
  arm(timeoutMs)
  const load = (async () => {
    const response = await fetch(url, { cache: cacheMode, signal: controller?.signal })
    if (done || controller?.signal?.aborted) {
      throw new Error(`Aborted loading ${url}`)
    }
    if (!response.ok) {
      const err = new Error(`${response.status} ${response.statusText} for ${url}`)
      err.status = response.status
      throw err
    }
    arm(bodyTimeoutMs)
    onHeaders?.()
    return response.json()
  })()
  // When the timeout wins, the aborted request rejects later with nobody left
  // to handle it.
  load.catch(() => {})

  try {
    return await Promise.race([load, timeout])
  } finally {
    done = true
    clearTimeout(timeoutId)
    externalSignal?.removeEventListener?.('abort', onExternalAbort)
  }
}

// `onHeaders` fires when the response headers of the heavy posts file are in
// (the body may still be arriving).
async function fetchFromBase(base, externalSignal = null, onMeta = null, onHeaders = null, preloadedMeta = null) {
  let compact = null
  let posts = null
  let meta = null
  // Own controller: when this source fails, whatever of it is still running
  // (typically the multi-MB posts) is cancelled instead of downloading unused.
  const own = typeof AbortController === 'undefined' ? null : new AbortController()
  const onExternalAbort = () => own?.abort()
  if (externalSignal) {
    if (externalSignal.aborted) own?.abort()
    else externalSignal.addEventListener?.('abort', onExternalAbort, { once: true })
  }
  const signal = own?.signal || null

  try {
    // meta.json is small and lands long before the multi-MB posts payload; let
    // the caller see it early to know which source is the fresher one.
    const metaRequest = preloadedMeta
      ? Promise.resolve(preloadedMeta).then((value) => { onMeta?.(value); return value })
      : fetchJson(`${base}/meta.json`, JSON_FETCH_TIMEOUT_MS, signal).then((value) => {
          onMeta?.(value)
          return value
        })
    const compactRequest = fetchJson(`${base}/posts.min.json`, JSON_FETCH_TIMEOUT_MS, signal, HEAVY_BODY_TIMEOUT_MS, onHeaders)
    // Fall back to posts.json only when posts.min.json is genuinely absent (404),
    // never on a timeout/network/5xx error (which would otherwise queue a 10+ MB
    // retry or a guaranteed 404 on same-origin).
    const postsRequest = compactRequest.then((value) => ({ compact: value, posts: null }), (error) => {
      if (signal?.aborted || error?.status !== 404) throw error
      return fetchJson(`${base}/posts.json`, JSON_FETCH_TIMEOUT_MS, signal, HEAVY_BODY_TIMEOUT_MS, onHeaders)
        .then((value) => ({ compact: null, posts: value }))
    })
    postsRequest.catch(() => {})
    metaRequest.catch(() => {})
    ;[meta, { compact, posts }] = await Promise.all([metaRequest, postsRequest])
  } catch (error) {
    own?.abort()
    throw error
  } finally {
    externalSignal?.removeEventListener?.('abort', onExternalAbort)
  }

  // meta.json and the posts file are fetched (and cached by the CDN)
  // separately, so they can come from two different commits.
  if (postsMismatchMeta(meta, compact, posts)) return { compact, posts, meta, source: base, skewed: true }
  return { compact, posts, meta, source: base }
}

// Generation stamp: the scraper writes the meta.postsChangedAt of its run at
// the top level of posts.min.json and posts.recent.json (and the merge above
// carries it into an archive rebuilt from a delta), so files of one run hold
// the same value and a newer run a later one. Returned as a time in ms; null
// when the file has no usable stamp (data written before the scraper stamped
// it, the posts.json fallback, a cache record of an older version).
function generationOf(file) {
  const value = file?.postsChangedAt
  if (typeof value !== 'string') return null
  const at = Date.parse(value)
  return Number.isFinite(at) ? at : null
}

// True when the posts do not belong to this meta.
//  - Both stamped: exactly when the stamps differ, in either direction (the
//    archive may be the older or the newer side; healSkewedCache tells them
//    apart by the order of the stamps).
//  - Otherwise by counts, as before the stamp existed. The scraper writes
//    meta.totalPosts as the length of the archive in the same commit, so an
//    archive shorter than that comes from an earlier commit than the meta.
//    Only this direction can be marked: the opposite pair (old meta, newer
//    archive) looks the same by counts as a removed post, and "repairing" it
//    from a delta as old as that meta would take the newest posts away again.
//    A meta without the field cannot be judged and counts as consistent.
function postsMismatchMeta(meta, compact, posts) {
  const metaStamp = generationOf(meta)
  const archiveStamp = generationOf(compact)
  if (metaStamp != null && archiveStamp != null) return metaStamp !== archiveStamp
  const total = meta?.totalPosts
  const list = compact ? compact.posts : posts
  return Number.isFinite(total) && Array.isArray(list) && list.length < total
}

function parseTimestamp(value) {
  if (!value) return 0
  const ts = Date.parse(value)
  return Number.isFinite(ts) ? ts : 0
}

// Cancellable timer promise: a wait that turned out not to be needed leaves
// nothing pending behind it.
function startTimer(ms) {
  let id = null
  const promise = new Promise((resolve) => {
    id = setTimeout(resolve, ms)
    id.unref?.()
  })
  return { promise, cancel: () => clearTimeout(id) }
}

// How far `candidateMeta` is ahead of `baseMeta`, judged from the two small
// meta.json files only:
//   'structural' - a new bankroll report, more tournaments or more posts, or a
//                  corrected history (the trend signature differs);
//   'light'      - only the freshness stamps moved (likes, ratings,
//                  translations, text refresh) and/or the scraper heartbeat;
//   'none'       - not ahead.
// Most scraper commits are 'light', yet the file behind them is the 6.6 MB
// uncompressed raw copy, so callers use this to avoid downloading it for them.
function classifyAdvance(candidateMeta, baseMeta) {
  const candidate = { meta: candidateMeta }
  const base = { meta: baseMeta }
  if (!hasPayloadAdvanced(candidate, base)) return 'none'
  return getPayloadTrendSignature(candidate) === getPayloadTrendSignature(base) ? 'light' : 'structural'
}

function getRawBase() {
  const envRepo = import.meta.env.VITE_DATA_REPO || DEFAULT_REPO
  return trimTrailingSlash(`https://raw.githubusercontent.com/${envRepo}/main/data`)
}

function newerHeartbeat(current, candidate) {
  return parseTimestamp(candidate) > parseTimestamp(current) ? candidate : current
}

function withHeartbeat(payload, lastScrapeRun) {
  if (!payload || parseTimestamp(lastScrapeRun) <= parseTimestamp(payload.meta?.lastScrapeRun)) return payload
  return { ...payload, meta: { ...payload.meta, lastScrapeRun } }
}

// Cold load. Resolves as soon as the first complete source plus the short
// settle window is in; it never holds the first render for a slower source.
//
// The raw copy (the heavy, 1.5-6.6 MB one) is cut as soon as its meta shows
// it is NOT structurally ahead of another live source: light advance,
// heartbeat-only, tie or behind. Its heartbeat is still adopted from the meta.
// A cut is never allowed to cost more than a short hedge: the raw copy is
// restarted when the covering source fails, or when the covering source's posts
// have produced no response headers HEDGE_MS after the cut.
// A source that is STRUCTURALLY ahead and still downloading when the first
// payload resolves keeps running: `background` settles with its result so the
// caller can deliver it later, without a reload.
async function collectNetworkPayloads({ preloadedMetas = null } = {}) {
  const bases = getDataBases()
  const rawBase = getRawBase()
  const controllers = bases.map(() => null)
  const knownMeta = bases.map(() => null)
  const headers = bases.map(() => false)
  const results = bases.map(() => null)
  const tasks = bases.map(() => null)
  const gen = bases.map(() => 0)
  // Cut on purpose (not a failure); `noCut` once it has been restarted.
  const cut = bases.map(() => false)
  const noCut = bases.map(() => false)
  const hedges = []
  // In completion order: on a freshness tie the first source to settle wins.
  const settled = []
  let finished = false
  let wake = null
  const nextEvent = () => new Promise((resolve) => { wake = resolve })
  const poke = () => wake?.()

  const alive = (i) => !cut[i] && results[i]?.status !== 'rejected'
  const winners = () => results.filter((result) => result?.status === 'fulfilled').map((result) => result.value)
  const bestWinner = () => winners().reduce((best, value) => selectFreshestPayload(best, value), null)
  // A live other source whose meta is known and whose heavy request is going
  // well (headers in, or already complete).
  const covered = (a) => bases.some((_, b) => b !== a && alive(b) && knownMeta[b]
    && (headers[b] || results[b]?.status === 'fulfilled'))
  const hasLiveCover = (a) => bases.some((_, b) => b !== a && alive(b) && knownMeta[b])

  const start = (i) => {
    const mine = ++gen[i]
    results[i] = null
    headers[i] = false
    controllers[i] = typeof AbortController === 'undefined' ? null : new AbortController()
    const preMeta = mine === 1 ? (preloadedMetas?.get(bases[i]) || null) : null
    tasks[i] = fetchFromBase(
      bases[i],
      controllers[i]?.signal || null,
      (meta) => {
        if (gen[i] !== mine) return
        knownMeta[i] = meta
        considerCuts()
        poke()
      },
      () => { if (gen[i] === mine) { headers[i] = true; poke() } },
      preMeta,
    )
      .then((value) => ({ status: 'fulfilled', value }))
      .catch((reason) => ({ status: 'rejected', reason }))
      .then((result) => {
        if (gen[i] !== mine) return
        results[i] = result
        if (result.status === 'fulfilled') {
          // A source that completed is always usable, whatever was decided
          // about it before.
          cut[i] = false
          settled.push(result)
        } else {
          // Nothing of a failed source is worth finishing.
          controllers[i]?.abort()
          if (!cut[i]) settled.push(result)
          // Restart cut sources that no longer have a live cover.
          bases.forEach((_, a) => { if (cut[a] && !hasLiveCover(a)) revive(a) })
        }
        poke()
      })
  }

  function revive(a) {
    if (!cut[a]) return
    cut[a] = false
    noCut[a] = true
    start(a)
  }

  function considerCuts() {
    bases.forEach((_, a) => {
      if (finished || bases[a] !== rawBase || noCut[a] || cut[a] || results[a] || !knownMeta[a]) return
      const coveredBy = bases.some((__, b) => b !== a && knownMeta[b] && alive(b)
        && classifyAdvance(knownMeta[a], knownMeta[b]) !== 'structural')
      if (!coveredBy) return
      cut[a] = true
      controllers[a]?.abort()
      const hedge = startTimer(HEDGE_MS)
      hedges.push(hedge)
      hedge.promise.then(() => {
        if (cut[a] && !winners().length && !covered(a)) revive(a)
      })
    })
  }

  bases.forEach((_, i) => start(i))

  const open = () => tasks.filter((_, i) => !results[i] && !cut[i])

  // Wait for the first complete source; a hedge or a failure may restart a cut
  // one meanwhile. With nothing running and nothing to restart, give up.
  while (!winners().length) {
    const running = open()
    if (!running.length) {
      const stuck = bases.map((_, i) => i).filter((i) => cut[i])
      if (!stuck.length) break
      stuck.forEach((i) => revive(i))
      continue
    }
    await Promise.race([...running, nextEvent()])
  }

  let background = null
  if (winners().length) {
    const mightMatter = (i) => {
      if (results[i] || cut[i]) return false
      if (!knownMeta[i]) return true
      const kind = classifyAdvance(knownMeta[i], bestWinner().meta)
      // When a fresher listener is attached, a structurally newer raw copy
      // will be delivered in the background via onFresher — never freeze the
      // first render for SOURCE_SETTLE_MS waiting on a multi-MB raw transfer.
      if (kind === 'structural' && bases[i] === rawBase && fresherListeners.size > 0) return false
      // Structurally ahead (maybe worth waiting for) or, for a cheap source,
      // lightly ahead. Ties and heartbeats are adopted from the meta instead.
      return kind === 'structural' || (kind === 'light' && bases[i] !== rawBase)
    }
    const settle = startTimer(SOURCE_SETTLE_MS)
    let windowOver = false
    settle.promise.then(() => { windowOver = true })
    while (!windowOver && bases.some((_, i) => mightMatter(i))) {
      await Promise.race([...open(), settle.promise, nextEvent()])
    }
    settle.cancel()

    const winner = bestWinner()
    const late = bases.map((_, i) => i).filter((i) => (
      !results[i] && !cut[i] && knownMeta[i]
      && classifyAdvance(knownMeta[i], winner.meta) === 'structural'
    ))
    if (late.length) {
      background = Promise.all(late.map((i) => tasks[i])).then(() => (
        late.map((i) => results[i]).filter((result) => result?.status === 'fulfilled').map((result) => result.value)
      ))
    }
    // Everything that can no longer be used is cancelled.
    controllers.forEach((c, i) => { if (!late.includes(i)) c?.abort() })
  } else {
    controllers.forEach((c) => c?.abort())
  }
  finished = true
  hedges.forEach((hedge) => hedge.cancel())

  // Newest heartbeat any source reported: the footer shows it, the same way
  // the heartbeat-only revalidation does.
  let heartbeat = null
  knownMeta.forEach((meta) => { if (meta) heartbeat = newerHeartbeat(heartbeat, meta.lastScrapeRun) })

  return { settled, background, heartbeat }
}

// Cheap freshness probe: pull only the small meta.json from every base. It
// does not wait for the slowest base: it stops one settle window after the
// first answer. Which base is worth the heavy download is decided from the
// answers collected by then (see planDownload). Requests still running keep
// going (a late meta can still reveal a structurally newer source once the
// download is done); `close()` cancels them and must always be called.
async function probeMetas() {
  const bases = getDataBases()
  const controllers = bases.map(() => (typeof AbortController === 'undefined' ? null : new AbortController()))
  const finished = bases.map(() => false)
  const metas = bases.map(() => null)
  let answered = false
  const tasks = bases.map((base, i) => (
    fetchJson(`${base}/meta.json`, JSON_FETCH_TIMEOUT_MS, controllers[i]?.signal || null)
      .then((meta) => {
        if (meta && typeof meta === 'object') { metas[i] = meta; answered = true }
      }, () => {})
      .then(() => { finished[i] = true })
  ))
  const open = () => tasks.filter((_, i) => !finished[i])
  const close = () => controllers.forEach((c) => c?.abort())

  try {
    while (open().length && !answered) {
      await Promise.race(open())
    }
    if (answered) {
      const settle = startTimer(SOURCE_SETTLE_MS)
      let windowOver = false
      settle.promise.then(() => { windowOver = true })
      while (open().length && !windowOver) {
        await Promise.race([...open(), settle.promise])
      }
      settle.cancel()
    }
  } catch (error) {
    close()
    throw error
  }

  if (!answered) { close(); return null }
  const heartbeat = () => metas.reduce((best, meta) => (meta ? newerHeartbeat(best, meta.lastScrapeRun) : best), null)
  return { bases, metas, heartbeat, close }
}

// Which bases to download the heavy posts from, best first, given what the
// probe saw. Empty means: nothing worth downloading, adopt the heartbeat only.
//  - STRUCTURAL advance anywhere: the freshest source, except that a cheap
//    (same-origin, compressed) source whose structure is as new is preferred;
//    the raw copy is requested only when it alone carries the new structure.
//  - LIGHT advance only: only a cheap source is downloaded (a new deploy
//    carrying newer likes). A light advance seen only on raw is never worth
//    the 6.6 MB uncompressed file: like counts catch up with the next deploy.
function planDownload(probe, cachedMeta) {
  const rawBase = getRawBase()
  const entries = probe.bases
    .map((base, i) => ({ base, meta: probe.metas[i], cheap: base !== rawBase }))
    .filter((entry) => entry.meta)
    .map((entry) => ({ ...entry, kind: classifyAdvance(entry.meta, cachedMeta) }))
    .filter((entry) => entry.kind !== 'none')
  const freshestOf = (list) => list.reduce((best, entry) => (
    !best || hasPayloadAdvanced({ meta: entry.meta }, { meta: best.meta }) ? entry : best
  ), null)

  const structural = entries.filter((entry) => entry.kind === 'structural')
  if (structural.length) {
    const freshest = freshestOf(structural)
    const asNew = structural.filter((entry) => entry.cheap
      && classifyAdvance(freshest.meta, entry.meta) !== 'structural')
    const first = asNew.length ? freshestOf(asNew) : freshest
    // Fallbacks if the first choice fails: the other advanced sources, cheap first.
    const rest = entries.filter((entry) => entry !== first)
      .sort((a, b) => Number(b.cheap) - Number(a.cheap))
    return [first, ...rest].map((entry) => entry.base)
  }
  const cheapLight = entries.filter((entry) => entry.cheap)
  if (cheapLight.length) return [freshestOf(cheapLight).base]
  return []
}

// Heartbeat-only scraper commits move just meta.lastScrapeRun. They must not
// count as "advanced" (that would re-download the multi-MB posts every cycle),
// but the footer shows that time, so carry the newer value into the cached meta
// without touching the posts or rewriting the persisted cache.
function inflateWithHeartbeat(cached, lastScrapeRun) {
  const payload = inflateCachedPayload(cached)
  if (parseTimestamp(lastScrapeRun) <= parseTimestamp(payload.meta?.lastScrapeRun)) return payload
  const meta = { ...payload.meta, lastScrapeRun }
  cached.meta = { ...cached.meta, lastScrapeRun }
  if (memoryCache?.record === cached && memoryCache.payload) {
    memoryCache.payload = { ...memoryCache.payload, meta }
  }
  return { ...payload, meta }
}

// A source that was structurally ahead but still downloading when the first
// payload resolved. It is delivered to these listeners (the hook) when it
// arrives, through the same path a successful poll uses.
const fresherListeners = new Set()
let backgroundActive = false
let bootstrapPayload = null

function notifyFresher(payload) {
  for (const listener of [...fresherListeners]) {
    try { listener(payload) } catch { /* a broken listener must not stop the others */ }
  }
}

function deliverLateSources(background) {
  backgroundActive = true
  background
    .then((payloads) => {
      const late = payloads.reduce((best, value) => selectFreshestPayload(best, value), null)
      // Compare with whatever the cache holds now (another poll or tab may
      // have moved it); a payload that no longer advances it is dropped.
      const current = getCache()
      if (!late || (current && !hasPayloadAdvanced(late, current))) return
      notifyFresher(inflateCachedPayload(setCache(late)))
    })
    .catch(() => {})
    .finally(() => {
      backgroundActive = false
      if (!inFlight) fresherListeners.clear()
    })
}

// The cached archive with the likes, author rating and avatar of the posts
// before the tail taken from posts.vol.json. A new object: the cached one is
// never changed. Whether the overlay really belongs to the delta is decided by
// mergeRecentIntoCompact's prefix hash over the result, nothing is trusted here.
export function applyVolatileOverlay(compact, overlay) {
  const likes = overlay?.l
  const users = overlay?.u
  if (!Array.isArray(likes) || !users || likes.length > compact.posts.length) return null
  const avatars = Array.isArray(compact.avatars) ? [...compact.avatars] : []
  const avatarIndex = new Map(avatars.map((url, i) => [url, i]))
  const posts = compact.posts.slice()
  for (let i = 0; i < likes.length; i++) {
    const post = posts[i]
    if (!post) return null
    const name = typeof post.a === 'number' && compact.authors ? compact.authors[post.a] : post.a
    const user = Object.prototype.hasOwnProperty.call(users, name ?? '') ? users[name ?? ''] : null
    const rating = Array.isArray(user) ? user[0] : (post.r ?? 0)
    const url = Array.isArray(user) ? user[1] : null
    const avatarMoved = Boolean(url) && avatars[post.v] !== url
    if ((post.l || 0) === likes[i] && (post.r ?? 0) === rating && !avatarMoved) continue
    const next = { ...post, r: rating }
    if (likes[i]) next.l = likes[i]
    else delete next.l
    if (avatarMoved) {
      if (!avatarIndex.has(url)) avatarIndex.set(url, avatars.push(url) - 1)
      next.v = avatarIndex.get(url)
    }
    posts[i] = next
  }
  return { ...compact, avatars, posts }
}

async function tryDeltaDownload(base, baseCompact, knownMeta) {
  if (!baseCompact || !knownMeta?.recentCount) return null
  try {
    const recent = await fetchJson(`${base}/posts.recent.json`, JSON_FETCH_TIMEOUT_MS)
    let merged = mergeRecentIntoCompact(baseCompact, recent, knownMeta)
    // Only when the prefix hash is the one thing in the way: any other refusal
    // (another run's counts or stamp, a tail id the cache lacks) stays as it was.
    if (!merged && recent?.prefixHash != null && mergeRecentIntoCompact(baseCompact, { ...recent, prefixHash: null }, knownMeta)) {
      const overlay = await fetchJson(`${base}/posts.vol.json`, OVERLAY_TIMEOUT_MS)
      const refreshed = applyVolatileOverlay(baseCompact, overlay)
      if (refreshed) merged = mergeRecentIntoCompact(refreshed, recent, knownMeta)
    }
    if (!merged) return null
    return { compact: merged, posts: null, meta: knownMeta, source: base }
  } catch {
    return null
  }
}

async function downloadFrom(bases, { baseCompact = null, knownMetas = null } = {}) {
  let lastError = null
  for (const base of bases) {
    const knownMeta = knownMetas?.get(base) || null
    const delta = await tryDeltaDownload(base, baseCompact, knownMeta)
    if (delta) return { payload: delta, error: null }
    try {
      return { payload: await fetchFromBase(base, null, null, null, knownMeta), error: null }
    } catch (error) {
      lastError = error
    }
  }
  return { payload: null, error: lastError }
}

// Records whose one full-archive retry was already spent in this tab, by
// their `skewedAt` stamp.
const skewFullRetried = new Set()
// When this tab first tried to repair a record (by `skewedAt`): the give-up
// time counts from here, so a hidden or closed tab does not use it up.
const skewFirstTry = new Map()

// A cache record written from a new meta.json and an older posts file looks
// current to every later probe, because the source's meta now equals the
// cached one. Repair it from a source whose meta is not behind the cached
// meta:
//  - the small posts.recent.json delta, on every poll. It carries its own
//    totalPosts, so a copy that is still stale is refused by the merge;
//  - the full archive once, and only after the CDN cache window and within
//    the give-up time of the mismatch, when no delta could be applied. An archive that still lags is not taken.
// Only records marked by setCache are touched: an unmarked record (written by
// an older version, or from a consistent pair) is never "repaired".
//
// When the record's archive and meta are both stamped (generationOf), the
// repair is exact:
//  - a source is asked only if its meta is not older than the cached archive.
//    The archive can be the NEWER side (the edge served the new archive with
//    the old meta.json): then there is nothing to download, and an older pair,
//    however consistent in itself, is never taken;
//  - a meta of the archive's own generation is adopted as it is, no download;
//  - a delta or the full archive is taken only if it carries the stamp of the
//    meta it is stored with. Files without a stamp are refused: they predate
//    the stamped archive in the cache.
//
// Without stamps (files or a record written before the scraper stamped them)
// the rules are the count-based ones: a delta is taken only if it appends
// (appendsToCached). A shorter archive can also be the NEWER side: a post was
// removed and meta.json has not caught up yet. The old delta still merges
// cleanly into it and would bring the removed post back; that record is left
// to the normal path, which replaces it when the meta catches up.
async function healSkewedCache(cached, probe, knownMetas) {
  const since = cached?.skewedAt
  if (!Number.isFinite(since)) return null
  const age = Date.now() - since
  if (age < 0) return null
  if (!skewFirstTry.has(since)) skewFirstTry.set(since, Date.now())
  if (Date.now() - skewFirstTry.get(since) > SKEW_GIVE_UP_MS) return null
  const rawBase = getRawBase()
  let bases = probe.bases
    .filter((base, i) => probe.metas[i] && !hasPayloadAdvanced({ meta: cached.meta }, { meta: probe.metas[i] }))
    .sort((x, y) => Number(x === rawBase) - Number(y === rawBase))
  const archiveStamp = generationOf(cached.compact)
  const exact = archiveStamp != null && generationOf(cached.meta) != null
  if (exact) {
    const stampAt = (base) => generationOf(knownMetas.get(base))
    bases = bases.filter((base) => stampAt(base) != null && stampAt(base) >= archiveStamp)
    if (!bases.length) return null
    const caughtUp = bases.find((base) => stampAt(base) === archiveStamp)
    if (caughtUp) return { compact: cached.compact, posts: null, meta: knownMetas.get(caughtUp), source: caughtUp }
  }
  // Stamped mode: the result is the archive of exactly the meta it comes with.
  const ofItsMeta = (payload) => generationOf(payload.compact) != null
    && generationOf(payload.compact) === generationOf(payload.meta)
  for (const base of bases) {
    const delta = await tryDeltaDownload(base, cached.compact, knownMetas.get(base))
    if (delta && (exact ? ofItsMeta(delta) : appendsToCached(cached.compact, delta.compact))) return delta
  }
  // An old record gets the small repair only: were the origins still out of step, every page load would
  // otherwise download the whole archive again.
  if (age < SKEW_FULL_RETRY_MS || age > SKEW_GIVE_UP_MS || skewFullRetried.has(since)) return null
  skewFullRetried.add(since)
  for (const base of bases) {
    const full = await fetchFromBase(base, null, null, null, knownMetas.get(base)).catch(() => null)
    if (full && !full.skewed && (!exact || ofItsMeta(full))) return full
  }
  return null
}

// The ordinary update never swaps the stored archive for an older one. When
// several scraper runs fall into one CDN window, the freshest meta.json can
// arrive with an archive, or with a small file that still applies, of a run
// BEFORE the one already stored. Counts cannot see that; the stamps can. The
// newer meta is then stored with the archive the reader already has: the
// pair does not match, so the record is marked and healSkewedCache brings
// the archive of that meta when a source has it. Nothing is asked for here,
// only what is stored changes. Without a stamp on both archives the payload
// is taken as it comes.
function keepNewerArchive(payload, cached) {
  const stored = generationOf(cached?.compact)
  const offered = generationOf(payload?.compact)
  if (stored == null || offered == null || offered >= stored) return payload
  const kept = { compact: cached.compact, posts: null, meta: payload.meta, source: payload.source }
  if (postsMismatchMeta(kept.meta, kept.compact, null)) kept.skewed = true
  return kept
}

// True when `healed` is the cached archive plus posts after its last one:
// every cached post keeps its position and nothing is inserted before the end.
function appendsToCached(cachedCompact, healedCompact) {
  const before = cachedCompact?.posts
  const after = healedCompact?.posts
  if (!Array.isArray(before) || !Array.isArray(after) || after.length <= before.length) return false
  for (let i = 0; i < before.length; i++) {
    if (String(after[i]?.i) !== String(before[i]?.i)) return false
  }
  return true
}

async function revalidateStaleCache(cached) {
  const probe = await probeMetas().catch(() => null)
  if (!probe) return null
  try {
    const knownMetas = new Map()
    probe.bases.forEach((base, i) => { if (probe.metas[i]) knownMetas.set(base, probe.metas[i]) })
    const plan = planDownload(probe, cached.meta)
    if (!plan.length) {
      const healed = await healSkewedCache(cached, probe, knownMetas)
      if (healed) {
        return { payload: inflateCachedPayload(setCache(withHeartbeat(healed, probe.heartbeat()))), changed: true }
      }
      // Refresh this tab's TTL without serializing/writing the multi-MB posts
      // again. A page reload may revalidate meta once, which is cheap.
      if (memoryCache?.record === cached) {
        memoryCache.validatedAt = Date.now()
      }
      cached.stale = false
      const prevBeat = parseTimestamp(cached.meta?.lastScrapeRun)
      const nextBeat = parseTimestamp(probe.heartbeat())
      return {
        payload: inflateWithHeartbeat(cached, probe.heartbeat()),
        changed: nextBeat > prevBeat,
      }
    }
    // Only the chosen base is downloaded, not every source.
    const rawBase = getRawBase()
    const cheapFirst = (list) => list.sort((x, y) => Number(x === rawBase) - Number(y === rawBase))
    let { payload } = await downloadFrom(plan, { baseCompact: cached.compact, knownMetas })
    const tried = [...plan]
    // A source whose meta missed the probe window may carry newer
    // structure than what was just downloaded (or than the cache, when
    // every planned base failed): try those too, cheap ones first.
    const reference = payload?.meta || cached.meta
    const structuralSeen = probe.metas.some((meta) => meta && classifyAdvance(meta, cached.meta) === 'structural')
    const late = probe.bases.filter((base, i) => !tried.includes(base)
      && (probe.metas[i] ? classifyAdvance(probe.metas[i], reference) === 'structural' : (!payload && structuralSeen)))
    if (late.length) {
      probe.bases.forEach((base, i) => { if (probe.metas[i]) knownMetas.set(base, probe.metas[i]) })
      const extra = (await downloadFrom(cheapFirst(late), { baseCompact: payload?.compact || cached.compact, knownMetas })).payload
      if (extra) payload = selectFreshestPayload(payload, extra)
    }
    if (payload) {
      const next = withHeartbeat(keepNewerArchive(payload, cached), probe.heartbeat())
      if (selectFreshestPayload(next, cached) === next) {
        return { payload: inflateCachedPayload(setCache(next)), changed: true }
      }
    }
    return { payload: inflateCachedPayload(cached), changed: false }
  } finally {
    probe.close()
  }
}

// Hydrates the full archive in the background after a fast progressive
// bootstrap from posts.recent.json. Prefers fast Brotli same-origin posts.min.json
// plus a tiny gzipped delta from raw/posts.recent.json so a cold visitor never
// downloads the 6+ MB uncompressed raw/posts.min.json when within the recent window.
function hydrateFullInBackground(sameOriginBase, sameMeta) {
  backgroundActive = true
  const rawBase = getRawBase()
  const bases = getDataBases()
  const otherBases = bases.filter((b) => b !== sameOriginBase)

  ;(async () => {
    const sameTask = fetchFromBase(sameOriginBase, null, null, null, sameMeta).catch(() => null)
    const otherControllers = otherBases.map(() => (typeof AbortController === 'undefined' ? null : new AbortController()))
    const otherMetas = otherBases.map((base) => ({ base, meta: null }))
    const otherMetaTasks = otherBases.map((base, i) => (
      fetchJson(`${base}/meta.json`, JSON_FETCH_TIMEOUT_MS, otherControllers[i]?.signal || null)
        .then((meta) => { if (meta && typeof meta === 'object') otherMetas[i].meta = meta })
        .catch(() => {})
    ))

    const samePayload = await sameTask
    if (otherMetaTasks.length) {
      const settle = startTimer(SOURCE_SETTLE_MS)
      await Promise.race([Promise.all(otherMetaTasks), settle.promise])
      settle.cancel()
      otherControllers.forEach((c) => c?.abort())
    }

    let heartbeat = sameMeta?.lastScrapeRun || null
    for (const entry of otherMetas) {
      if (entry.meta) heartbeat = newerHeartbeat(heartbeat, entry.meta.lastScrapeRun)
    }

    let bestPayload = samePayload
    let deliveredSame = false
    if (samePayload?.compact) {
      const ahead = otherMetas
        .filter((entry) => entry.meta && classifyAdvance(entry.meta, samePayload.meta) === 'structural')
        .sort((a, b) => Number(a.base === rawBase) - Number(b.base === rawBase))
      for (const entry of ahead) {
        const delta = await tryDeltaDownload(entry.base, samePayload.compact, entry.meta)
        if (delta) {
          bestPayload = selectFreshestPayload(bestPayload, delta)
          break
        }
        // Falling back to a slow multi-MB full download from raw: hydrate and
        // persist same-origin's complete archive right now so search, full
        // pagination and IndexedDB caching do not wait for the heavy raw transfer.
        if (!deliveredSame) {
          const sameWithBeat = withHeartbeat(samePayload, heartbeat)
          notifyFresher(inflateCachedPayload(setCache(sameWithBeat)))
          deliveredSame = true
        }
        const full = await fetchFromBase(entry.base, null, null, null, entry.meta).catch(() => null)
        if (full) {
          bestPayload = selectFreshestPayload(bestPayload, full)
          break
        }
      }
    } else {
      // Same-origin full archive failed: fall back to other sources.
      const knownMetas = new Map()
      for (const entry of otherMetas) {
        if (entry.meta) knownMetas.set(entry.base, entry.meta)
      }
      const fallback = await downloadFrom(otherBases, { knownMetas })
      if (fallback.payload) bestPayload = fallback.payload
    }

    if (bestPayload && !(deliveredSame && bestPayload === samePayload)) {
      bestPayload = withHeartbeat(bestPayload, heartbeat)
      const current = getCache()
      if (!current || hasPayloadAdvanced(bestPayload, current) || parseTimestamp(bestPayload.meta?.lastScrapeRun) > parseTimestamp(current.meta?.lastScrapeRun)) {
        notifyFresher(inflateCachedPayload(setCache(bestPayload)))
      } else if (!deliveredSame) {
        // Another tab already persisted an equal/fresher full archive while
        // this tab was still on the partial bootstrap: deliver it so this tab
        // exits `isPartial` cleanly.
        notifyFresher(inflateCachedPayload(current))
      }
    }
  })()
    .catch(() => {})
    .finally(() => {
      bootstrapPayload = null
      backgroundActive = false
      if (!inFlight) fresherListeners.clear()
    })
}

async function loadPublicData({ staleWhileRevalidate = false, progressive = false } = {}) {
  let cached = getCache()
  // Fast exit before awaiting IndexedDB when a cold progressive bootstrap is
  // already hydrating in the background.
  if (!cached && backgroundActive && bootstrapPayload) {
    return bootstrapPayload
  }
  if ((!cached || cached.stale) && hasIndexedDb() && !memoryCache?.fromIdb) {
    const idbRecord = await readIdbCache()
    // Re-read synchronous cache after awaiting IDB in case background SWR or
    // hydration completed while the IDB transaction was in flight.
    const latestCached = getCache()
    if (latestCached && (!cached || hasPayloadAdvanced(latestCached, cached) || latestCached !== cached)) {
      cached = latestCached
    }
    if (idbRecord && (!cached || hasPayloadAdvanced(idbRecord, cached))) {
      const age = Date.now() - idbRecord.ts
      idbRecord.stale = !(age >= -CLOCK_SKEW_TOLERANCE_MS && age < CACHE_TTL)
      memoryCache = { raw: memoryCache?.raw ?? null, record: idbRecord, validatedAt: idbRecord.ts, payload: null, fromIdb: true }
      cached = idbRecord
    }
  }
  const cachedPayload = cached ? inflateCachedPayload(cached) : null

  if (cachedPayload && !cachedPayload.stale) return cachedPayload
  // The first render was resolved from one source while a structurally newer
  // one or full hydration is still arriving: do not start a second download.
  if (backgroundActive && (cachedPayload || bootstrapPayload)) {
    return cachedPayload || bootstrapPayload
  }

  // Stale cache but posts already in hand: on initial mount (SWR), return the
  // cached snapshot immediately so returning visitors never see a multi-second
  // spinner, and revalidate silently in the background.
  if (cached && (cached.compact || cached.posts) && cached.meta) {
    if (staleWhileRevalidate && fresherListeners.size > 0) {
      backgroundActive = true
      revalidateStaleCache(cached)
        .then((res) => {
          if (res?.changed && res.payload) notifyFresher(res.payload)
        })
        .catch(() => {})
        .finally(() => {
          backgroundActive = false
          if (!inFlight) fresherListeners.clear()
        })
      return cachedPayload
    }
    const revalidated = await revalidateStaleCache(cached)
    if (revalidated) return revalidated.payload
  }

  // Cold load with no cache: fetch same-origin meta.json + posts.recent.json
  // in parallel under a tight timeout (~2.5s), then hydrate the full archive
  // in the background without blocking first paint. Using cache:'default' on
  // the preloaded meta.json lets Blink reuse <link rel="preload"> cleanly
  // (Vercel sends max-age=0, must-revalidate so freshness is preserved).
  let preloadedMetas = null
  if (!cachedPayload && progressive && fresherListeners.size > 0) {
    const sameOriginBase = getSameOriginBase()
    if (sameOriginBase && getDataBases().includes(sameOriginBase)) {
      const [sameMeta, recent] = await Promise.all([
        fetchJson(`${sameOriginBase}/meta.json`, BOOTSTRAP_TIMEOUT_MS, null, BOOTSTRAP_TIMEOUT_MS, null, 'default').catch(() => null),
        fetchJson(`${sameOriginBase}/posts.recent.json`, BOOTSTRAP_TIMEOUT_MS).catch(() => null),
      ])
      if (sameMeta && typeof sameMeta === 'object') {
        preloadedMetas = new Map([[sameOriginBase, sameMeta]])
        if (sameMeta.recentCount > 0 && recent && Array.isArray(recent.posts) && recent.posts.length > 0) {
          const partial = expandRecentPayload(recent, sameMeta, sameOriginBase)
          bootstrapPayload = partial
          hydrateFullInBackground(sameOriginBase, sameMeta)
          return partial
        }
      }
    }
  }

  let lastError = null
  let freshestNetworkPayload = null

  const { settled, background, heartbeat } = await collectNetworkPayloads({ preloadedMetas })

  for (const result of settled) {
    if (result.status === 'fulfilled') {
      freshestNetworkPayload = selectFreshestPayload(freshestNetworkPayload, result.value)
      continue
    }

    lastError = result.reason
  }

  freshestNetworkPayload = withHeartbeat(freshestNetworkPayload, heartbeat)
  const latestBeforeWrite = getCache() || cached
  const freshestPayload = selectFreshestPayload(freshestNetworkPayload, latestBeforeWrite)

  if (freshestNetworkPayload && freshestPayload === freshestNetworkPayload) {
    const inflated = inflateCachedPayload(setCache(freshestPayload))
    if (background) deliverLateSources(background)
    return inflated
  }

  if (background) deliverLateSources(background)
  if (latestBeforeWrite) return inflateCachedPayload(latestBeforeWrite)
  if (cachedPayload) return cachedPayload

  throw lastError || new Error('Failed to load tracker data from every configured source')
}

// `onFresher(payload)` is called later whenever a structurally newer source or
// background full-archive hydration finishes (may fire up to twice on a cold
// progressive load if same-origin hydrates first and raw full fallback follows).
export function fetchPublicData({ onFresher = null, staleWhileRevalidate = false, progressive = false } = {}) {
  if (typeof onFresher === 'function') fresherListeners.add(onFresher)
  // Initial mount, visibility changes and manual refresh can overlap. Share
  // one source selection/download, and allow another attempt after failure.
  if (!inFlight) {
    inFlight = loadPublicData({ staleWhileRevalidate, progressive }).finally(() => {
      inFlight = null
      if (!backgroundActive) fresherListeners.clear()
    })
  }
  return inFlight
}

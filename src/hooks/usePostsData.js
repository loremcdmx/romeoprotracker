import { useCallback, useEffect, useRef, useState } from 'react'
import { fetchPublicData } from '../storage.js'
import { dedupBrHistory, ROMEO_RE } from '../utils.js'

const POLL_INTERVAL_MS = 2 * 60 * 1000
const BR_MATCH_WINDOW_SEC = 2 * 60 * 60

function findNearestBrEntry(brByTs, ts) {
  let lo = 0
  let hi = brByTs.length - 1
  while (lo < hi) {
    const mid = (lo + hi) >> 1
    if ((brByTs[mid].timestamp || 0) < ts) lo = mid + 1
    else hi = mid
  }
  let best = brByTs[lo]
  let bestDiff = Math.abs((best.timestamp || 0) - ts)
  if (lo > 0) {
    const prev = brByTs[lo - 1]
    const prevDiff = Math.abs((prev.timestamp || 0) - ts)
    if (prevDiff < bestDiff) {
      best = prev
      bestDiff = prevDiff
    }
  }
  return bestDiff < BR_MATCH_WINDOW_SEC ? best : null
}

function enrichPosts(posts, meta) {
  if (meta?.brHistory?.length) {
    meta.brHistory = dedupBrHistory(meta.brHistory)
  }

  const brHistory = meta?.brHistory
  if (!brHistory?.length || !posts?.length) return

  const brById = new Map()
  for (let i = 0; i < brHistory.length; i++) {
    const entry = brHistory[i]
    if (entry.id) brById.set(entry.id, entry)
  }
  const brByTs = [...brHistory].sort((a, b) => (a.timestamp || 0) - (b.timestamp || 0))

  for (let i = 0; i < posts.length; i++) {
    const post = posts[i]
    if (!ROMEO_RE.test(post.author) || post.brAfter != null) continue

    const byId = brById.get(post.id)
    if (byId) {
      post.brAfter = byId.brAfter
      continue
    }

    if (!post.timestamp) continue

    const best = findNearestBrEntry(brByTs, post.timestamp)
    if (best) {
      post.brAfter = best.brAfter
    }
  }
}

export function usePostsData() {
  const knownIdsRef = useRef(null)
  const wasPartialRef = useRef(false)
  const partialMaxTsRef = useRef(0)
  const latestPostsRef = useRef([])
  const latestMetaRef = useRef(null)
  // Mirror of `error` so no-op polls never call setError(null) on an already
  // null state — React 18 may still render once for a same-value update, which
  // defeated the no-op fast path on the first poll.
  const errorRef = useRef(null)
  const [posts, setPosts] = useState([])
  const [meta, setMeta] = useState(null)
  const [loading, setLoading] = useState(true)
  const [isPartial, setIsPartial] = useState(false)
  const [totalAuthors, setTotalAuthors] = useState(null)
  const [topPosts, setTopPosts] = useState(null)
  const [error, setError] = useState(null)
  const [newPostIds, setNewPostIds] = useState([])

  // Applies a payload from fetchPublicData. Used by every poll and by a late
  // fresher source of the first load, so both behave the same: unseen posts
  // are tracked, nothing flashes and `loading` is not touched.
  const applyPayload = useCallback((payload, { silent }) => {
    const {
      posts: nextPosts = [],
      topPosts: nextTopPosts = null,
      meta: nextMeta = {},
      partial = false,
      totalAuthors: nextTotalAuthors = null,
    } = payload

    // Storage preserves these references only for the same cached payload.
    // Timestamp/count signatures alone miss bankroll-history corrections
    // that the storage freshness rules already know how to detect.
    const samePosts = nextPosts === latestPostsRef.current
    if (silent && knownIdsRef.current && samePosts && nextMeta === latestMetaRef.current && Boolean(partial) === wasPartialRef.current) {
      if (errorRef.current) { errorRef.current = null; setError(null) }
      return { posts: latestPostsRef.current, meta: latestMetaRef.current }
    }
    if (!samePosts || nextMeta?.brHistory !== latestMetaRef.current?.brHistory) {
      enrichPosts(nextPosts, nextMeta)
    }

    if (partial) {
      wasPartialRef.current = true
      let maxTs = 0
      for (let i = 0; i < nextPosts.length; i++) {
        const ts = nextPosts[i].timestamp || 0
        if (ts > maxTs) maxTs = ts
      }
      partialMaxTsRef.current = maxTs
      knownIdsRef.current = new Set(nextPosts.map((post) => post.id))
      setIsPartial(true)
      setTotalAuthors(Number.isFinite(nextTotalAuthors) ? nextTotalAuthors : null)
      setTopPosts(Array.isArray(nextTopPosts) && nextTopPosts.length ? nextTopPosts : null)
    } else if (wasPartialRef.current) {
      // Full archive hydration over an initial progressive recent-posts
      // bootstrap: older historical posts hydrate silently, while any post
      // genuinely newer than (or posted in the same second as) the bootstrap
      // watermark still surfaces as unseen.
      const watermark = partialMaxTsRef.current
      const freshIds = []
      const nextKnown = new Set()
      for (let i = 0; i < nextPosts.length; i++) {
        const post = nextPosts[i]
        if (!knownIdsRef.current.has(post.id) && (post.timestamp || 0) >= watermark) {
          freshIds.push(post.id)
        } else {
          nextKnown.add(post.id)
        }
      }
      knownIdsRef.current = nextKnown
      wasPartialRef.current = false
      partialMaxTsRef.current = 0
      setIsPartial(false)
      setTotalAuthors(null)
      setTopPosts(null)
      if (freshIds.length) {
        setNewPostIds((prev) => {
          if (prev.length === freshIds.length && prev.every((id, i) => id === freshIds[i])) return prev
          return freshIds
        })
      }
    } else if (knownIdsRef.current) {
      if (!samePosts) {
        const freshIds = nextPosts
          .filter((post) => !knownIdsRef.current.has(post.id))
          .map((post) => post.id)
        setNewPostIds((prev) => {
          if (prev.length === freshIds.length && prev.every((id, i) => id === freshIds[i])) return prev
          return freshIds
        })
      }
    } else {
      knownIdsRef.current = new Set(nextPosts.map((post) => post.id))
    }

    latestPostsRef.current = nextPosts
    latestMetaRef.current = nextMeta
    if (!samePosts) setPosts(nextPosts)
    setMeta(nextMeta)
    if (errorRef.current) { errorRef.current = null; setError(null) }
    return { posts: nextPosts, meta: nextMeta }
  }, [])

  // A source that was structurally ahead of the first render finished later.
  const mountedRef = useRef(true)
  const lateRef = useRef(null)
  const onFresher = useCallback((payload) => {
    if (!mountedRef.current) return
    // Not applied yet (the first load is still being handed over): keep it
    // and apply it right after.
    if (!knownIdsRef.current) { lateRef.current = payload; return }
    applyPayload(payload, { silent: true })
  }, [applyPayload])

  const loadData = useCallback(async ({ silent = false } = {}) => {
    const isInitialLoad = !silent && latestMetaRef.current == null
    if (!silent) {
      if (errorRef.current) { errorRef.current = null; setError(null) }
      // Retry from the error screen: nothing is loaded yet, so show the
      // loading state. Without it the page falls through to the dashboard with
      // no data (BR 0, "run the scraper") until the request finishes.
      if (isInitialLoad) setLoading(true)
    }

    try {
      const payload = await fetchPublicData({
        onFresher,
        staleWhileRevalidate: isInitialLoad,
        progressive: isInitialLoad,
      })
      if (!mountedRef.current) return { posts: latestPostsRef.current, meta: latestMetaRef.current }
      const applied = applyPayload(payload, { silent })
      if (lateRef.current) {
        const late = lateRef.current
        lateRef.current = null
        applyPayload(late, { silent: true })
      }
      return applied
    } catch (err) {
      const nextError = err instanceof Error ? err : new Error('Failed to load tracker data')
      if (mountedRef.current && (!silent || latestPostsRef.current.length === 0)) {
        errorRef.current = nextError
        setError(nextError)
      }
      throw nextError
    } finally {
      if (!silent && mountedRef.current) setLoading(false)
    }
  }, [applyPayload, onFresher])

  useEffect(() => {
    mountedRef.current = true
    let intervalId = null

    const start = () => {
      if (intervalId) return
      intervalId = setInterval(() => {
        loadData({ silent: true }).catch(() => {})
      }, POLL_INTERVAL_MS)
    }

    const stop = () => {
      if (!intervalId) return
      clearInterval(intervalId)
      intervalId = null
    }

    const onVisibility = () => {
      if (document.hidden) {
        stop()
        return
      }

      loadData({ silent: true }).catch(() => {})
      start()
    }

    loadData().catch(() => {})
    start()
    document.addEventListener('visibilitychange', onVisibility)

    return () => {
      mountedRef.current = false
      stop()
      document.removeEventListener('visibilitychange', onVisibility)
    }
  }, [loadData])

  // Hides a failure message the reader has seen (the inline strip over a
  // dashboard that is already loaded). A later failed refresh sets it again.
  const dismissError = useCallback(() => {
    if (errorRef.current) { errorRef.current = null; setError(null) }
  }, [])

  const clearNewPosts = useCallback((sourcePosts) => {
    const currentPosts = sourcePosts || latestPostsRef.current
    knownIdsRef.current = new Set((currentPosts || []).map((post) => post.id))
    setNewPostIds([])
  }, [])

  return {
    posts,
    topPosts,
    meta,
    loading,
    isPartial,
    totalAuthors,
    error,
    newPostIds,
    refresh: loadData,
    dismissError,
    clearNewPosts,
  }
}

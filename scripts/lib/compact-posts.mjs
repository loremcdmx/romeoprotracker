// Compact post serialization shared between scripts/scrape.mjs and
// scripts/sync-static-data.mjs. Keep the compact schema in sync with
// src/storage.js expandPosts() and mergeRecentIntoCompact().

export const RECENT_TAIL_COUNT = 250
const TOP_PER_WINDOW = 12

// Deterministic 32-bit FNV-1a hash over compact posts[0 .. count - 1].
// Detects any edit, translation, like/rating update, or BR re-extraction to
// posts older than tailStartId so mergeRecentIntoCompact() falls back to full
// posts.min.json instead of persisting a stale prefix in IndexedDB.
export function hashCompactPrefix(compactPosts, count) {
  // The running hash lives in a local of this function (passed through mixInt/mixStr
  // and returned) instead of a variable captured by closures: same FNV-1a bytes in
  // the same order, so the value is unchanged, but about 6x faster on the real archive.
  let h = 0x811c9dc5
  const end = Math.min(count, compactPosts?.length || 0)
  h = mixInt(h, end)
  for (let i = 0; i < end; i++) {
    const p = compactPosts[i]
    if (!p) continue
    h = mixStr(h, p.i)
    h = mixInt(h, p.t)
    h = mixInt(h, p.l || 0)
    h = mixInt(h, p.r ?? 0)
    h = mixInt(h, p.ba ?? -1)
    h = mixInt(h, p.bb ?? -1)
    h = mixInt(h, p.sr ?? -1)
    h = mixInt(h, p.p?.length || 0)
    h = mixInt(h, p.vd?.length || 0)
    h = mixStr(h, p.x)
    h = mixStr(h, p.te)
    h = mixStr(h, p.ts)
    if (p.rm) h = mixStr(h, JSON.stringify(p.rm))
  }
  return (h >>> 0).toString(16).padStart(8, '0')
}

const FNV_PRIME = 0x01000193

function mixInt(h, n) {
  const v = Number.isFinite(n) ? (n | 0) : 0
  h = Math.imul(h ^ (v & 0xff), FNV_PRIME)
  h = Math.imul(h ^ ((v >>> 8) & 0xff), FNV_PRIME)
  h = Math.imul(h ^ ((v >>> 16) & 0xff), FNV_PRIME)
  return Math.imul(h ^ ((v >>> 24) & 0xff), FNV_PRIME)
}

function mixStr(h, s) {
  if (!s) return mixInt(h, 0)
  const str = String(s)
  const len = str.length
  h = mixInt(h, len)
  for (let i = 0; i < len; i++) h = Math.imul(h ^ str.charCodeAt(i), FNV_PRIME)
  return h
}

function createInterner() {
  const map = new Map()
  const intern = (value) => {
    let idx = map.get(value)
    if (idx === undefined) {
      idx = map.size
      map.set(value, idx)
    }
    return idx
  }
  return { map, intern }
}

function toCompactPost(p, internAuthor, internAvatar, internRegData) {
  const o = {
    i: p.id,
    a: p.author != null ? internAuthor(p.author) : '',
    t: p.timestamp,
  }
  if (p.likes) o.l = p.likes
  if (p.text) o.x = p.text
  if (p.avatar) o.v = internAvatar(p.avatar)
  if (p.rating != null) o.r = p.rating
  if (p.msgCount) o.m = p.msgCount
  if (p.regData) o.g = internRegData(p.regData)
  if (p.images?.length) o.p = p.images
  if (p.videos?.length) o.vd = p.videos
  if (p.brAfter != null) o.ba = p.brAfter
  if (p.brBefore != null) o.bb = p.brBefore
  if (p.sessionResult != null) o.sr = p.sessionResult
  if (p.rooms) o.rm = p.rooms
  if (p.translations?.en) o.te = p.translations.en
  if (p.translations?.es) o.ts = p.translations.es
  return o
}

// Generation stamp. meta.json, posts.min.json and posts.recent.json are cached
// by the CDN one by one, so a reader can receive files written by different
// scraper runs. The scraper therefore writes the meta.postsChangedAt of its run
// (it moves exactly when the posts hash moves) at the top level of both posts
// files; src/storage.js compares the three values instead of guessing from the
// post counts. An ISO time, so the client also knows which file is the newer
// one. The key is additive: clients that predate it ignore it, and neither the
// compact post format nor prefixHash depends on it. No stamp, no key.
export function buildCompactPosts(merged, { postsChangedAt = null } = {}) {
  const avatars = createInterner()
  const authors = createInterner()
  const regData = createInterner()
  const compactPosts = merged.map((p) =>
    toCompactPost(p, authors.intern, avatars.intern, regData.intern)
  )
  return {
    ...(postsChangedAt ? { postsChangedAt } : {}),
    avatars: [...avatars.map.keys()],
    authors: [...authors.map.keys()],
    regData: [...regData.map.keys()],
    posts: compactPosts,
  }
}

function collectTopExtras(compactPosts, tailIds, limit = TOP_PER_WINDOW) {
  let maxTs = 0
  for (let i = 0; i < compactPosts.length; i++) {
    const ts = compactPosts[i].t || 0
    if (ts > maxTs) maxTs = ts
  }
  const cutoffs = [0, maxTs - 2592000, maxTs - 604800, maxTs - 86400]
  const byLikes = compactPosts
    .filter((p) => (p.l || 0) >= 1)
    .sort((a, b) => (b.l || 0) - (a.l || 0))

  const seen = new Set(tailIds)
  const extras = []
  for (const cutoff of cutoffs) {
    let picked = 0
    for (let i = 0; i < byLikes.length && picked < limit; i++) {
      const p = byLikes[i]
      if ((p.t || 0) < cutoff) continue
      picked++
      if (!seen.has(p.i)) {
        seen.add(p.i)
        extras.push(p)
      }
    }
  }
  return extras
}

function reindexCompactPost(p, src, internAuthor, internAvatar, internRegData) {
  const o = { ...p }
  if (typeof p.a === 'number' && Array.isArray(src.authors)) {
    const author = src.authors[p.a]
    o.a = author != null ? internAuthor(author) : ''
  }
  if (p.v != null && Array.isArray(src.avatars)) {
    const avatar = src.avatars[p.v]
    if (avatar != null) o.v = internAvatar(avatar)
    else delete o.v
  }
  if (typeof p.g === 'number' && Array.isArray(src.regData)) {
    const reg = src.regData[p.g]
    if (reg != null) o.g = internRegData(reg)
    else delete o.g
  }
  return o
}

export function buildRecentFromCompact(compactData, { tailCount = RECENT_TAIL_COUNT } = {}) {
  const allPosts = Array.isArray(compactData?.posts) ? compactData.posts : []
  const authorSet = new Set()
  const srcAuthors = Array.isArray(compactData?.authors) ? compactData.authors : null
  for (let i = 0; i < allPosts.length; i++) {
    const rawAuthor = typeof allPosts[i].a === 'number' && srcAuthors ? srcAuthors[allPosts[i].a] : allPosts[i].a
    const trimmed = String(rawAuthor || '').trim()
    if (trimmed) authorSet.add(trimmed.toLowerCase())
  }

  const tail = allPosts.slice(-tailCount)
  const prefixCount = allPosts.length - tail.length
  const prefixHash = hashCompactPrefix(allPosts, prefixCount)
  const tailIds = new Set(tail.map((p) => p.i))
  const topExtras = collectTopExtras(allPosts, tailIds)

  const avatars = createInterner()
  const authors = createInterner()
  const regData = createInterner()

  const recentPosts = tail.map((p) =>
    reindexCompactPost(p, compactData, authors.intern, avatars.intern, regData.intern)
  )
  const topPosts = topExtras.map((p) =>
    reindexCompactPost(p, compactData, authors.intern, avatars.intern, regData.intern)
  )

  return {
    version: 1,
    totalPosts: allPosts.length,
    totalAuthors: authorSet.size,
    tailStartId: recentPosts.length ? recentPosts[0].i : null,
    prefixHash,
    // The slice is the same generation as the archive it was cut from.
    ...(compactData?.postsChangedAt ? { postsChangedAt: compactData.postsChangedAt } : {}),
    avatars: [...avatars.map.keys()],
    authors: [...authors.map.keys()],
    regData: [...regData.map.keys()],
    posts: recentPosts,
    topPosts,
  }
}

// data/posts.vol.json: what the twice-daily full scan rewrites on thousands of
// old posts and so fails the prefix hash of every cached archive. `l` is the
// likes of every post before the recent tail, by position; `u` maps an author to
// [rating, avatar URL], which the forum keeps per author (the avatar is not in
// the hash, the full download used to be what refreshed it). No header of its
// own on purpose: src/storage.js accepts the result only if it then matches
// recent.prefixHash, so a stale or foreign file is refused there.
export function buildVolatileOverlay(compactData, { tailCount = RECENT_TAIL_COUNT } = {}) {
  const allPosts = Array.isArray(compactData?.posts) ? compactData.posts : []
  const prefix = allPosts.slice(0, Math.max(0, allPosts.length - tailCount))
  const authors = new Map()
  for (const p of prefix) {
    const name = typeof p.a === 'number' && compactData.authors ? compactData.authors[p.a] : p.a
    const avatar = p.v != null ? compactData.avatars?.[p.v] : null
    authors.set(name ?? '', [p.r ?? 0, avatar ?? null])
  }
  return { l: prefix.map((p) => p.l || 0), u: Object.fromEntries(authors) }
}

import { describe, expect, it } from 'vitest'
import { buildCompactPosts, buildRecentFromCompact, hashCompactPrefix } from './lib/compact-posts.mjs'
import { baseMeta, pageHtml, runScrape, storedPost } from './test-support/scrape-sandbox.mjs'

describe('compact-posts recent builder', () => {
  it('builds a compact recent slice with exact totalPosts, totalAuthors, tailStartId, prefixHash and topPosts without duplicates', () => {
    const posts = Array.from({ length: 300 }, (_, i) => ({
      id: String(1000 + i),
      author: i % 10 === 0 ? 'Romeopro' : `User${i % 40}`,
      timestamp: 1_700_000_000 + i * 3600,
      likes: i === 5 ? 999 : i === 12 ? 500 : (i % 7),
      text: `body ${i}`,
      avatar: `/img/av-${i % 15}.png`,
      rating: 10,
      msgCount: 5,
      regData: '2020',
    }))

    const compact = buildCompactPosts(posts)
    const recent = buildRecentFromCompact(compact, { tailCount: 50 })

    expect(recent.totalPosts).toBe(300)
    expect(recent.totalAuthors).toBe(37)
    expect(recent.posts).toHaveLength(50)
    expect(recent.tailStartId).toBe('1250')
    expect(recent.prefixHash).toBe(hashCompactPrefix(compact.posts, 250))
    expect(recent.posts[recent.posts.length - 1].i).toBe('1299')

    const tailIds = new Set(recent.posts.map((p) => p.i))
    expect(recent.topPosts.some((p) => p.i === '1005')).toBe(true)
    expect(recent.topPosts.some((p) => p.i === '1012')).toBe(true)
    expect(recent.topPosts.every((p) => !tailIds.has(p.i))).toBe(true)

    // Mutating an older prefix post changes prefixHash
    compact.posts[0].l = 777
    expect(hashCompactPrefix(compact.posts, 250)).not.toBe(recent.prefixHash)
  })

  it('handles small (< tailCount) and empty post arrays cleanly', () => {
    const empty = buildRecentFromCompact(buildCompactPosts([]))
    expect(empty.totalPosts).toBe(0)
    expect(empty.totalAuthors).toBe(0)
    expect(empty.tailStartId).toBeNull()
    expect(empty.posts).toEqual([])
    expect(empty.topPosts).toEqual([])

    const small = buildRecentFromCompact(buildCompactPosts([
      { id: '1', author: 'Romeopro', timestamp: 1000, likes: 5, text: 'hi' },
    ]))
    expect(small.totalPosts).toBe(1)
    expect(small.totalAuthors).toBe(1)
    expect(small.tailStartId).toBe('1')
    expect(small.posts).toHaveLength(1)
    expect(small.topPosts).toEqual([])
  })

  it('normal scraper run writes data/posts.recent.json, stamps meta.recentCount, and stages it in gitFiles', () => {
    const existing = [storedPost({ id: '1', timestamp: 1_700_000_000, text: 'old post' })]
    const page0 = pageHtml([
      { id: '1', ts: 1_700_000_000, html: 'old post' },
      { id: '2', ts: 1_700_000_100, html: 'new post', likes: 5 },
    ], 20)
    const r = runScrape({
      posts: existing,
      meta: baseMeta({ totalPosts: 1 }),
      pages: { 0: page0, 20: page0 },
      args: ['--no-push'],
    })
    try {
      expect(r.status).toBe(0)
      expect(r.recent).not.toBeNull()
      expect(r.recent.totalPosts).toBe(2)
      expect(r.recent.posts.map((p) => p.i)).toEqual(['1', '2'])
      expect(r.meta.recentCount).toBe(2)
      expect(r.output).toContain('data/posts.recent.json')
    } finally {
      r.cleanup()
    }
  })
})

import { describe, expect, it } from 'vitest'
import { buildCompactPosts, buildRecentFromCompact } from './lib/compact-posts.mjs'

describe('compact-posts recent builder', () => {
  it('builds a compact recent slice with exact totalPosts, totalAuthors, tailStartId and topPosts without duplicates', () => {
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
    expect(recent.totalAuthors).toBe(37) // Romeopro + 36 non-divisible-by-10 users in 0..39
    expect(recent.posts).toHaveLength(50)
    expect(recent.tailStartId).toBe('1250')
    expect(recent.posts[recent.posts.length - 1].i).toBe('1299')

    const tailIds = new Set(recent.posts.map((p) => p.i))
    expect(recent.topPosts.some((p) => p.i === '1005')).toBe(true)
    expect(recent.topPosts.some((p) => p.i === '1012')).toBe(true)
    expect(recent.topPosts.every((p) => !tailIds.has(p.i))).toBe(true)
  })
})

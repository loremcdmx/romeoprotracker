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

// Golden values produced by the base (pre-optimization) implementation, v1.14.31. prefixHash is a
// data contract between the scraper (posts.recent.json) and every client, including clients on an
// older bundle, so these must never change.
describe('hashCompactPrefix golden values', () => {
  const FIXTURE = [
    { i: '1001', t: 1700000000, l: 5, r: 10, ba: 3, bb: 4, sr: 2, p: [1, 2, 3], vd: [1], x: 'hello', te: 'e', ts: 's', rm: { a: 1, b: [1, 2] } },
    { i: 1002, t: 1700003600, l: 0, r: 0, ba: 0, bb: 0, sr: 0, p: [], vd: [], x: '' },
    { i: 0, t: 0 },
    { i: '', t: 1 },
    { i: '1003', t: NaN, l: NaN, r: NaN, ba: NaN, bb: NaN, sr: NaN },
    { i: '1004', t: undefined, l: undefined, r: undefined, ba: undefined, bb: undefined, sr: undefined },
    { i: '1005', t: null, l: null, r: null, ba: null, bb: null, sr: null },
    { i: '1006', t: 12.7, l: 3.9, r: 2.5, ba: 1.5, bb: -1.5, sr: 0.9 },
    { i: '1007', t: -5, l: -1, r: -100, ba: -2, bb: -3, sr: -4 },
    { i: '1008', t: 2147483648, l: 4294967296, r: 4294967295, ba: 2 ** 40 + 12345, bb: -(2 ** 31) - 1, sr: 2 ** 53 },
    { i: '1009', t: Infinity, l: -Infinity, r: 1e21, ba: 1e-7, bb: '42', sr: true },
    { i: '1010', t: 1700007200, x: 'Привет, мир! Ёж', te: 'тест', ts: 'шаблон' },
    { i: '1011', t: 1700010800, x: 'emoji 😀🎰 and surrogate \ud83d lone \ude00 pairs 𝒳𝒴', te: '🙂', ts: '' },
    { i: '1012', t: 1, x: 12345, te: 0, ts: 7 },
    { i: '1013', t: 2, x: { a: 1 }, te: ['a', 'b'], ts: true },
    { i: '1014', t: 3, x: 'a'.repeat(300), te: undefined, ts: null },
    { i: '1015', t: 4, p: new Array(5).fill(0), vd: new Array(70000).fill(0), rm: {} },
    { i: '1016', t: 5, rm: { k: 'ключ 😀', n: null, u: undefined } },
    null,
    undefined,
    { i: '1017', t: 6, p: new Array(300).fill(1), vd: new Array(256).fill(1), x: 'tail', te: 'te', ts: 'ts' },
    { t: 7 },
    { i: 99999999999, t: 8, l: 0, r: 0, ba: 0, bb: 0, sr: 0 },
    { i: '1018', t: 9, rm: 0 },
    { i: '1019', t: 10, rm: [] },
  ]

  const GOLDEN = [
    [FIXTURE, 0, '4b95f515'],
    [FIXTURE, 1, 'ead49afc'],
    [FIXTURE, 2, '7204b185'],
    [FIXTURE, 3, 'ab91e8a8'],
    [FIXTURE, 5, 'a447a247'],
    [FIXTURE, 8, '8c658d0a'],
    [FIXTURE, 12, '8c8a05c3'],
    [FIXTURE, 17, 'f466d5c2'],
    [FIXTURE, 18, '049a1dc5'],
    [FIXTURE, 19, 'd1c37606'],
    [FIXTURE, 20, 'c3cb4043'],
    [FIXTURE, 23, 'd0bde6d6'],
    [FIXTURE, 24, 'ec89a488'],
    [FIXTURE, 25, 'bbefbed2'],
    [FIXTURE, 1000, 'bbefbed2'],
    [FIXTURE, -1, 'e3160fb1'],
    [FIXTURE, -100, 'd0f310a2'],
    [null, 5, '4b95f515'],
    [undefined, 5, '4b95f515'],
    [[], 5, '4b95f515'],
    [null, 0, '4b95f515'],
  ]

  it.each(GOLDEN)('pins the base hash for golden case #%#', (source, count, expected) => {
    expect(hashCompactPrefix(source, count)).toBe(expected)
  })

  it('hashes count 0 and an empty array to the empty-input value', () => {
    expect(hashCompactPrefix([], 0)).toBe('4b95f515')
    expect(hashCompactPrefix(FIXTURE, 0)).toBe('4b95f515')
  })
})

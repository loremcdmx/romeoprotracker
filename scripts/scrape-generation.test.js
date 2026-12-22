// Generation stamp: every scraper run that writes the posts files puts the
// meta.postsChangedAt of that run at the top level of data/posts.min.json and
// data/posts.recent.json, so a reader can tell whether the three files it got
// (each cached by the CDN on its own) come from the same run.
// Flow tests run the REAL scripts/scrape.mjs in a sandbox (mocked fetch,
// --no-push: no forum, no Anthropic API, no git).
import fs from 'node:fs'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { buildCompactPosts, buildRecentFromCompact, buildVolatileOverlay, hashCompactPrefix } from './lib/compact-posts.mjs'
import { baseMeta, pageHtml, runScrape, storedPost } from './test-support/scrape-sandbox.mjs'

vi.setConfig({ testTimeout: 60_000 })

const sandboxes = []
const run = (opts) => { const r = runScrape(opts); sandboxes.push(r); return r }
afterEach(() => { while (sandboxes.length) sandboxes.pop().cleanup() })

const asForum = (p) => ({ id: p.id, author: p.author, html: p.text, ts: p.timestamp, likes: p.likes })
const thread = (...forumPosts) => ({ 0: pageHtml(forumPosts, 20), 20: pageHtml(forumPosts, 20) })
const bytes = (r, file) => fs.readFileSync(path.join(r.dir, 'data', file), 'utf8')
const AGED = '2026-01-01T00:00:00.000Z'

const samplePosts = (count) => Array.from({ length: count }, (_, i) => ({
  id: String(1000 + i),
  author: i % 10 === 0 ? 'Romeopro' : `User${i % 40}`,
  timestamp: 1_700_000_000 + i * 3600,
  likes: i % 7,
  text: `body ${i}`,
  avatar: `/img/av-${i % 15}.png`,
  rating: 10,
  msgCount: 5,
  regData: '2020',
}))

describe('generation stamp in the compact builders', () => {
  const STAMP = '2026-12-08T18:34:23.444Z'

  it('buildCompactPosts writes the stamp at the top level and leaves the posts as they were', () => {
    const posts = samplePosts(300)
    const bare = buildCompactPosts(posts)
    const stamped = buildCompactPosts(posts, { postsChangedAt: STAMP })

    expect(stamped.postsChangedAt).toBe(STAMP)
    const { postsChangedAt, ...rest } = stamped
    expect(postsChangedAt).toBe(STAMP)
    // Byte for byte what an unstamped build writes: the compact post format,
    // the dictionaries and their order are not touched.
    expect(JSON.stringify(rest)).toBe(JSON.stringify(bare))
  })

  it('buildRecentFromCompact copies the stamp of its archive; prefixHash does not depend on it', () => {
    const posts = samplePosts(300)
    const bare = buildRecentFromCompact(buildCompactPosts(posts), { tailCount: 50 })
    const stamped = buildRecentFromCompact(buildCompactPosts(posts, { postsChangedAt: STAMP }), { tailCount: 50 })

    expect(stamped.postsChangedAt).toBe(STAMP)
    expect(stamped.prefixHash).toBe(bare.prefixHash)
    expect(stamped.prefixHash).toBe(hashCompactPrefix(buildCompactPosts(posts).posts, 250))
    const { postsChangedAt, ...rest } = stamped
    expect(postsChangedAt).toBe(STAMP)
    expect(JSON.stringify(rest)).toBe(JSON.stringify(bare))
  })

  it('without a stamp both builders write exactly the files they wrote before (no new key)', () => {
    const compact = buildCompactPosts(samplePosts(5))
    expect(Object.keys(compact)).toEqual(['avatars', 'authors', 'regData', 'posts'])
    expect(Object.keys(buildCompactPosts(samplePosts(5), { postsChangedAt: null }))).toEqual(['avatars', 'authors', 'regData', 'posts'])
    expect(Object.keys(buildRecentFromCompact(compact))).toEqual([
      'version', 'totalPosts', 'totalAuthors', 'tailStartId', 'prefixHash', 'avatars', 'authors', 'regData', 'posts', 'topPosts',
    ])
  })
})

describe('posts.vol.json: likes, ratings and avatars of the posts before the recent tail', () => {
  it('holds likes by position and [rating, avatar] by author, for the old posts only', () => {
    const posts = samplePosts(6)
    posts[1].rating = 77
    posts[2].avatar = null
    const overlay = buildVolatileOverlay(buildCompactPosts(posts), { tailCount: 2 })
    expect(overlay.l).toEqual([0, 1, 2, 3])
    expect(overlay.u).toEqual({
      Romeopro: [10, '/img/av-0.png'], User1: [77, '/img/av-1.png'], User2: [10, null], User3: [10, '/img/av-3.png'],
    })
  })

  it('an author whose old posts disagree gets the values of the latest of them', () => {
    const posts = samplePosts(6).map((p) => ({ ...p, author: 'Romeopro' }))
    posts[1].rating = 20
    posts[3].rating = 30
    posts[3].avatar = '/img/latest.png'
    posts[5].avatar = '/img/tail.png'
    expect(buildVolatileOverlay(buildCompactPosts(posts), { tailCount: 2 }).u).toEqual({ Romeopro: [30, '/img/latest.png'] })
  })

  it('is empty while the thread is not longer than the tail, and for no data', () => {
    expect(buildVolatileOverlay(buildCompactPosts(samplePosts(5)))).toEqual({ l: [], u: {} })
    expect(buildVolatileOverlay(null)).toEqual({ l: [], u: {} })
  })

  it('a scraper run writes it from the same archive', () => {
    const stored = samplePosts(253).map((p) => storedPost({ id: Number(p.id), author: p.author, text: p.text, likes: p.likes }))
    const added = { id: 5000, author: 'B', html: 'fresh post', ts: 1_800_000_000, likes: 0 }
    const r = run({ posts: stored, meta: baseMeta({ totalPosts: 253 }), pages: thread(...stored.slice(-3).map(asForum), added) })
    expect(r.status).toBe(0)
    const overlay = JSON.parse(bytes(r, 'posts.vol.json'))
    expect(overlay.l).toHaveLength(r.compact.posts.length - r.recent.posts.length)
    expect(overlay.l.length).toBeGreaterThan(0)
    expect(overlay).toEqual(JSON.parse(JSON.stringify(buildVolatileOverlay(r.compact))))
    // The same list goes to `git add`: a file missing here is written and never published.
    const listed = r.output.match(/Local-only mode: updated (.*), skipped/)[1].split(', ')
    expect(listed.sort()).toEqual(fs.readdirSync(path.join(r.dir, 'data')).map((f) => `data/${f}`).sort())
  })
})

describe('generation stamp written by the scraper', () => {
  const stored = () => storedPost({ id: 10, author: 'A', text: 'same body' })

  it('a run that changes posts writes one and the same new stamp into meta.json, posts.min.json and posts.recent.json', () => {
    const added = { id: 11, author: 'B', html: 'fresh post', ts: 1_700_000_100, likes: 0 }
    const r = run({ posts: [stored()], meta: baseMeta({ totalPosts: 1 }), pages: thread(asForum(stored()), added) })
    expect(r.status).toBe(0)
    expect(r.posts.map((p) => p.id)).toEqual(['10', '11'])

    expect(r.meta.postsChangedAt).not.toBe(AGED)
    expect(Number.isFinite(Date.parse(r.meta.postsChangedAt))).toBe(true)
    expect(r.compact.postsChangedAt).toBe(r.meta.postsChangedAt)
    expect(r.recent.postsChangedAt).toBe(r.meta.postsChangedAt)
    // The files old clients read are otherwise unchanged.
    expect(r.compact.posts.map((p) => p.i)).toEqual(['10', '11'])
    expect(r.recent.prefixHash).toBe(hashCompactPrefix(r.compact.posts, 0))
  })

  it('a heartbeat-only run keeps the stamp and rewrites both posts files byte for byte', () => {
    const added = { id: 11, author: 'B', html: 'fresh post', ts: 1_700_000_100, likes: 3 }
    const forum = thread(asForum(stored()), added)
    const first = run({ posts: [stored()], meta: baseMeta({ totalPosts: 1 }), pages: forum })
    expect(first.status).toBe(0)

    // Same forum, nothing changed; the heartbeat is due again.
    const second = run({ posts: first.posts, meta: { ...first.meta, lastScrapeRun: AGED }, pages: forum })
    expect(second.status).toBe(0)
    expect(second.untouched).toBe(false)
    expect(second.meta.lastScrapeRun).not.toBe(AGED)

    expect(second.meta.postsChangedAt).toBe(first.meta.postsChangedAt)
    expect(second.compact.postsChangedAt).toBe(first.meta.postsChangedAt)
    expect(bytes(second, 'posts.min.json')).toBe(bytes(first, 'posts.min.json'))
    expect(bytes(second, 'posts.recent.json')).toBe(bytes(first, 'posts.recent.json'))
  })

  it('a likes-only run moves the stamp in all three files together', async () => {
    const first = run({ posts: [stored()], meta: baseMeta({ totalPosts: 1 }), pages: thread(asForum(stored())) })
    expect(first.compact.postsChangedAt).toBe(first.meta.postsChangedAt)

    await new Promise((resolve) => setTimeout(resolve, 5))
    const second = run({ posts: first.posts, meta: first.meta, pages: thread({ ...asForum(stored()), likes: 7 }) })
    expect(second.output).toContain('Likes: 1 posts updated')
    expect(Date.parse(second.meta.postsChangedAt)).toBeGreaterThan(Date.parse(first.meta.postsChangedAt))
    expect(second.compact.postsChangedAt).toBe(second.meta.postsChangedAt)
    expect(second.recent.postsChangedAt).toBe(second.meta.postsChangedAt)
  })

  it('a reextract that corrects only the bankroll details of a post moves the stamp', () => {
    const rooms = (gg) => ({ gg, ps: 0, king: 0, coin: 0, lux: 0 })
    const answer = (before) => ({ vision: [{ text: JSON.stringify({ brBefore: before, brAfter: 11000, roomsBefore: rooms(before), roomsAfter: rooms(11000) }) }] })
    const report = storedPost({ id: '1', author: 'Romeopro', text: 'Day 1:', images: ['https://static-forum.gipsyteam.ru/post-1_thumb.webp'] })
    const args = ['--no-push', '--mode=reextract']
    const first = run({ posts: [report], meta: baseMeta({ totalPosts: 1 }), anthropic: answer(10000), apiKey: 'k', args })
    const aged = { ...first.meta, postsChangedAt: AGED }

    const same = run({ posts: first.posts, meta: aged, anthropic: answer(10000), apiKey: 'k', args })
    expect(same.meta.postsChangedAt).toBe(AGED)

    const corrected = run({ posts: first.posts, meta: aged, anthropic: answer(10500), apiKey: 'k', args })
    expect(corrected.compact.posts[0].bb).toBe(10500)
    expect(corrected.meta.postsChangedAt).not.toBe(AGED)
    expect(corrected.compact.postsChangedAt).toBe(corrected.meta.postsChangedAt)

    // the same balances, split between the rooms in another way
    const split = { ...rooms(9000), ps: 1000 }
    const moved = run({
      posts: first.posts, meta: aged, apiKey: 'k', args,
      anthropic: { vision: [{ text: JSON.stringify({ brBefore: 10000, brAfter: 11000, roomsBefore: split, roomsAfter: rooms(11000) }) }] },
    })
    expect(moved.compact.posts[0]).toMatchObject({ bb: 10000, sr: 1000, rm: { before: { gg: 9000, ps: 1000 } } })
    expect(moved.meta.postsChangedAt).not.toBe(AGED)
  })

  it('translate mode stamps the files it writes too', () => {
    const romeo = storedPost({ id: 20, author: 'Romeopro', timestamp: 1_800_000_000, text: 'Day 5: nothing to report at all today' })
    const r = run({
      posts: [romeo], meta: baseMeta({ totalPosts: 1 }), apiKey: 'k',
      anthropic: { translate: [{ text: 'TRANSLATED' }] },
      args: ['--mode=translate', '--no-push'],
    })
    expect(r.status).toBe(0)
    expect(r.posts[0].translations).toMatchObject({ en: 'TRANSLATED', es: 'TRANSLATED' })
    expect(r.meta.postsChangedAt).not.toBe(AGED)
    expect(r.compact.postsChangedAt).toBe(r.meta.postsChangedAt)
    expect(r.recent.postsChangedAt).toBe(r.meta.postsChangedAt)
  })
})

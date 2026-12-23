import { afterEach, describe, expect, it, vi } from 'vitest'
import * as cheerio from 'cheerio'
import { baseMeta, pageHtml, runScrape, storedPost } from './test-support/scrape-sandbox.mjs'

vi.setConfig({ testTimeout: 60_000 })

const sandboxes = []
const run = opts => { const r = runScrape(opts); sandboxes.push(r); return r }
afterEach(() => { while (sandboxes.length) sandboxes.pop().cleanup() })

// What the forum serves for text a poster typed literally.
const typed = s => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')

// One known post plus one new post with the given body; returns the run and the new post.
function scrapeBody(html) {
  const page = pageHtml([{ id: 10, html: 'old post' }, { id: 11, html, ts: 1_700_000_100 }], 20)
  const r = run({
    posts: [storedPost({ id: 10, text: 'old post' })],
    meta: baseMeta({ lastScrapeRun: new Date().toISOString() }),
    pages: { 0: page, 20: page },
  })
  return { r, post: r.posts.find(p => p.id === '11') }
}

describe('hostile post bodies', () => {
  it('keeps tags typed as text inside a quote', () => {
    const { r, post } = scrapeBody(
      `<blockquote><em class="cite"><strong>Ann</strong><span class="em-cite">1 мая, 10:00</span></em>${typed('call <b>3bb</b> if a<b & c>d, &lt; stays')}</blockquote>reply`)
    expect(r.status).toBe(0)
    expect(post.text).toBe('[QUOTE]Ann|1 мая, 10:00\ncall <b>3bb</b> if a<b & c>d, &lt; stays[/QUOTE]reply')
  })

  it('keeps nested quotes nested, with tags typed in the inner one', () => {
    const { post } = scrapeBody(
      `<blockquote><em class="cite"><strong>Out</strong></em><blockquote><em class="cite"><strong>In</strong></em>${typed('<i>x</i>')}</blockquote>mid</blockquote>end`)
    expect(post.text).toBe('[QUOTE]Out|\n[QUOTE]In|\n<i>x</i>[/QUOTE]mid[/QUOTE]end')
  })

  it.each(['<b>', '<div>', '<b a=1>'])('survives a quote with 5000 typed %s', tag => {
    const body = tag.repeat(5000)
    const { r, post } = scrapeBody(`<blockquote>${typed(body)}</blockquote>reply`)
    expect(r.status).toBe(0)
    expect(post.text).toBe(`[QUOTE]|\n${body}[/QUOTE]reply`)
  })

  it('reads surrogate character references as U+FFFD', () => {
    const { r, post } = scrapeBody('&#xDC00;&#xDC00;<blockquote>&#56320;&#56320;</blockquote>')
    expect(r.status).toBe(0)
    expect(post.text).toBe('\uFFFD\uFFFD[QUOTE]|\n\uFFFD\uFFFD[/QUOTE]')
  })

  // Guards the npm "overrides": cheerio 1.2.0 on its own installs parse5 7.3.0,
  // which throws here (CVE-2026-133245).
  it('cheerio runs on a parse5 without the low-surrogate crash', () => {
    expect(() => cheerio.load('<p>\uDC00\uDC00</p>')).not.toThrow()
  })
})

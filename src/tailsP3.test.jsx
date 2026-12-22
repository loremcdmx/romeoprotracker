import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import App, { SidebarTopList, milestonePlateRect } from './App.jsx'
import { fetchPublicData } from './storage.js'
import { replayMeta } from './realHistoryFixture.js'
import { fmtDateTimeLang, isOtherYear } from './utils.js'

vi.mock('./storage.js', () => ({ fetchPublicData: vi.fn() }))
vi.mock('@vercel/analytics/react', () => ({ Analytics: () => null }))

const NOW = Math.floor(Date.now() / 1000)
const post = (over = {}) => ({
  id: '1', author: 'Reader', avatar: null, rating: 10, regData: '', timestamp: NOW - 3600, text: 'hello',
  likes: 5, images: [], videos: [], translations: {}, brBefore: null, brAfter: null, sessionResult: null,
  url: 'https://forum.gipsyteam.ru/index.php?viewtopic=181676&view=findpost&p=1', ...over,
})
const many = n => Array.from({ length: n }, (_, i) => post({ id: String(i + 1), text: `post number ${i + 1}`, timestamp: NOW - 60 * (i + 1) }))

async function mount(payload = {}) {
  fetchPublicData.mockResolvedValue({ posts: [], meta: replayMeta(120, []), leaderboards: null, ...payload })
  render(<App />)
  await screen.findByTestId('pace-widget')
  await act(async () => {})
}

beforeEach(() => { localStorage.clear(); localStorage.setItem('rpt_lang', 'ru') })
afterEach(() => { vi.restoreAllMocks(); document.documentElement.removeAttribute('style') })

describe('B-1: while only the newest posts have arrived', () => {
  const counter = () => document.querySelector('.filter-active-count').textContent

  it('the feed says the archive is loading instead of a wrong total, and the activity chart waits', async () => {
    await mount({ posts: many(45), partial: true })
    expect(counter()).toBe('Загружаем архив…')
    const pager = document.querySelector('.pagination')
    expect(pager.textContent).toContain('1–20 из …')
    expect(pager.textContent).not.toContain('45')
    // three pages have arrived, but the third is not the last one
    const labels = [...pager.querySelectorAll('.page-btn, span.page-info')].map(el => el.textContent)
    expect(labels.slice(0, 5)).toEqual(['‹', '1', '2', '3', '…'])
    expect(screen.queryByText('Активность постов')).toBeNull()
  })

  it('control: with the whole archive the total and the chart are there', async () => {
    await mount({ posts: many(45) })
    expect(counter()).toMatch(/^45 /)
    expect(document.querySelector('.pagination').textContent).toContain('1–20 из 45')
    expect(screen.getByText('Активность постов')).toBeInTheDocument()
  })
})

describe('E-2: the page behind the lightbox', () => {
  it('is locked while the image is open and released afterwards', async () => {
    document.documentElement.style.overflow = 'visible'
    await mount({ posts: [post({ images: ['https://static-forum.gipsyteam.ru/a.webp'] })] })
    fireEvent.click(document.querySelector('.post-card .pc-img'))
    const dialog = await screen.findByRole('dialog')
    expect(document.documentElement.style.overflow).toBe('hidden')
    fireEvent.click(within(dialog).getByRole('button'))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(document.documentElement.style.overflow).toBe('visible')
  })
})

describe('F-1: a quote with neither an author nor a body', () => {
  const empty = post({ text: '[QUOTE]|\n[/QUOTE]', images: ['https://static-forum.gipsyteam.ru/a.webp'] })

  it('prints no markup in the feed and keeps the image', async () => {
    await mount({ posts: [empty] })
    const card = document.querySelector('.post-card')
    expect(card.querySelector('.pc-body').textContent).toBe('')
    expect(card.textContent).not.toContain('QUOTE')
    expect(card.querySelector('.pc-img')).toBeTruthy()
  })

  it('is a plain image post in the top list', () => {
    render(<SidebarTopList posts={[empty]} setLightbox={() => {}} lang="ru" />)
    const item = screen.getByTestId('sidebar-top-item-0')
    expect(item.textContent).not.toContain('QUOTE')
    expect(item.querySelector('img[src="https://static-forum.gipsyteam.ru/a.webp"]')).toBeTruthy()
  })
})

describe('C-1: the date of a post from another year names the year', () => {
  const march2026 = Date.UTC(2026, 2, 10, 12) / 1000

  it('isOtherYear compares Warsaw years', () => {
    expect(isOtherYear(march2026, Date.UTC(2027, 2, 9) / 1000)).toBe(true)
    expect(isOtherYear(march2026, Date.UTC(2026, 11, 31, 22, 59) / 1000)).toBe(false)
    // 31 December 23:30 UTC is already 1 January in Warsaw
    expect(isOtherYear(march2026, Date.UTC(2026, 11, 31, 23, 30) / 1000)).toBe(true)
    expect(isOtherYear(null)).toBe(false)
  })

  it('in the popup of the top list', async () => {
    const old = NOW - 400 * 86400
    render(<SidebarTopList posts={[post({ timestamp: old })]} setLightbox={() => {}} lang="ru" />)
    fireEvent.mouseEnter(screen.getByTestId('sidebar-top-item-0'))
    expect(await screen.findByTestId('sidebar-top-popup')).toHaveTextContent(fmtDateTimeLang(old, 'ru', true))
  })

  it('in the hover title of a card', async () => {
    const old = NOW - 400 * 86400
    await mount({ posts: [post({ timestamp: old }), post({ id: '2', timestamp: NOW - 60 })] })
    const titles = [...document.querySelectorAll('.pc-date')].map(el => el.title)
    expect(titles).toContain(fmtDateTimeLang(old, 'ru', true))
    expect(titles).toContain(fmtDateTimeLang(NOW - 60, 'ru'))
  })
})

describe('F-2: a milestone plate over a dense line', () => {
  const frame = { W: 800, pL: 60, pR: 20, pT: 20, plotBottom: 320 }
  const point = { x: 200, y: 200 }
  const covers = (rect, line) => line.some((b, i) => {
    const a = line[i - 1]
    if (!a) return false
    for (let k = 0; k <= 40; k++) {
      const x = a.x + (b.x - a.x) * k / 40, y = a.y + (b.y - a.y) * k / 40
      if (x > rect.left && x < rect.right && y > rect.top && y < rect.bottom) return true
    }
    return false
  })
  // the line zigzags through the whole band of the plate's usual height, for longer than a sideways slide reaches
  const dense = Array.from({ length: 160 }, (_, i) => ({ x: 60 + i * 4, y: i % 2 ? 200 : 150 }))

  it('moves to the nearest free height when no sideways spot exists', () => {
    const home = milestonePlateRect('recovery', point, false, frame)
    expect(covers(home, dense)).toBe(true)
    const placed = milestonePlateRect('recovery', point, false, frame, dense)
    expect(covers(placed, dense)).toBe(false)
    expect(placed.bottom).toBeLessThan(150)
    expect(placed.top).toBeGreaterThan(frame.pT)
  })

  it('does not land on a neighbouring plate', () => {
    const first = milestonePlateRect('recovery', point, false, frame, dense)
    expect(first.lifted).toBe(true)
    const placed = milestonePlateRect('recovery', point, false, frame, dense, [first])
    expect(covers(placed, dense)).toBe(false)
    expect(placed.right <= first.left || placed.left >= first.right || placed.bottom <= first.top || placed.top >= first.bottom).toBe(true)
  })

  it('keeps its height when a sideways spot is enough', () => {
    const climb = [{ x: 60, y: 300 }, { x: 180, y: 300 }, { x: 200, y: 200 }, { x: 210, y: 40 }, { x: 700, y: 30 }]
    const home = milestonePlateRect('recovery', point, false, frame)
    const placed = milestonePlateRect('recovery', point, false, frame, climb)
    expect(placed.cy).toBe(home.cy)
    expect(covers(placed, climb)).toBe(false)
  })
})

describe('R-2: a click pins the mouse tooltip of the marathon chart', () => {
  const tooltip = () => document.querySelector('.mc-tooltip')
  const date = () => tooltip()?.textContent
  const capture = () => screen.getByTestId('mc-hover-capture')
  const svg = () => document.querySelector('.marathon-chart .mc-svg')
  const open = async x => {
    fireEvent.mouseMove(capture(), { clientX: x })
    await waitFor(() => expect(tooltip()).toHaveClass('is-visible'))
  }

  it('hover alone follows the pointer and says how to pin', async () => {
    await mount()
    await open(200)
    const first = date()
    expect(first).toContain('клик закрепит')
    fireEvent.mouseMove(capture(), { clientX: 500 })
    await waitFor(() => expect(date()).not.toBe(first))
  })

  it('pinned: moving on, crossing dots and leaving the chart keep it, the link is reachable', async () => {
    await mount()
    await open(200)
    fireEvent.click(capture(), { clientX: 200 })
    await waitFor(() => expect(tooltip().dataset.pinned).toBe('true'))
    const pinned = date()
    expect(pinned).toContain('закрыть')
    fireEvent.mouseMove(capture(), { clientX: 500 })
    fireEvent.mouseEnter([...document.querySelectorAll('.mc-svg g[data-start]')].at(-1))
    fireEvent.mouseLeave(svg())
    fireEvent.mouseLeave(document.querySelector('.mc-tooltip-actions'))
    await new Promise(resolve => setTimeout(resolve, 220))
    expect(date()).toBe(pinned)
    expect(tooltip().style.pointerEvents).toBe('auto')
    expect(tooltip().querySelector('a[href*="findpost"]')).toBeTruthy()
  })

  it.each([
    ['a second click on the same point', () => fireEvent.click(capture(), { clientX: 200 })],
    ['Esc', () => fireEvent.keyDown(document, { key: 'Escape' })],
    ['a click outside the chart', () => fireEvent.click(document.body)],
    ['its close button', () => fireEvent.click(within(tooltip()).getByText('закрыть'))],
  ])('%s closes it', async (_label, close) => {
    await mount()
    await open(200)
    fireEvent.click(capture(), { clientX: 200 })
    await waitFor(() => expect(tooltip().dataset.pinned).toBe('true'))
    close()
    await waitFor(() => expect(tooltip()).toBeNull())
  })

  it('a popup of another widget closes it', async () => {
    await mount()
    await open(200)
    fireEvent.click(capture(), { clientX: 200 })
    await waitFor(() => expect(tooltip().dataset.pinned).toBe('true'))
    fireEvent.mouseEnter(document.querySelector('[data-testid="pace-chart"] .pace-segment'))
    await waitFor(() => expect(tooltip()).toBeNull())
  })

  it('a click on another point moves the pin there', async () => {
    await mount()
    await open(200)
    fireEvent.click(capture(), { clientX: 200 })
    await waitFor(() => expect(tooltip().dataset.pinned).toBe('true'))
    const first = date()
    fireEvent.click(capture(), { clientX: 500 })
    await waitFor(() => expect(date()).not.toBe(first))
    expect(tooltip().dataset.pinned).toBe('true')
  })
})

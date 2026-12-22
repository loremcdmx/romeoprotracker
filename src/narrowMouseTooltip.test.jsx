import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import App from './App.jsx'
import { fetchPublicData } from './storage.js'
import { replayMeta } from './realHistoryFixture.js'

vi.mock('./storage.js', () => ({ fetchPublicData: vi.fn() }))
vi.mock('@vercel/analytics/react', () => ({ Analytics: () => null }))

// The marathon chart in a window as narrow as a phone. Its layout follows the width; how the tooltip
// opens follows the pointer. With a mouse (half-screen window, 200 % zoom) nothing used to open it.
let finePointer = false
const media = query => ({
  get matches() {
    if (/max-width/.test(query)) return true
    if (/pointer: fine/.test(query)) return finePointer
    return false
  },
  media: query, onchange: null,
  addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {}, dispatchEvent: () => false,
})

async function mount() {
  fetchPublicData.mockResolvedValue({ posts: [], meta: replayMeta(120, []), leaderboards: null })
  render(<App />)
  await screen.findByTestId('pace-widget')
  await act(async () => {})
  return document.querySelector('.marathon-chart .mc-svg')
}
const tooltip = () => document.querySelector('.mc-tooltip')

describe('marathon chart tooltip in a narrow window', () => {
  const original = window.matchMedia
  beforeEach(() => {
    localStorage.clear()
    localStorage.setItem('rpt_lang', 'ru')
    window.matchMedia = media
  })
  afterEach(() => {
    window.matchMedia = original
    vi.restoreAllMocks()
  })

  it('mouse: hovering the plot opens an anchored tooltip, moving away closes it', async () => {
    finePointer = true
    const svg = await mount()
    expect(svg.getAttribute('viewBox')).toMatch(/^0 0 360 /) // still the phone layout
    const capture = screen.getByTestId('mc-hover-capture')

    fireEvent.mouseMove(capture, { clientX: 200 })
    await waitFor(() => expect(tooltip()).toBeTruthy())
    expect(tooltip().style.position).toBe('absolute')
    expect(tooltip().style.pointerEvents).toBe('none')
    expect(tooltip().textContent).toMatch(/БР/)

    fireEvent.mouseLeave(svg)
    await waitFor(() => expect(tooltip()).toBeNull())
  })

  it('mouse: clicking a dot opens its tooltip', async () => {
    finePointer = true
    await mount()
    const markers = [...document.querySelectorAll('.mc-svg g[data-start]')]
    fireEvent.click(markers.at(-1))
    await waitFor(() => expect(tooltip()).toBeTruthy())
    expect(tooltip().style.position).toBe('absolute')
  })

  it('touch: no hover surface, a tap opens nothing, a long press opens the sheet', async () => {
    finePointer = false
    const svg = await mount()
    expect(screen.queryByTestId('mc-hover-capture')).toBeNull()
    const markers = [...document.querySelectorAll('.mc-svg g[data-start]')]
    fireEvent.mouseEnter(markers.at(-1))
    fireEvent.click(markers.at(-1))
    await act(async () => { await new Promise(r => setTimeout(r, 30)) })
    expect(tooltip()).toBeNull()

    svg.getBoundingClientRect = () => ({ left: 0, top: 0, width: 360, height: 438 })
    fireEvent.touchStart(svg, { touches: [{ clientX: 200, clientY: 200 }] })
    await waitFor(() => expect(tooltip()).toBeTruthy())
    expect(tooltip().style.position).toBe('fixed')
    expect(tooltip().style.pointerEvents).toBe('auto')
    expect(fireEvent.touchEnd(svg)).toBe(false)
    expect(tooltip()).toBeTruthy()
  })
})

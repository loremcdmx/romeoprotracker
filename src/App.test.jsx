import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import App from './App.jsx'
import * as responsive from './hooks/useIsMobile.js'
import { translate } from './i18n.js'
import { fetchPublicData } from './storage.js'
import { warsawDayKey } from './utils.js'

vi.mock('./storage.js', () => ({
  fetchPublicData: vi.fn(),
}))

vi.mock('@vercel/analytics/react', () => ({ Analytics: () => null }))

function makeMockData(overrides = {}) {
  return {
    posts: [
      {
        id: '1',
        author: 'Romeopro',
        text: 'Day #5 marathon. After session: 11000',
        likes: 42,
        timestamp: 1712500000,
        date: '07.04.26',
        avatar: null,
        rating: 5000,
        msgCount: 100,
        regData: '2020',
        brAfter: 11000,
        images: [],
        url: 'https://forum.gipsyteam.ru/test1',
      },
      {
        id: '2',
        author: 'TestUser',
        text: 'Interesting post about poker and Romeo.',
        likes: 10,
        timestamp: 1712400000,
        date: '06.04.26',
        avatar: null,
        rating: 1000,
        msgCount: 50,
        regData: '2021',
        brAfter: null,
        images: [],
        url: 'https://forum.gipsyteam.ru/test2',
      },
      {
        id: '3',
        author: 'Romeopro',
        text: '[QUOTE]somebody\ncited text[/QUOTE]My answer',
        likes: 100,
        timestamp: 1712300000,
        date: '05.04.26',
        avatar: null,
        rating: 5000,
        msgCount: 100,
        regData: '2020',
        brAfter: 10500,
        images: ['https://example.com/img.jpg'],
        url: 'https://forum.gipsyteam.ru/test3',
      },
    ],
    meta: {
      startBankroll: 10000,
      totalTournaments: 3565,
      brHistory: [
        { brAfter: 10500, date: '05.04', timestamp: 1712300000, sessionResult: 500, text: 'Day #3' },
        { brAfter: 11000, date: '07.04', timestamp: 1712500000, sessionResult: 500, text: 'Day #5' },
      ],
      lastUpdated: '2026-04-19T02:00:00.000Z',
    },
    ...overrides,
  }
}

function makePaceStepData() {
  const now = Math.floor(Date.now() / 1000)
  // Deliberately cross step boundaries with different rates. Splitting these
  // session results gives an independently checkable 12,500 MTT / +$18,500.
  const sessions = [
    { daysAgo: 20, tournaments: 3000, profit: 6000 },
    { daysAgo: 10, tournaments: 4000, profit: -4000 },
    // two reports in the week window (one report is not a pace, NUM-P2); same 5500 MTT / +16500 at +3$/MTT
    { daysAgo: 2, tournaments: 3000, profit: 9000 },
    { daysAgo: 1, tournaments: 2500, profit: 7500 },
  ]
  let bankroll = 10000
  let total = 0
  const brHistory = sessions.map(({ daysAgo, tournaments, profit }, i) => {
    const brPrev = bankroll
    bankroll += profit
    total += tournaments
    return {
      id: `pace-step-${i}`,
      timestamp: now - daysAgo * 86400,
      date: `P${i + 1}`,
      brPrev,
      brAfter: bankroll,
      sessionResult: profit,
      tournaments,
      totalTournaments: total,
      text: `Pace step session ${i + 1}`,
    }
  })
  return makeMockData({ meta: { ...makeMockData().meta, brHistory, totalTournaments: total } })
}

function findPostCardByAuthor(author) {
  return [...document.querySelectorAll('.post-card')].find((card) =>
    card.querySelector('.pc-author')?.textContent === author,
  ) ?? null
}

function parseLinearSvgPath(path) {
  const values = path?.match(/-?\d+(?:\.\d+)?/g)?.map(Number) || []
  const points = []
  for (let i = 0; i < values.length - 1; i += 2) {
    points.push({ x:values[i], y:values[i + 1] })
  }
  return points
}

function yOnLinearPath(points, x) {
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1]
    const b = points[i]
    const minX = Math.min(a.x, b.x)
    const maxX = Math.max(a.x, b.x)
    if (x < minX || x > maxX) continue

    const span = b.x - a.x
    if (Math.abs(span) < 0.001) return b.y
    const t = (x - a.x) / span
    return a.y + (b.y - a.y) * t
  }
  return null
}

function estimatedSvgTextRect(el, fontSize, anchor = 'middle') {
  const x = Number(el?.getAttribute('x'))
  const y = Number(el?.getAttribute('y'))
  const text = el?.textContent || ''
  const width = text.length * fontSize * .58
  const height = fontSize + 4
  let left = x - width / 2
  if (anchor === 'end') left = x - width
  if (anchor === 'start') left = x
  return {
    left,
    right:left + width,
    top:y - height + 3,
    bottom:y + 4,
  }
}

function rectsOverlap(a, b, gap = 0) {
  return a.left < b.right + gap
    && a.right > b.left - gap
    && a.top < b.bottom + gap
    && a.bottom > b.top - gap
}

describe('App', () => {
  beforeEach(() => {
    vi.useRealTimers() // a test that pinned Date must not leak into the next one
    localStorage.clear()
    fetchPublicData.mockReset()
    fetchPublicData.mockResolvedValue(makeMockData())
    Object.defineProperty(window, 'innerWidth', { value: 1280, writable: true })
  })

  it('renders loading state then content', async () => {
    render(<App />)
    expect(await screen.findByText(translate('ru', 'hs_br'))).toBeInTheDocument()
  })

  it('renders hero stats', async () => {
    render(<App />)
    expect(await screen.findByText(translate('ru', 'hs_br'))).toBeInTheDocument()
    expect(screen.getAllByText(translate('ru', 'hs_profit')).length).toBeGreaterThanOrEqual(1)
    expect(screen.getAllByText(translate('ru', 'hs_day')).length).toBeGreaterThanOrEqual(1)
    expect(screen.getAllByText(translate('ru', 'hs_tourneys')).length).toBeGreaterThanOrEqual(1)
  })

  it('renders marathon chart', async () => {
    render(<App />)
    expect(await screen.findByText(new RegExp(translate('ru', 'chart_marathon').replace(/[.*+?^${}()|[\]\\]/g, '\\$&')))).toBeInTheDocument()
    expect(screen.queryByText('2 BR-апдейта')).not.toBeInTheDocument()
    expect(document.querySelector('.mc-svg')).toHaveAttribute('aria-label', expect.stringContaining('2 BR-апдейта'))
    expect(screen.queryByText('2 сессии')).not.toBeInTheDocument()
  })

  it('renders clean all-time month ticks and anchors every milestone label to its source point', async () => {
    const base = makeMockData()
    const samples = [
      ['m1', Date.UTC(2026, 2, 2) / 1000, 8000],
      ['m2', Date.UTC(2026, 2, 18) / 1000, 11000],
      ['a1', Date.UTC(2026, 3, 4) / 1000, 68800],
      ['m3', Date.UTC(2026, 4, 7) / 1000, 120000],
      ['j1', Date.UTC(2026, 5, 8) / 1000, 170000],
      ['j2', Date.UTC(2026, 6, 9) / 1000, 210000],
      ['j3', Date.UTC(2026, 6, 11) / 1000, 220000],
    ]
    const brHistory = samples.map(([id, timestamp, brAfter], i) => {
      const brPrev = i === 0 ? 10000 : samples[i - 1][2]
      return {
        id,
        timestamp,
        brAfter,
        brPrev,
        sessionResult:brAfter - brPrev,
        totalTournaments:(i + 1) * 1000,
        tournaments:1000,
        text:`Session ${i + 1}`,
      }
    })
    fetchPublicData.mockResolvedValue(makeMockData({
      meta:{ ...base.meta, brHistory, totalTournaments:7000 },
    }))

    render(<App />)
    expect(await screen.findByText(new RegExp(translate('ru', 'chart_marathon').replace(/[.*+?^${}()|[\]\\]/g, '\\$&')))).toBeInTheDocument()

    expect([...document.querySelectorAll('.mc-month-label-main')].map(node => node.textContent))
      .toEqual(['МАР', 'АПР', 'МАЙ', 'ИЮН', 'ИЮЛ'])
    expect(document.querySelector('.mc-axis-event-layer')).toHaveClass('is-hidden')
    expect(document.querySelector('.mc-line-main')).toHaveAttribute('stroke-width', '3.2')
    expect(document.querySelector('.mc-line-aura')).toHaveAttribute('stroke-width', '7')
    expect(document.querySelectorAll('.mc-line-segment')).toHaveLength(brHistory.length - 1)

    const best = document.querySelector('.mc-milestone-callout.best')
    expect(best?.textContent).toContain('+$57.8k')
    expect(best).toHaveAttribute('data-source-id', 'a1')
    expect(best?.querySelector('.mc-milestone-plate')).toBeInTheDocument()
    const bestSegment = document.querySelector('.mc-line-segment[data-source-id="a1"]')
    expect(Number(bestSegment?.getAttribute('x2'))).toBeCloseTo(
      Number(best?.querySelector('.mc-milestone-anchor')?.getAttribute('cx')),
      5,
    )
    expect(Number(bestSegment?.getAttribute('y2'))).toBeCloseTo(
      Number(best?.querySelector('.mc-milestone-anchor')?.getAttribute('cy')),
      5,
    )

    const linePoints = parseLinearSvgPath(document.querySelector('.mc-line-main')?.getAttribute('d'))
    for (const callout of document.querySelectorAll('.mc-milestone-callout:not(.compact)')) {
      const leader = callout.querySelector('[data-role="milestone-leader"]')
      const anchor = callout.querySelector('.mc-milestone-anchor')
      const x = Number(anchor?.getAttribute('cx'))
      const y = Number(anchor?.getAttribute('cy'))
      expect(Number(leader?.getAttribute('x1'))).toBeCloseTo(x, 5)
      expect(Number(leader?.getAttribute('y1'))).toBeCloseTo(y, 5)
      expect(yOnLinearPath(linePoints, x)).toBeCloseTo(y, 1)
    }
  })

  it('thins tournament-weighted month ticks without dropping the first or latest month', async () => {
    const base = makeMockData()
    const totals = [1000, 1010, 1020, 1030, 1040, 1050, 1060, 1070, 1080, 10000]
    const brHistory = totals.map((totalTournaments, i) => ({
      id:`month-${i}`,
      timestamp:Date.UTC(2026, i, 5) / 1000,
      brAfter:11000 + i * 1000,
      brPrev:10000 + i * 1000,
      sessionResult:1000,
      totalTournaments,
      tournaments:i === 0 ? totalTournaments : totalTournaments - totals[i - 1],
      text:`Month ${i + 1}`,
    }))
    fetchPublicData.mockResolvedValue(makeMockData({
      meta:{ ...base.meta, brHistory, totalTournaments:totals.at(-1) },
    }))

    render(<App />)
    expect(await screen.findByText(new RegExp(translate('ru', 'chart_marathon').replace(/[.*+?^${}()|[\]\\]/g, '\\$&')))).toBeInTheDocument()

    const ticks = [...document.querySelectorAll('.mc-month-tick')]
    // labels are centred over month spans now, so September (whose span is
    // wide even though its boundary crowds October's) earns a label too
    expect(ticks.map(tick => tick.querySelector('.mc-month-label-main')?.textContent)).toEqual(['ЯНВ', 'СЕН', 'ОКТ'])
    expect(ticks[0]).toHaveAttribute('data-source-id', 'month-0')
    expect(ticks.at(-1)).toHaveAttribute('data-source-id', 'month-9')
    // centred labels never overlap
    const xs = ticks.map(t => Number(t.querySelector('.mc-month-label-main').getAttribute('x')))
    xs.slice(1).forEach((x, i) => expect(x - xs[i]).toBeGreaterThanOrEqual(40))
    // no stray current-date sub-label on the axis (channel: «просто убери 20 авг»)
    expect(document.querySelector('.mc-month-label-sub')).toBeNull()
  })

  it('labels a month whose boundary crowds its neighbour but whose span is wide', async () => {
    const base = makeMockData()
    // the real «АПР» case: April starts a few px after March's tick, but the
    // month itself owns a wide stretch of the MTT axis
    const rows = [
      { m:2, total:1000 }, { m:3, total:1100 }, { m:4, total:9000 }, { m:5, total:10000 },
    ].map(({ m, total }, i) => ({
      id:`mm-${i}`,
      timestamp:Date.UTC(2026, m, 5) / 1000,
      brAfter:11000 + i * 1000,
      brPrev:10000 + i * 1000,
      sessionResult:1000,
      totalTournaments:total,
      tournaments:i === 0 ? total : total - [1000, 1100, 9000][i - 1],
      text:`M${i}`,
    }))
    fetchPublicData.mockResolvedValue(makeMockData({
      meta:{ ...base.meta, brHistory:rows, totalTournaments:10000 },
    }))
    render(<App />)
    expect(await screen.findByText(new RegExp(translate('ru', 'chart_marathon').replace(/[.*+?^${}()|[\]\\]/g, '\\$&')))).toBeInTheDocument()
    const labels = [...document.querySelectorAll('.mc-month-label-main')].map(t => t.textContent)
    expect(labels).toContain('АПР')
  })

  it('compacts crowded marathon tail markers while keeping the latest point readable', async () => {
    const now = Math.floor(Date.now() / 1000)
    const totals = [1000, 2400, 3900, 5400, 6900, 8200, 9000, 9400, 9450, 9500, 9550, 9600, 9650, 9700]
    let br = 10000
    const brHistory = totals.map((total, i) => {
      const brPrev = br
      const sessionResult = i < 8 ? 850 : (i % 2 === 0 ? 420 : -360)
      br += sessionResult
      return {
        brAfter: br,
        brPrev,
        date: `T${i + 1}`,
        timestamp: now - (totals.length - i) * 3600,
        sessionResult,
        totalTournaments: total,
        tournaments: i === 0 ? total : total - totals[i - 1],
        text: `Tail session ${i + 1}`,
      }
    })
    fetchPublicData.mockResolvedValue(makeMockData({
      meta: { ...makeMockData().meta, brHistory, totalTournaments: totals[totals.length - 1] },
    }))

    render(<App />)
    expect(await screen.findByText(new RegExp(translate('ru', 'chart_marathon').replace(/[.*+?^${}()|[\]\\]/g, '\\$&')))).toBeInTheDocument()

    const markers = [...document.querySelectorAll('.marathon-chart g[data-start][data-end]')]
    const latest = markers[markers.length - 1]
    const adjacent = markers[markers.length - 2]
    const latestDot = latest?.querySelector('.mc-dot')
    const adjacentAnchor = adjacent?.querySelector('.mc-dot-cluster-hit') || adjacent?.querySelector('.mc-dot')
    const latestX = Number(latestDot?.getAttribute('cx'))
    // groups may no longer sit right next to the latest point — find one
    const grouped = [...markers].reverse().find(m => Number(m.getAttribute('data-count')) > 1)
    const groupedDot = grouped?.querySelector('.mc-dot')
    const groupedClusterParts = grouped?.querySelectorAll('.mc-dot-cluster-part') || []

    expect(markers.length).toBeLessThan(brHistory.length)
    expect(Number(latest?.getAttribute('data-start'))).toBe(brHistory.length - 1)
    expect(Number(latest?.getAttribute('data-end'))).toBe(brHistory.length - 1)
    expect(Number(latest?.getAttribute('data-count'))).toBe(1)
    expect(grouped).toBeTruthy()
    // hard cap: no marker may swallow more than 6 sessions
    markers.forEach(m => expect(Number(m.getAttribute('data-count'))).toBeLessThanOrEqual(6))
    if (groupedClusterParts.length) {
      expect(groupedClusterParts.length).toBeGreaterThan(1)
      expect(grouped?.querySelector('.mc-dot-cluster-hit')).toBeInTheDocument()
    } else {
      expect(groupedDot?.classList.contains('mc-dot-grouped') || groupedDot?.classList.contains('mc-dot-compacted')).toBe(true)
    }
    // the latest point keeps a visible quiet zone: no drawn dot within 13px
    const visibleXs = [...document.querySelectorAll('.marathon-chart .mc-dot:not(.mc-dot-hidden)')]
      .filter((d) => d !== latestDot)
      .map((d) => Number(d.getAttribute('cx')))
    expect(Math.min(...visibleXs.map((x) => Math.abs(x - latestX)))).toBeGreaterThanOrEqual(13)
    expect(adjacentAnchor).toBeTruthy()
  })

  it('renders pace widget and applies the shared date period filters', async () => {
    const now = Math.floor(Date.now() / 1000)
    const brs = [15000, 20000, 26000, 32000]
    const totals = [1000, 2000, 3000, 4000]
    const timestamps = [now - 13 * 86400, now - 9 * 86400, now - 5 * 86400, now - 86400]
    const brHistory = brs.map((brAfter, i) => {
      const brPrev = i === 0 ? 10000 : brs[i - 1]
      return {
        brAfter,
        brPrev,
        date: `D${i + 1}`,
        timestamp: timestamps[i],
        sessionResult: brAfter - brPrev,
        totalTournaments: totals[i],
        tournaments: i === 0 ? totals[i] : totals[i] - totals[i - 1],
        text: `Session ${i + 1}`,
      }
    })
    fetchPublicData.mockResolvedValue(makeMockData({
      meta: {
        ...makeMockData().meta,
        brHistory,
        totalTournaments: 4000,
      },
    }))

    render(<App />)
    const widget = await screen.findByTestId('pace-widget')
    expect(within(widget).getByText(translate('ru', 'pace_title'))).toBeInTheDocument()
    expect(within(widget).getByText(translate('ru', 'pace_rate_all'))).toBeInTheDocument()
    expect(within(widget).queryByText(translate('ru', 'pace_rate_now'))).not.toBeInTheDocument()
    expect(within(widget).getAllByText('+5.5$/МТТ').length).toBeGreaterThanOrEqual(1)
    expect(within(widget).queryByText(translate('ru', 'pace_rate_prev'))).not.toBeInTheDocument()
    expect(within(widget).queryByText(translate('ru', 'pace_all_note'))).not.toBeInTheDocument()
    expect(within(widget).queryByText(/при текущем темпе/)).not.toBeInTheDocument()
    expect(within(widget).getByText(translate('ru', 'pace_finish'))).toBeInTheDocument()
    expect(within(widget).queryByText(translate('ru', 'pace_finish_note'))).not.toBeInTheDocument()
    expect(within(widget).getByTestId('pace-chart')).toBeInTheDocument()
    expect(within(widget).getByRole('combobox', { name: translate('ru', 'pace_chart_step_label') })).toHaveValue('2000')
    expect(within(widget).queryByText(translate('ru', 'pace_chart_title'))).not.toBeInTheDocument()
    expect(within(widget).getByText(translate('ru', 'pace_trend_card'))).toBeInTheDocument()
    expect(widget.querySelector('.pace-trend-label')).toBeInTheDocument()
    expect(widget.querySelectorAll('.pace-y-label').length).toBeGreaterThanOrEqual(5)
    expect(within(widget).getAllByText('2k').length).toBeGreaterThanOrEqual(1)
    expect(within(widget).getAllByText('4k').length).toBeGreaterThanOrEqual(1)
    const paceLineStart = widget.querySelector('.pace-line:not(.partial)')?.getAttribute('d')?.match(/^M ([\d.]+) ([\d.]+)/)
    const plotLeft = Number(widget.querySelector('.pace-plot-bg')?.getAttribute('x'))
    const zeroAxisY = Number(widget.querySelector('.pace-y-label.zero')?.getAttribute('y')) - 4
    expect(Number(paceLineStart?.[1])).toBeCloseTo(plotLeft, 1)
    expect(Number(paceLineStart?.[2])).toBeCloseTo(zeroAxisY, 1)

    fireEvent.click(within(widget).getByText(translate('ru', 'period_week')))

    await waitFor(() => {
      expect(within(widget).getAllByText('+6$/МТТ').length).toBeGreaterThanOrEqual(1)
    })
    expect(within(widget).getByText(translate('ru', 'pace_rate_now'))).toBeInTheDocument()
    await waitFor(() => {
      expect(within(widget).getAllByText('+5$/МТТ').length).toBeGreaterThanOrEqual(1)
    })
    expect(within(widget).getByText(translate('ru', 'pace_rate_prev'))).toBeInTheDocument()
    expect(within(widget).getByText('изменение: +1$/МТТ')).toBeInTheDocument()
    expect(within(widget).queryByText(/при текущем темпе/)).not.toBeInTheDocument()
    await waitFor(() => {
      expect(widget.querySelector('.pace-projection-item .tempo-val')?.textContent?.replace(/\s/g, '')).toBe('~1661334турнира')
    })
    expect(within(widget).getAllByText('2k').length).toBeGreaterThanOrEqual(1)
    expect(within(widget).queryByText('1k')).not.toBeInTheDocument()
  })

  it('recalculates pace points and tooltip results for 1k, 5k and 10k steps without changing the overall rate or finish', async () => {
    fetchPublicData.mockResolvedValue(makePaceStepData())
    render(<App />)
    const widget = await screen.findByTestId('pace-widget')
    const selector = within(widget).getByRole('combobox', { name: translate('ru', 'pace_chart_step_label') })
    expect(selector).toHaveValue('2000')
    expect([...selector.options].map(option => option.value)).toEqual(['1000', '2000', '5000', '10000'])
    expect(widget.querySelectorAll('.pace-segment')).toHaveLength(7)

    const rate = () => widget.querySelector('.pace-rate-item .mps-value')?.textContent
    const projection = () => widget.querySelector('.pace-projection-item .tempo-val')?.textContent?.replace(/\s/g, '')
    expect(rate()).toBe('+1.5$/МТТ')
    expect(projection()).toBe('~6737500турниров')
    const originalRate = rate()
    const originalProjection = projection()
    let previousLine = widget.querySelector('.pace-line:not(.partial)')?.getAttribute('d')
    const normalizedText = node => node?.textContent?.replace(/\s/g, '')
    const expectTooltip = ({ profit, tournaments, rate: segmentRate, partial = false }) => {
      const tooltip = widget.querySelector('.pace-point-tooltip')
      expect(tooltip).toBeInTheDocument()
      expect([...tooltip.querySelectorAll('.pace-formula-eq b')].map(normalizedText))
        .toEqual([profit, String(tournaments), segmentRate])
      const countRow = within(tooltip).getByText(translate('ru', 'pace_tip_tournaments')).closest('.pace-point-tooltip-row')
      expect(normalizedText(countRow.querySelector('b'))).toBe(`${tournaments}МТТ`)
      if (partial) {
        expect(within(tooltip).getByText(translate('ru', 'pace_tip_partial'))).toBeInTheDocument()
        const netRow = within(tooltip).getByText(translate('ru', 'pace_tip_net')).closest('.pace-point-tooltip-row')
        expect(normalizedText(netRow.querySelector('b'))).toBe(profit)
      }
    }

    for (const sample of [
      { step: 1000, points: 13, firstLabel: '1k: +2$/МТТ', fullProfit: '+2.0k$', fullRate: '+2$/МТТ', partialMtt: 500, partialProfit: '+1.5k$' },
      { step: 5000, points: 3, firstLabel: '5k: +0.8$/МТТ', fullProfit: '+4.0k$', fullRate: '+0.8$/МТТ', partialMtt: 2500, partialProfit: '+7.5k$' },
      { step: 10000, points: 2, firstLabel: '10k: +1.1$/МТТ', fullProfit: '+11.0k$', fullRate: '+1.1$/МТТ', partialMtt: 2500, partialProfit: '+7.5k$' },
    ]) {
      fireEvent.change(selector, { target: { value: String(sample.step) } })
      expect(selector).toHaveValue(String(sample.step))
      expect(widget.querySelector('.pace-point-tooltip')).toBeNull()
      expect(widget.querySelectorAll('.pace-segment')).toHaveLength(sample.points)
      expect(widget.querySelectorAll('.pace-segment.partial')).toHaveLength(1)
      expect(widget.querySelectorAll('.pace-segment .pace-dot')).toHaveLength(sample.points)
      expect(within(widget).getByRole('img', {
        name: translate('ru', 'pace_chart_label').replace('{step}', String(sample.step)),
      })).toBeInTheDocument()
      const nextLine = widget.querySelector('.pace-line:not(.partial)')?.getAttribute('d')
      expect(nextLine).not.toBe(previousLine)
      previousLine = nextLine
      expect(rate()).toBe(originalRate)
      expect(projection()).toBe(originalProjection)

      fireEvent.click(within(widget).getByRole('button', { name: sample.firstLabel }))
      expectTooltip({ profit: sample.fullProfit, tournaments: sample.step, rate: sample.fullRate })
      if (sample.step === 1000) {
        fireEvent.click(within(widget).getByRole('button', { name: '4k: -1$/МТТ' }))
        expectTooltip({ profit: '-1.0k$', tournaments: 1000, rate: '-1$/МТТ' })
      }
      fireEvent.click(widget.querySelector('.pace-segment.partial'))
      expectTooltip({ profit: sample.partialProfit, tournaments: sample.partialMtt, rate: '+3$/МТТ', partial: true })
      expect(widget.querySelector('.pace-line.partial')).toBeInTheDocument()
    }
  })

  it('persists the selected pace step after unmount and a fresh mount', async () => {
    fetchPublicData.mockResolvedValue(makePaceStepData())
    const firstRender = render(<App />)
    let widget = await screen.findByTestId('pace-widget')
    fireEvent.change(within(widget).getByRole('combobox', { name: translate('ru', 'pace_chart_step_label') }),
      { target: { value: '5000' } })
    expect(widget.querySelectorAll('.pace-segment')).toHaveLength(3)
    expect(localStorage.getItem('rpt_pace_bin_size')).toBe('5000')
    firstRender.unmount()

    render(<App />)
    widget = await screen.findByTestId('pace-widget')
    expect(within(widget).getByRole('combobox', { name: translate('ru', 'pace_chart_step_label') })).toHaveValue('5000')
    expect(widget.querySelectorAll('.pace-segment')).toHaveLength(3)
    expect(within(widget).getByRole('button', { name: '5k: +0.8$/МТТ' })).toBeInTheDocument()
  })

  it('falls back to a safe 2k step when the saved step is zero', async () => {
    localStorage.setItem('rpt_pace_bin_size', '0')
    fetchPublicData.mockResolvedValue(makePaceStepData())
    render(<App />)
    const widget = await screen.findByTestId('pace-widget')
    expect(within(widget).getByRole('combobox', { name: translate('ru', 'pace_chart_step_label') })).toHaveValue('2000')
    expect(widget.querySelectorAll('.pace-segment')).toHaveLength(7)
    expect(within(widget).getByRole('button', { name: '2k: +2$/МТТ' })).toBeInTheDocument()
    expect(localStorage.getItem('rpt_pace_bin_size')).toBe('2000')
  })

  it('retains the selected pace step while changing the shared week, month and all-time period', async () => {
    fetchPublicData.mockResolvedValue(makePaceStepData())
    render(<App />)
    const widget = await screen.findByTestId('pace-widget')
    const selector = within(widget).getByRole('combobox', { name: translate('ru', 'pace_chart_step_label') })
    fireEvent.change(selector, { target: { value: '5000' } })

    fireEvent.click(within(widget).getByText(translate('ru', 'period_week')))
    expect(selector).toHaveValue('5000')
    expect(widget.querySelectorAll('.pace-segment')).toHaveLength(2)
    expect(within(widget).getByRole('button', { name: '5k: +3$/МТТ' })).toBeInTheDocument()
    fireEvent.click(widget.querySelector('.pace-segment.partial'))
    const weekTooltip = widget.querySelector('.pace-point-tooltip')
    expect([...weekTooltip.querySelectorAll('.pace-formula-eq b')].map(node => node.textContent.replace(/\s/g, '')))
      .toEqual(['+1.5k$', '500', '+3$/МТТ'])

    for (const period of ['period_month', 'period_all']) {
      fireEvent.click(within(widget).getByText(translate('ru', period)))
      expect(selector).toHaveValue('5000')
      expect(widget.querySelectorAll('.pace-segment')).toHaveLength(3)
      expect(within(widget).getByRole('button', { name: '5k: +0.8$/МТТ' })).toBeInTheDocument()
    }
    expect(localStorage.getItem('rpt_pace_bin_size')).toBe('5000')
  })

  it('keeps dense 1k pace labels and point hit areas separated on mobile without dropping the latest total', async () => {
    const previousWidth = window.innerWidth
    window.innerWidth = 375
    const mobileMock = vi.spyOn(responsive, 'useIsMobile').mockReturnValue(true)
    try {
      const now = Math.floor(Date.now() / 1000)
      const totals = [...Array.from({ length: 37 }, (_, i) => (i + 1) * 1000), 37677]
      const brHistory = totals.map((total, i) => {
        const previousTotal = i === 0 ? 0 : totals[i - 1]
        const tournaments = total - previousTotal
        return {
          id: `mobile-pace-${i}`,
          timestamp: now - (totals.length - i) * 3600,
          date: `M${i + 1}`,
          brPrev: 10000 + previousTotal,
          brAfter: 10000 + total,
          sessionResult: tournaments,
          tournaments,
          totalTournaments: total,
          text: `Mobile pace session ${i + 1}`,
        }
      })
      fetchPublicData.mockResolvedValue(makeMockData({
        meta: { ...makeMockData().meta, brHistory, totalTournaments: 37677 },
      }))
      render(<App />)
      const widget = await screen.findByTestId('pace-widget')
      fireEvent.change(within(widget).getByRole('combobox', { name: translate('ru', 'pace_chart_step_label') }),
        { target: { value: '1000' } })

      const labels = [...widget.querySelectorAll('.pace-x-label')]
        .sort((a, b) => Number(a.getAttribute('x')) - Number(b.getAttribute('x')))
      expect(labels.length).toBeGreaterThan(2)
      expect(labels.at(-1).textContent).toBe('37.7k')
      // Roboto Mono axis labels are 10px here. Estimate each rendered glyph
      // independently of the application's thinning decisions (jsdom has no
      // SVG text metrics); all neighbouring visible labels must fit.
      const labelRects = labels.map(label => estimatedSvgTextRect(label, 10))
      for (let i = 1; i < labelRects.length; i++) {
        expect(rectsOverlap(labelRects[i - 1], labelRects[i])).toBe(false)
      }

      const points = [...widget.querySelectorAll('.pace-segment')].map(segment => {
        const dot = segment.querySelector('.pace-dot')
        return { x: Number(dot.getAttribute('cx')), y: Number(dot.getAttribute('cy')),
          radius: Number(segment.querySelector('.pace-dot-hit').getAttribute('r')) }
      })
      // Thinning labels must preserve all 37 completed chunks and the tail.
      expect(points).toHaveLength(38)
      expect(widget.querySelectorAll('.pace-segment.partial')).toHaveLength(1)
      for (const [i, point] of points.entries()) {
        const nearestDistance = Math.min(...points.filter((_, j) => i !== j)
          .map(other => Math.hypot(other.x - point.x, other.y - point.y)))
        expect(point.radius).toBeGreaterThan(0)
        expect(point.radius).toBeLessThan(nearestDistance / 2)
      }
    } finally {
      mobileMock.mockRestore()
      window.innerWidth = previousWidth
    }
  })

  it('drops the colliding full-bin pace label when the total sits just past a bin', async () => {
    const now = Math.floor(Date.now() / 1000)
    const totals = [2000, 4000, 6000, 8000, 10000, 12000, 14000, 14165]
    let br = 10000
    const brHistory = totals.map((total, i) => {
      const brPrev = br
      br += 1500
      return {
        brAfter: br,
        brPrev,
        date: `D${i + 1}`,
        timestamp: now - (totals.length - i) * 86400,
        sessionResult: 1500,
        totalTournaments: total,
        tournaments: i === 0 ? total : total - totals[i - 1],
        text: `Session ${i + 1}`,
      }
    })
    fetchPublicData.mockResolvedValue(makeMockData({
      meta: { ...makeMockData().meta, brHistory, totalTournaments: 14165 },
    }))

    render(<App />)
    const widget = await screen.findByTestId('pace-widget')
    const labels = [...widget.querySelectorAll('.pace-x-label')]
      .map((el) => ({ x: Number(el.getAttribute('x')), txt: el.textContent.trim() }))
      .filter((l) => Number.isFinite(l.x))

    // the current-total label stays; the full-bin tick it would overlap is dropped
    expect(labels.some((l) => l.txt === '14.2k')).toBe(true)
    expect(labels.some((l) => l.txt === '14k')).toBe(false)
    // no two x-axis labels collide (within 30px)
    for (let i = 0; i < labels.length; i++) {
      for (let j = i + 1; j < labels.length; j++) {
        expect(Math.abs(labels[i].x - labels[j].x)).toBeGreaterThanOrEqual(30)
      }
    }
  })

  it.each([1000, 2000, 5000, 10000])('places the fitted pace trend value outside the plot at a %i MTT step', async (binSize) => {
    const now = Math.floor(Date.now() / 1000)
    const rates = [-35, 12, 18, 22.8]
    const startBankroll = 500000
    let br = startBankroll
    localStorage.setItem('rpt_pace_bin_size', String(binSize))
    const brHistory = rates.map((rate, i) => {
      const brPrev = br
      const tournaments = binSize
      br += rate * tournaments
      return {
        brAfter: br,
        brPrev,
        date: `T${i + 1}`,
        timestamp: now - (rates.length - i) * 86400,
        sessionResult: rate * tournaments,
        totalTournaments: (i + 1) * tournaments,
        tournaments,
        text: `Pace label overlap session ${i + 1}`,
      }
    })
    fetchPublicData.mockResolvedValue(makeMockData({
      meta: { ...makeMockData().meta, startBankroll, brHistory, totalTournaments: rates.length * binSize },
    }))

    render(<App />)
    const widget = await screen.findByTestId('pace-widget')
    const meta = widget.querySelector('.pace-chart-meta')
    const legend = widget.querySelector('.pace-trend-legend')
    const trendLabel = legend?.querySelector('.pace-trend-label')
    const latestValue = widget.querySelector('.pace-segment.latest .pace-chart-value')
    const latestDot = widget.querySelector('.pace-segment.latest .pace-dot')

    expect(legend).toBeInTheDocument()
    expect(trendLabel).toBeInTheDocument()
    expect(trendLabel.tagName).toBe('SPAN')
    expect(trendLabel).toHaveTextContent('+31.4$')
    expect(legend.parentElement).toBe(meta)
    expect(trendLabel.closest('.pace-chart-meta')).toBe(meta)
    expect(trendLabel.closest('.pace-chart-wrap')).toBeNull()
    expect(trendLabel.closest('svg')).toBeNull()
    expect(widget.querySelector('.pace-chart-wrap .pace-trend-label')).toBeNull()
    expect(widget.querySelector('.pace-trend-plate')).toBeNull()
    expect(widget.querySelector('.pace-trend-line')).toBeInTheDocument()
    expect(within(meta).getByRole('combobox', { name: translate('ru', 'pace_chart_step_label') }))
      .toHaveValue(String(binSize))
    expect(localStorage.getItem('rpt_pace_bin_size')).toBe(String(binSize))
    expect(widget.querySelectorAll('.pace-segment')).toHaveLength(rates.length)
    expect(latestValue).toBeInTheDocument()
    expect(latestDot).toBeInTheDocument()
  })

  it('renders the incomplete pace chunk as a muted partial marker', async () => {
    const now = Math.floor(Date.now() / 1000)
    const brs = [22000, 46000, 1000]
    const totals = [2000, 4000, 4500]
    const brHistory = brs.map((brAfter, i) => {
      const brPrev = i === 0 ? 10000 : brs[i - 1]
      return {
        brAfter,
        brPrev,
        date: `P${i + 1}`,
        timestamp: now - (3 - i) * 86400,
        sessionResult: brAfter - brPrev,
        totalTournaments: totals[i],
        tournaments: i === 0 ? totals[i] : totals[i] - totals[i - 1],
        text: `Pace session ${i + 1}`,
      }
    })
    fetchPublicData.mockResolvedValue(makeMockData({
      meta: {
        ...makeMockData().meta,
        brHistory,
        totalTournaments: 4500,
      },
    }))

    render(<App />)
    const widget = await screen.findByTestId('pace-widget')
    expect(within(widget).getAllByText('4.5k').length).toBeGreaterThanOrEqual(1)
    expect(widget.querySelector('.pace-segment.partial')).toBeInTheDocument()
    expect(widget.querySelector('.pace-dot-partial-ring')).toBeInTheDocument()
    expect(widget.querySelector('.pace-line.partial')).toBeInTheDocument()
    const plotLeft = Number(widget.querySelector('.pace-plot-bg')?.getAttribute('x'))
    const trendPath = widget.querySelector('.pace-trend-line')?.getAttribute('d')
    const trendCoords = trendPath?.match(/^M ([\d.]+) ([\d.]+) L ([\d.]+) ([\d.]+)/)
    const trendStart = trendPath?.match(/^M ([\d.]+) /)
    const fullDots = [...widget.querySelectorAll('.pace-segment:not(.partial) .pace-dot')]
    const lastFullDotX = Number(fullDots[fullDots.length - 1]?.getAttribute('cx'))
    const partialDotX = Number(widget.querySelector('.pace-segment.partial .pace-dot')?.getAttribute('cx'))
    expect(Number(trendStart?.[1])).toBeCloseTo(plotLeft, 1)
    // fitted on full chunks, drawn to the plot edge — the dashes must reach
    // the partial tail instead of stopping short (channel report)
    expect(Number(trendCoords?.[3])).toBeCloseTo(partialDotX, 1)
    expect(Number(trendCoords?.[3])).toBeGreaterThan(lastFullDotX)
    expect(Number(trendCoords?.[4])).toBeLessThan(Number(trendCoords?.[2]))
    expect(widget.querySelector('.pace-trend.rising')).toBeInTheDocument()
  })

  it('recalculates the pace trend from full 2k chunks', async () => {
    const now = Math.floor(Date.now() / 1000)
    const totals = [2000, 4000, 6000]
    const buildHistory = brs => brs.map((brAfter, i) => {
      const brPrev = i === 0 ? 10000 : brs[i - 1]
      return {
        brAfter,
        brPrev,
        date: `T${i + 1}`,
        timestamp: now - (3 - i) * 86400,
        sessionResult: brAfter - brPrev,
        totalTournaments: totals[i],
        tournaments: i === 0 ? totals[i] : totals[i] - totals[i - 1],
        text: `Trend session ${i + 1}`,
      }
    })

    fetchPublicData.mockResolvedValue(makeMockData({
      meta: {
        ...makeMockData().meta,
        brHistory: buildHistory([22000, 46000, 82000]),
        totalTournaments: 6000,
      },
    }))
    const { unmount } = render(<App />)
    const risingWidget = await screen.findByTestId('pace-widget')
    expect(risingWidget.querySelector('.pace-trend.rising')).toBeInTheDocument()

    unmount()
    fetchPublicData.mockReset()
    fetchPublicData.mockResolvedValue(makeMockData({
      meta: {
        ...makeMockData().meta,
        brHistory: buildHistory([46000, 70000, 82000]),
        totalTournaments: 6000,
      },
    }))
    render(<App />)
    const fallingWidget = await screen.findByTestId('pace-widget')
    expect(fallingWidget.querySelector('.pace-trend.falling')).toBeInTheDocument()
  })

  it('anchors activity chart edge labels inside the SVG bounds', async () => {
    const day = 86400
    const posts = Array.from({ length:61 }, (_, i) => ({
      id: `activity-${i}`,
      author: i % 5 === 0 ? 'Romeopro' : `User${i}`,
      text: `Activity post ${i}`,
      likes: i % 10,
      timestamp: 1710028800 + i * day,
      date: `D${i}`,
      rating: 1000,
      msgCount: i,
      regData: '2024',
      brAfter: null,
      images: [],
      url: `https://forum.gipsyteam.ru/activity-${i}`,
    }))
    fetchPublicData.mockResolvedValue(makeMockData({ posts }))
    render(<App />)
    expect(await screen.findByText(new RegExp(translate('ru', 'chart_activity')))).toBeInTheDocument()
    fireEvent.click(screen.getAllByText(translate('ru', 'period_all_marathon'))[0])

    const labels = [...document.querySelectorAll('.chart-label')]
    expect(labels.length).toBeGreaterThan(1)
    expect(labels.length).toBeLessThanOrEqual(9)
    expect(labels[0].getAttribute('text-anchor')).toBe('start')
    expect(labels.at(-1).getAttribute('text-anchor')).toBe('end')

    const estimatedLabelWidth = 30
    const minimumGap = 8
    const bounds = labels.map(label => {
      const x = Number(label.getAttribute('x'))
      const anchor = label.getAttribute('text-anchor')
      return {
        left: anchor === 'start' ? x : anchor === 'end' ? x - estimatedLabelWidth : x - estimatedLabelWidth / 2,
        right: anchor === 'start' ? x + estimatedLabelWidth : anchor === 'end' ? x : x + estimatedLabelWidth / 2,
      }
    })
    for (let i = 1; i < bounds.length; i++) {
      expect(bounds[i].left - bounds[i - 1].right).toBeGreaterThanOrEqual(minimumGap)
    }
  })

  it.each([1, 7, 30, 200, 201, 209, 365, 730, 1000])(
    'keeps every activity bar visible and selectable across %i marathon days',
    async (days) => {
      const base = makeMockData()
      const start = Date.UTC(2024, 0, 1, 12) / 1000
      const posts = Array.from({ length: days }, (_, i) => ({
        ...base.posts[1],
        id: `long-activity-${i}`,
        text: `Marathon activity day ${i + 1}`,
        timestamp: start + i * 86400,
        url: `https://forum.gipsyteam.ru/long-activity-${i}`,
      }))
      fetchPublicData.mockResolvedValue(makeMockData({ posts }))
      // activity windows now end on today (Warsaw calendar), so "today" is pinned to the last post's day
      vi.useFakeTimers({ toFake: ['Date'] })
      vi.setSystemTime(posts.at(-1).timestamp * 1000)
      render(<App />)
      const heading = await screen.findByText(translate('ru', 'chart_activity'))
      const chart = heading.closest('.chart-wrap')
      fireEvent.click(within(chart).getByRole('button', {
        name: translate('ru', 'period_all_marathon'),
      }))

      const svg = chart.querySelector('svg')
      const [,, width, height] = svg.getAttribute('viewBox').split(' ').map(Number)
      const rects = [...svg.querySelectorAll('.activity-bar-rect')]
      expect(rects).toHaveLength(days)
      let previousEnd = 0
      for (const rect of rects) {
        const x = Number(rect.getAttribute('x'))
        const y = Number(rect.getAttribute('y'))
        const barWidth = Number(rect.getAttribute('width'))
        const barHeight = Number(rect.getAttribute('height'))
        expect([x, y, barWidth, barHeight].every(Number.isFinite)).toBe(true)
        expect(barWidth).toBeGreaterThan(0)
        expect(barHeight).toBeGreaterThan(0)
        expect(x).toBeGreaterThanOrEqual(previousEnd - 1e-8)
        expect(x + barWidth).toBeLessThanOrEqual(width + 1e-8)
        expect(y).toBeGreaterThanOrEqual(0)
        expect(y + barHeight).toBeLessThanOrEqual(height)
        previousEnd = x + barWidth
      }
      expect(previousEnd).toBeCloseTo(width, 6)

      const lastBar = rects.at(-1).closest('.activity-bar')
      fireEvent.keyDown(lastBar, { key: 'Enter' })
      expect(lastBar).toHaveAttribute('aria-pressed', 'true')
      expect(within(chart).getByText(posts.at(-1).text)).toBeInTheDocument()
      fireEvent.keyDown(lastBar, { key: ' ' })
      expect(lastBar).toHaveAttribute('aria-pressed', 'false')

      for (const [period, count] of [['period_week', 7], ['period_month', 30]]) {
        fireEvent.click(within(chart).getByRole('button', { name: translate('ru', period) }))
        const periodRects = [...chart.querySelectorAll('.activity-bar-rect')]
        // calendar windows: always 7 / 30 days, quiet days included as empty bars
        expect(periodRects).toHaveLength(count)
        expect(periodRects.every(rect => Number(rect.getAttribute('width')) > 0)).toBe(true)
      }
      vi.useRealTimers()
    },
  )

  it('uses semantic event labels on the marathon X axis', async () => {
    const base = makeMockData()
    const brs = [18000, 31000, 48000, 76000, 91000, 101000, 122000, 121000, 112000, 119000]
    const totals = [1000, 2000, 3000, 4000, 5000, 6000, 7800, 8400, 9200, 10000]
    const brHistory = brs.map((brAfter, i) => {
      const brPrev = i === 0 ? 10000 : brs[i - 1]
      const totalTournaments = totals[i]
      return {
        brAfter,
        brPrev,
        date: `D${i + 1}`,
        timestamp: 1712300000 + i * 86400,
        sessionResult: brAfter - brPrev,
        totalTournaments,
        tournaments: i === 0 ? totalTournaments : totalTournaments - totals[i - 1],
        text: `Session ${i + 1}`,
      }
    })
    fetchPublicData.mockResolvedValue(makeMockData({
      meta: {
        ...base.meta,
        brHistory,
        totalTournaments: 10000,
      },
    }))

    render(<App />)
    expect(await screen.findByText(new RegExp(translate('ru', 'chart_marathon').replace(/[.*+?^${}()|[\]\\]/g, '\\$&')))).toBeInTheDocument()

    const labels = [...document.querySelectorAll('.mc-xaxis-label-main')].map(label => label.textContent)
    const allAxisText = [...document.querySelectorAll('.mc-xaxis-label-main, .mc-xaxis-label-sub')]
      .map(label => label.textContent)
      .join(' ')
    const bestLabel = document.querySelector('.mc-x-tick.best .mc-xaxis-label-main')
    const peakCallout = document.querySelector('.mc-peak-callout')
    expect(allAxisText).toContain('$100k')
    expect(bestLabel?.textContent).toMatch(/^\+/)
    expect(labels.some(label => label?.includes('БЕСТ'))).toBe(false)
    expect(labels.some(label => label?.includes('ВОРСТ'))).toBe(false)
    expect(allAxisText).not.toContain('ПИК')
    expect(document.querySelector('.mc-x-tick.peak')).not.toBeInTheDocument()
    expect(peakCallout).toBeInTheDocument()
    expect(peakCallout).toHaveAttribute('data-idx', '6')
    expect(peakCallout?.textContent).toContain('ПИК')
    expect(peakCallout?.textContent).toContain('$122k')
    expect(document.querySelector('.mc-x-tick.milestone')).toBeInTheDocument()
    expect(document.querySelector('.mc-x-tick.best')).toBeInTheDocument()
    expect(document.querySelector('.mc-x-tick.worst')).toBeInTheDocument()
    expect(document.querySelectorAll('.mc-profit-band')).toHaveLength(0)
    expect(document.querySelector('.mc-plot-glow')).toBeInTheDocument()
    expect(document.querySelector('.mc-line-aura')).toBeInTheDocument()
    expect(document.querySelector('.mc-line-highlight')).toBeInTheDocument()
    const mainLinePath = document.querySelector('.mc-line-main')?.getAttribute('d')
    expect(mainLinePath).toContain(' L ')
    expect(mainLinePath).not.toContain(' C ')
    expect(document.querySelectorAll('#mcLineGrad stop').length).toBeGreaterThan(brHistory.length)
  })

  it('labels the first session and the sustained $10k recovery point', async () => {
    const base = makeMockData()
    const brs = [
      9954, 8710, 9099, 12321, 6737, 5257, 3020, 3211,
      2876, 4192, 6902, 10371, 9957, 8697, 10270, 10190,
      11334, 22131,
    ]
    const totals = [
      167, 391, 621, 832, 1090, 1302, 1547, 1771,
      1999, 2254, 2501, 3314, 3565, 3840, 4101, 4307,
      4625, 4882,
    ]
    const startTs = Date.UTC(2026, 2, 11, 12, 0, 0) / 1000
    const brHistory = brs.map((brAfter, i) => {
      const brPrev = i === 0 ? 10000 : brs[i - 1]
      const totalTournaments = totals[i]
      return {
        brAfter,
        brPrev,
        date: `D${i + 1}`,
        timestamp: startTs + i * 86400,
        sessionResult: brAfter - brPrev,
        totalTournaments,
        tournaments: i === 0 ? totalTournaments : totalTournaments - totals[i - 1],
        text: `Session ${i + 1}`,
      }
    })
    fetchPublicData.mockResolvedValue(makeMockData({
      meta: {
        ...base.meta,
        brHistory,
        totalTournaments: totals.at(-1),
      },
    }))

    render(<App />)
    expect(await screen.findByText(new RegExp(translate('ru', 'chart_marathon').replace(/[.*+?^${}()|[\]\\]/g, '\\$&')))).toBeInTheDocument()

    expect(document.querySelector('.mc-x-tick.start .mc-xaxis-label-main')?.textContent).toBe('первая сессия')
    expect(document.querySelector('.mc-x-tick.recovery .mc-xaxis-label-main')?.textContent).toBe('$10k')
    expect(document.querySelector('.mc-x-tick.recovery .mc-xaxis-label-sub')?.textContent).toContain('перелом')
    const axisText = [...document.querySelectorAll('.mc-xaxis-label-main, .mc-xaxis-label-sub')]
      .map(label => label.textContent)
      .join(' ')
    expect(axisText).not.toContain('167')
  })

  it('labels filtered marathon start with baseline profit and tournaments', async () => {
    const base = makeMockData()
    const now = Math.floor(Date.now() / 1000)
    const day = 86400
    const brHistory = [
      { brAfter: 30000, timestamp: now - 60 * day, sessionResult: 20000, totalTournaments: 1000, tournaments: 1000, text: 'Old 1' },
      { brAfter: 55000, timestamp: now - 40 * day, sessionResult: 25000, totalTournaments: 2000, tournaments: 1000, text: 'Old 2' },
      { brAfter: 62000, timestamp: now - 20 * day, sessionResult: 7000, totalTournaments: 2500, tournaments: 500, text: 'Month 1' },
      { brAfter: 70000, timestamp: now - 10 * day, sessionResult: 8000, totalTournaments: 3000, tournaments: 500, text: 'Month 2' },
      { brAfter: 68000, timestamp: now - 2 * day, sessionResult: -2000, totalTournaments: 3300, tournaments: 300, text: 'Month 3' },
    ]
    fetchPublicData.mockResolvedValue(makeMockData({
      meta: {
        ...base.meta,
        brHistory,
        totalTournaments: 3300,
      },
    }))

    render(<App />)
    expect(await screen.findByText(new RegExp(translate('ru', 'chart_marathon').replace(/[.*+?^${}()|[\]\\]/g, '\\$&')))).toBeInTheDocument()
    fireEvent.click(screen.getAllByText(translate('ru', 'period_month'))[0])

    await waitFor(() => expect(document.querySelector('.mc-x-tick.range-start')).toBeInTheDocument())
    const allAxisText = [...document.querySelectorAll('.mc-xaxis-label-main, .mc-xaxis-label-sub')]
      .map(label => label.textContent)
      .join(' ')

    expect(allAxisText).toContain('СТАРТ +45.0k$')
    expect(allAxisText).toContain('2\u202F000 МТТ')
  })

  it('moves the in-plot peak callout to a new all-time high automatically', async () => {
    const base = makeMockData()
    const brs = [20000, 55000, 52000, 140000]
    const brHistory = brs.map((brAfter, i) => {
      const brPrev = i === 0 ? 10000 : brs[i - 1]
      return {
        brAfter,
        brPrev,
        date: `D${i + 1}`,
        timestamp: 1712300000 + i * 86400,
        sessionResult: brAfter - brPrev,
        totalTournaments: (i + 1) * 1000,
        tournaments: 1000,
        text: `Session ${i + 1}`,
      }
    })
    fetchPublicData.mockResolvedValue(makeMockData({
      meta: {
        ...base.meta,
        brHistory,
        totalTournaments: 4000,
      },
    }))

    render(<App />)
    expect(await screen.findByText(new RegExp(translate('ru', 'chart_marathon').replace(/[.*+?^${}()|[\]\\]/g, '\\$&')))).toBeInTheDocument()

    const peakCallout = document.querySelector('.mc-peak-callout')
    const peakRect = peakCallout?.querySelector('.mc-peak-callout-bg')
    const peakLine = peakCallout?.querySelector('.mc-peak-callout-line')
    // The record is the latest report here and also the best day (+$88k), so it carries the best-day
    // plate, clamped right beside the dot. The peak plate docks to that plate: its leader starts on the
    // plate's edge. It used to start at the dot and run through the plate's text (owner report, 2026-11-17).
    const bestPlate = document.querySelector('.mc-milestone-callout.best .mc-milestone-plate')
    const axisText = [...document.querySelectorAll('.mc-xaxis-label-main, .mc-xaxis-label-sub')]
      .map(label => label.textContent)
      .join(' ')
    expect(peakCallout).toHaveAttribute('data-idx', '3')
    expect(peakCallout?.textContent).toContain('ПИК')
    expect(peakCallout?.textContent).toContain('$140k')
    expect(Number(peakRect?.getAttribute('x'))).toBeGreaterThan(300)
    const peakBounds = {
      left: Number(peakRect?.getAttribute('x')) - 12,
      right: Number(peakRect?.getAttribute('x')) + Number(peakRect?.getAttribute('width')) + 12,
      top: Number(peakRect?.getAttribute('y')) - 12,
      bottom: Number(peakRect?.getAttribute('y')) + Number(peakRect?.getAttribute('height')) + 12,
    }
    const coveredDots = [...document.querySelectorAll('.mc-dot')].filter(dot => {
      const x = Number(dot.getAttribute('cx'))
      const y = Number(dot.getAttribute('cy'))
      return x >= peakBounds.left && x <= peakBounds.right && y >= peakBounds.top && y <= peakBounds.bottom
    })
    expect(coveredDots).toHaveLength(0)
    expect(peakCallout).toHaveAttribute('data-docked', 'true')
    expect(document.querySelector('.mc-milestone-callout.best')).toHaveAttribute('data-source-index', '3')
    expect(Number(peakLine?.getAttribute('x1'))).toBeCloseTo(Number(bestPlate?.getAttribute('x')), 5)
    expect(Number(peakLine?.getAttribute('y1'))).toBeGreaterThanOrEqual(Number(bestPlate?.getAttribute('y')))
    expect(Number(peakLine?.getAttribute('y1')))
      .toBeLessThanOrEqual(Number(bestPlate?.getAttribute('y')) + Number(bestPlate?.getAttribute('height')))
    expect(Number(peakLine?.getAttribute('x2')))
      .toBeCloseTo(Number(peakRect?.getAttribute('x')) + Number(peakRect?.getAttribute('width')), 5)
    expect(Math.hypot(
      Number(peakLine?.getAttribute('x2')) - Number(peakLine?.getAttribute('x1')),
      Number(peakLine?.getAttribute('y2')) - Number(peakLine?.getAttribute('y1')),
    )).toBeLessThan(120)
    expect(axisText).not.toContain('ПИК')
  })

  it('thins milestone labels when event labels crowd the chart tail', async () => {
    const base = makeMockData()
    const brs = [18000, 31000, 48000, 76000, 101000, 126000, 176000, 156000, 153000]
    const brHistory = brs.map((brAfter, i) => {
      const brPrev = i === 0 ? 10000 : brs[i - 1]
      return {
        brAfter,
        brPrev,
        date: `D${i + 1}`,
        timestamp: 1712300000 + i * 86400,
        sessionResult: brAfter - brPrev,
        totalTournaments: (i + 1) * 1000,
        tournaments: 1000,
        text: `Session ${i + 1}`,
      }
    })
    fetchPublicData.mockResolvedValue(makeMockData({
      meta: {
        ...base.meta,
        brHistory,
        totalTournaments: 9000,
      },
    }))

    render(<App />)
    expect(await screen.findByText(new RegExp(translate('ru', 'chart_marathon').replace(/[.*+?^${}()|[\]\\]/g, '\\$&')))).toBeInTheDocument()

    const allAxisText = [...document.querySelectorAll('.mc-xaxis-label-main, .mc-xaxis-label-sub')]
      .map(label => label.textContent)
      .join(' ')

    expect(document.querySelector('.mc-x-tick.best .mc-xaxis-label-main')?.textContent).toMatch(/^\+/)
    expect(allAxisText).not.toContain('БЕСТ')
    expect(allAxisText).not.toContain('ПИК')
    expect(allAxisText).toContain('$100k')
    expect(allAxisText).not.toContain('$75k')
    expect(allAxisText).not.toContain('$125k')
    expect(allAxisText).not.toContain('$150k')
    expect(new Set([...document.querySelectorAll('.mc-xaxis-label-main')].map(label => label.getAttribute('y'))).size).toBe(1)
    expect(new Set([...document.querySelectorAll('.mc-xaxis-label-sub')].map(label => label.getAttribute('y'))).size).toBe(1)
  })

  it('keeps adjacent best and worst marathon labels compact on one line', async () => {
    const base = makeMockData()
    const brs = [18000, 42000, 76000, 120000, 177800, 142600]
    const totals = [1000, 3500, 6500, 10000, 11700, 13957]
    const brHistory = brs.map((brAfter, i) => {
      const brPrev = i === 0 ? 10000 : brs[i - 1]
      const totalTournaments = totals[i]
      return {
        brAfter,
        brPrev,
        date: `D${i + 1}`,
        timestamp: 1712300000 + i * 86400,
        sessionResult: brAfter - brPrev,
        totalTournaments,
        tournaments: i === 0 ? totalTournaments : totalTournaments - totals[i - 1],
        text: `Session ${i + 1}`,
      }
    })
    fetchPublicData.mockResolvedValue(makeMockData({
      meta: {
        ...base.meta,
        brHistory,
        totalTournaments: totals.at(-1),
      },
    }))

    render(<App />)
    expect(await screen.findByText(new RegExp(translate('ru', 'chart_marathon').replace(/[.*+?^${}()|[\]\\]/g, '\\$&')))).toBeInTheDocument()

    const bestLabel = document.querySelector('.mc-x-tick.best .mc-xaxis-label-main')
    const worstLabel = document.querySelector('.mc-x-tick.worst .mc-xaxis-label-main')

    expect(bestLabel?.textContent).toMatch(/^\+/)
    expect(worstLabel?.textContent).toBe('-35.2k$')
    expect(bestLabel?.getAttribute('y')).toBe(worstLabel?.getAttribute('y'))
  })

  it('condenses dense same-sign marathon markers and uses rebuilt axes', async () => {
    const base = makeMockData()
    const brHistory = Array.from({ length:80 }, (_, i) => ({
      brAfter: 10000 + (i + 1) * 900,
      brPrev: 10000 + i * 900,
      date: `D${i + 1}`,
      timestamp: 1712300000 + i * 3600,
      sessionResult: 900,
      totalTournaments: (i + 1) * 100,
      tournaments: 100,
      text: `Session ${i + 1}`,
    }))
    fetchPublicData.mockResolvedValue(makeMockData({
      meta: {
        ...base.meta,
        brHistory,
        totalTournaments: 8000,
      },
    }))

    render(<App />)

    expect(await screen.findByText(new RegExp(translate('ru', 'chart_marathon').replace(/[.*+?^${}()|[\]\\]/g, '\\$&')))).toBeInTheDocument()
    expect(document.querySelectorAll('.mc-dot').length).toBeLessThan(brHistory.length)
    expect(document.querySelectorAll('.mc-dot-grouped-ring').length).toBeGreaterThan(0)
    const markers = [...document.querySelectorAll('g[data-start][data-end]')]
    const latestMarker = markers[markers.length - 1]
    const adjacentMarker = markers[markers.length - 2]
    const latestDot = latestMarker?.querySelector('.mc-dot')
    const adjacentAnchor = adjacentMarker?.querySelector('.mc-dot-cluster-hit') || adjacentMarker?.querySelector('.mc-dot')
    const groupedMarker = [...markers].reverse().find(m => Number(m.dataset.count) > 1)
    const groupedDot = groupedMarker?.querySelector('.mc-dot')
    const groupedClusterParts = groupedMarker?.querySelectorAll('.mc-dot-cluster-part') || []
    const latestX = Number(latestDot?.getAttribute('cx'))
    expect(Number(latestMarker?.dataset.start)).toBe(brHistory.length - 1)
    expect(Number(latestMarker?.dataset.end)).toBe(brHistory.length - 1)
    expect(Number(latestMarker?.dataset.count)).toBe(1)
    expect(groupedMarker).toBeTruthy()
    markers.forEach(m => expect(Number(m.dataset.count)).toBeLessThanOrEqual(6))
    if (groupedClusterParts.length) {
      expect(groupedClusterParts.length).toBeGreaterThan(1)
    } else {
      expect(groupedDot?.classList.contains('mc-dot-grouped') || groupedDot?.classList.contains('mc-dot-compacted')).toBe(true)
    }
    const visibleXs = [...document.querySelectorAll('.marathon-chart .mc-dot:not(.mc-dot-hidden)')]
      .filter((d) => d !== latestDot)
      .map((d) => Number(d.getAttribute('cx')))
    expect(Math.min(...visibleXs.map((x) => Math.abs(x - latestX)))).toBeGreaterThanOrEqual(13)
    expect(adjacentAnchor).toBeTruthy()
    expect(document.querySelectorAll('.mc-xlabel-bg')).toHaveLength(0)
    expect(document.querySelectorAll('.mc-ylabel-bg')).toHaveLength(0)
    expect(document.querySelectorAll('.mc-xaxis-label-main').length).toBeGreaterThan(0)
    expect(document.querySelectorAll('.mc-yaxis-label').length).toBeGreaterThan(0)

    const hoverTarget = groupedMarker?.querySelector('circle[fill="transparent"]')
    expect(hoverTarget).toBeTruthy()
    fireEvent.mouseEnter(hoverTarget)
    expect(document.querySelector('.mc-session-breakdown')).toBeInTheDocument()
    expect(document.querySelectorAll('.mc-session-row').length).toBeGreaterThan(1)
  })

  it('shows the cumulative MTT total in the marathon point tooltip', async () => {
    const base = makeMockData()
    const brHistory = Array.from({ length:80 }, (_, i) => ({
      brAfter: 10000 + (i + 1) * 900,
      brPrev: 10000 + i * 900,
      date: `D${i + 1}`,
      timestamp: 1712300000 + i * 3600,
      sessionResult: 900,
      totalTournaments: (i + 1) * 100,
      tournaments: 100,
      text: `Session ${i + 1}`,
    }))
    fetchPublicData.mockResolvedValue(makeMockData({
      meta: { ...base.meta, brHistory, totalTournaments: 8000 },
    }))

    render(<App />)
    expect(await screen.findByText(new RegExp(translate('ru', 'chart_marathon').replace(/[.*+?^${}()|[\]\\]/g, '\\$&')))).toBeInTheDocument()

    // innermost matching div = the stat cell (label + value). Exclude the
    // per-session line, whose label starts with the same prefix, and the
    // digit-less label div nested inside the cell.
    const totalLine = () => [...document.querySelectorAll('.mc-tooltip div')]
      .filter((d) => d.textContent.includes(translate('ru', 'tip_mtt_total'))
        && !d.textContent.includes(translate('ru', 'tip_mtt_since'))
        && !d.textContent.includes(translate('ru', 'tip_mtt_in_point'))
        && /\d/.test(d.textContent))
      .pop()
    const digits = (node) => (node?.textContent || '').replace(/\D/g, '')

    // latest point: cumulative total = 80 sessions x 100 MTT
    const markers = [...document.querySelectorAll('g[data-start][data-end]')]
    const latestMarker = markers[markers.length - 1]
    fireEvent.mouseEnter(latestMarker.querySelector('circle[fill="transparent"]'))
    expect(digits(totalLine())).toBe('8000')

    // a grouped marker reports the cumulative total at its last merged session
    const groupedMarker = [...markers].reverse().find(m => Number(m.dataset.count) > 1)
    expect(groupedMarker).toBeTruthy()
    fireEvent.mouseEnter(groupedMarker.querySelector('circle[fill="transparent"]'))
    const expected = (Number(groupedMarker.dataset.end) + 1) * 100
    expect(digits(totalLine())).toBe(String(expected))
  })

  it.each([1280, 375])('keeps dense historical sessions readable and accessible at %i px', async (width) => {
    const previousWidth = window.innerWidth
    window.innerWidth = width
    const mobileMock = vi.spyOn(responsive, 'useIsMobile').mockReturnValue(width <= 720)
    try {
      const base = makeMockData()
      let br = 10000, total = 0
      const changes = [
        ...Array.from({ length: 4 }, () => [5000, 2000]),
        ...Array.from({ length: 24 }, (_, i) => [i % 2 === 0 ? 1000 : -900, 20]),
        ...Array.from({ length: 30 }, () => [3000, 800]),
      ]
      const brHistory = changes.map(([profit, tournaments], i) => {
        const brPrev = br
        br += profit
        total += tournaments
        return { id: 'historical-' + i, brAfter: br, brPrev, sessionResult: profit,
          totalTournaments: total, tournaments, timestamp: Date.UTC(2026, 3, 25 + i, 12) / 1000,
          date: 'D' + i, text: 'Historical session ' + i }
      })
      fetchPublicData.mockResolvedValue(makeMockData({
        meta: { ...base.meta, brHistory, totalTournaments: total },
      }))
      render(<App />)
      await screen.findByTestId('pace-widget')
      await act(async () => {}) // let the load settle: a hover right after the mount can be lost
      const svg = document.querySelector('.marathon-chart .mc-svg')
      const markers = [...svg.querySelectorAll('g[data-start][data-end]')]
      let nextIndex = 0
      for (const marker of markers) {
        const { start, end, count } = marker.dataset
        expect(Number(start)).toBe(nextIndex)
        expect(Number(count)).toBe(Number(end) - Number(start) + 1)
        expect(Number(count)).toBeLessThanOrEqual(6)
        nextIndex = Number(end) + 1
      }
      expect(nextIndex).toBe(brHistory.length)
      const historical = markers.filter(m => Number(m.dataset.start) >= 4 && Number(m.dataset.end) < 28)
      expect(historical.length).toBeLessThanOrEqual(6)
      expect(historical.some(m => m.querySelector('.mc-dot-mixed-ring'))).toBe(true)

      const linePoints = parseLinearSvgPath(svg.querySelector('.mc-line-main').getAttribute('d'))
      expect(linePoints).toHaveLength(brHistory.length)
      const segments = [...svg.querySelectorAll('.mc-line-segment')]
      expect(segments).toHaveLength(brHistory.length - 1)
      segments.forEach((segment, i) => {
        expect(segment.dataset.sourceId).toBe(brHistory[i + 1].id)
        expect(Number(segment.getAttribute('x2'))).toBeCloseTo(linePoints[i + 1].x, 0)
        expect(Number(segment.getAttribute('y2'))).toBeCloseTo(linePoints[i + 1].y, 0)
      })
      // First and latest updates keep their own exact positions and identities.
      for (const marker of [markers[0], markers.at(-1)]) {
        expect(Number(marker.dataset.count)).toBe(1)
        const dot = marker.querySelector('.mc-dot')
        const point = linePoints[Number(marker.dataset.end)]
        expect(Number(dot.getAttribute('cx'))).toBeCloseTo(point.x, 0)
        expect(Number(dot.getAttribute('cy'))).toBeCloseTo(point.y, 0)
      }

      const group = historical.find(m => Number(m.dataset.count) > 1 && m.querySelector('.mc-dot-minor'))
      expect(group).toBeTruthy()
      if (width > 600) {
        const capture = svg.querySelector('.mc-hover-capture')
        // Move across close historical groups; a fixed 7-unit buffer skipped them.
        for (const marker of historical) {
          fireEvent.mouseMove(capture, { clientX: Number(marker.querySelector('.mc-dot').getAttribute('cx')) })
          const count = Number(marker.dataset.count)
          expect(document.querySelectorAll('.mc-session-row')).toHaveLength(count > 1 ? count : 0)
          const totalCell = [...document.querySelectorAll('.mc-tooltip div')]
            .filter(d => d.textContent.includes(translate('ru', 'tip_mtt_total'))
              && !d.textContent.includes(translate('ru', 'tip_mtt_since'))
              && !d.textContent.includes(translate('ru', 'tip_mtt_in_point')) && /\d/.test(d.textContent)).pop()
          expect(totalCell.textContent.replace(/\D/g, '')).toBe(String(brHistory[Number(marker.dataset.end)].totalTournaments))
        }
      } else {
        // A minor historical group must also be reachable by long-press.
        svg.getBoundingClientRect = () => ({ left: 0, top: 0, width: 360, height: 438 })
        const dot = group.querySelector('.mc-dot')
        fireEvent.touchStart(svg, { touches: [{ clientX: Number(dot.getAttribute('cx')), clientY: Number(dot.getAttribute('cy')) }] })
        await waitFor(() => expect(document.querySelectorAll('.mc-session-row')).toHaveLength(Number(group.dataset.count)))
        expect(fireEvent.touchEnd(svg)).toBe(false)
        expect(document.querySelectorAll('.mc-session-row')).toHaveLength(Number(group.dataset.count))
      }
    } finally {
      mobileMock.mockRestore()
      window.innerWidth = previousWidth
    }
  })

  it('preserves major turns in dense mixed marathon history', async () => {
    const base = makeMockData()
    const prefix = [
      [9954, 167], [8710, 385], [47815, 8803], [45727, 8957],
      [57156, 9274], [74610, 9772], [114175, 10600], [117838, 11335],
      [175660, 11502], [156363, 11647], [153715, 11799], [141345, 11935],
    ]
    const denseTail = [
      [131689, 12049], [125919, 12214], [122550, 12375], [127045, 12551],
      [176612, 12672], [190999, 12830], [186336, 12956], [157804, 13119],
      [173668, 13305], [188341, 13465], [186657, 13617], [175802, 13771],
      [140614, 13957], [158825, 14165], [135661, 14348], [146784, 14510],
      [146553, 14697], [145826, 14896], [149216, 15058], [140709, 15058],
      [155354, 15187], [140161, 15304], [143579, 15516], [152936, 15681],
      [175235, 15830], [170450, 15929], [156406, 16173], [156521, 16398],
      [204021, 16573], [203652, 16719], [199923, 16942],
    ]
    const rows = [...prefix, ...denseTail]
    const brHistory = rows.map(([brAfter, totalTournaments], i) => {
      const brPrev = i === 0 ? 10000 : rows[i - 1][0]
      return {
        brAfter,
        brPrev,
        date: `D${i + 1}`,
        timestamp: 1712300000 + i * 86400,
        sessionResult: brAfter - brPrev,
        totalTournaments,
        tournaments: i === 0 ? totalTournaments : Math.max(0, totalTournaments - rows[i - 1][1]),
        text: `Session ${i + 1}`,
      }
    })
    fetchPublicData.mockResolvedValue(makeMockData({
      meta: {
        ...base.meta,
        brHistory,
        totalTournaments: rows.at(-1)[1],
      },
    }))

    render(<App />)
    expect(await screen.findByText(new RegExp(translate('ru', 'chart_marathon').replace(/[.*+?^${}()|[\]\\]/g, '\\$&')))).toBeInTheDocument()

    // Under the 6-session cap the part fans are off (they read as blobs);
    // a dense mixed cluster is one grouped dot with a mixed-tone ring.
    const markers = [...document.querySelectorAll('.marathon-chart g[data-start][data-end]')]
    expect(document.querySelectorAll('.mc-dot-cluster-parts')).toHaveLength(0)
    // These large historical reversals must stay individual points, not averages.
    const linePoints = parseLinearSvgPath(document.querySelector('.mc-line-main').getAttribute('d'))
    for (const index of [1, 19, 24, 40]) {
      const marker = markers.find(m => Number(m.dataset.start) === index && Number(m.dataset.end) === index)
      expect(marker).toBeTruthy()
      const dot = marker.querySelector('.mc-dot')
      expect(Number(dot.getAttribute('cx'))).toBeCloseTo(linePoints[index].x, 0)
      expect(Number(dot.getAttribute('cy'))).toBeCloseTo(linePoints[index].y, 0)
    }
    markers.forEach(m => expect(Number(m.getAttribute('data-count'))).toBeLessThanOrEqual(6))
    // Even close non-adjacent turns must have distinct hit areas.
    const hits = markers.map(m => m.querySelector('circle[fill="transparent"]'))
    for (let i = 0; i < hits.length; i++) for (const other of hits.slice(i + 1)) {
      const hit = hits[i]
      const distance = Math.hypot(Number(hit.getAttribute('cx')) - Number(other.getAttribute('cx')),
        Number(hit.getAttribute('cy')) - Number(other.getAttribute('cy')))
      expect(Number(hit.getAttribute('r')) + Number(other.getAttribute('r'))).toBeLessThanOrEqual(distance + 1e-8)
    }
    const crowded = [...document.querySelectorAll('.marathon-chart .mc-dot-crowded:not(.mc-dot-hidden)')]
    for (let i = 0; i < crowded.length; i++) for (const other of crowded.slice(i + 1)) {
      const dot = crowded[i]
      const distance = Math.hypot(Number(dot.getAttribute('cx')) - Number(other.getAttribute('cx')),
        Number(dot.getAttribute('cy')) - Number(other.getAttribute('cy')))
      const outerRadius = circle => Number(circle.getAttribute('r')) + Number(circle.style.strokeWidth) / 2
      expect(distance - outerRadius(dot) - outerRadius(other)).toBeGreaterThanOrEqual(1)
    }
  })


  it('preserves protected updates near the latest marker without obscuring its live value', async () => {
    const base = makeMockData()
    const brs = [20000, 50000, 100000, 175000, 156363, 153715]
    const totals = [5000, 7000, 9000, 11000, 11740, 11799]
    const brHistory = brs.map((brAfter, i) => {
      const brPrev = i === 0 ? 10000 : brs[i - 1]
      const totalTournaments = totals[i]
      return {
        brAfter,
        brPrev,
        date: `D${i + 1}`,
        timestamp: 1712300000 + i * 86400,
        sessionResult: brAfter - brPrev,
        totalTournaments,
        tournaments: i === 0 ? totalTournaments : totalTournaments - totals[i - 1],
        text: `Session ${i + 1}`,
      }
    })
    fetchPublicData.mockResolvedValue(makeMockData({
      meta: {
        ...base.meta,
        brHistory,
        totalTournaments: 11799,
      },
    }))

    render(<App />)
    expect(await screen.findByText(new RegExp(translate('ru', 'chart_marathon').replace(/[.*+?^${}()|[\]\\]/g, '\\$&')))).toBeInTheDocument()

    const lastMarker = document.querySelector('g[data-end="5"]')
    const previousMarker = document.querySelector('g[data-end="4"]')
    const lastDot = lastMarker?.querySelector('.mc-dot')
    const previousDot = previousMarker?.querySelector('.mc-dot')
    const lastX = Number(lastDot?.getAttribute('cx'))
    const lastY = Number(lastDot?.getAttribute('cy'))
    const previousX = Number(previousDot?.getAttribute('cx'))
    const previousY = Number(previousDot?.getAttribute('cy'))
    expect(lastDot).toBeInTheDocument()
    expect(lastMarker?.dataset.count).toBe('1')
    expect(lastDot).toHaveClass('mc-dot-last')
    expect(lastDot).not.toHaveClass('mc-dot-crowded')
    expect(lastDot).not.toHaveClass('mc-dot-hidden')
    expect(previousDot).toHaveClass('mc-dot-hidden')

    const mainLinePoints = parseLinearSvgPath(document.querySelector('.mc-line-main')?.getAttribute('d'))
    for (const dot of [previousDot, lastDot]) {
      const x = Number(dot?.getAttribute('cx'))
      const y = Number(dot?.getAttribute('cy'))
      const lineY = yOnLinearPath(mainLinePoints, x)
      expect(lineY).not.toBeNull()
      expect(Math.abs(y - lineY)).toBeLessThan(0.6)
    }
  })

  it('renders post cards in feed', async () => {
    render(<App />)
    const elements = await screen.findAllByText('Romeopro')
    expect(elements.length).toBeGreaterThan(1)
  })

  it('renders topbar with tabs', async () => {
    render(<App />)
    await screen.findAllByText('Romeopro')
    expect(screen.getAllByText(translate('ru', 'tab_feed')).length).toBeGreaterThanOrEqual(1)
    expect(screen.getAllByText(translate('ru', 'tab_settings')).length).toBeGreaterThanOrEqual(1)
    expect(document.querySelector('.topbar-tabs')?.tagName).toBe('NAV')
    expect(document.querySelector('main.page')).toBeInTheDocument()
  })

  it('does not render the topics section tab', async () => {
    render(<App />)
    await screen.findAllByText('Romeopro')
    expect(document.querySelectorAll('.topbar-tab')).toHaveLength(2)
  })

  it('switches to the complete settings screen', async () => {
    render(<App />)
    await screen.findAllByText('Romeopro')
    fireEvent.click(screen.getAllByText(translate('ru', 'tab_settings'))[0])
    expect(screen.getByText(new RegExp(translate('ru', 'settings_ignored_authors')))).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: new RegExp(translate('ru', 'settings_appearance')) })).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: new RegExp(translate('ru', 'settings_feed')) })).toBeInTheDocument()
    expect(screen.getByLabelText(translate('ru', 'settings_sort'))).toHaveValue('date_desc')
    expect(document.querySelector('.hero')).not.toBeInTheDocument()
  })

  it('toggles theme', async () => {
    render(<App />)
    await screen.findAllByText('Romeopro')
    const themeBtn = screen.getByTitle(new RegExp(translate('ru', 'theme_light'), 'i'))
    fireEvent.click(themeBtn)
    expect(document.documentElement.classList.contains('light')).toBe(true)
    fireEvent.click(screen.getByTitle(new RegExp(translate('ru', 'theme_dark'), 'i')))
    expect(document.documentElement.classList.contains('light')).toBe(false)
  })

  it('renders sidebar with stats', async () => {
    render(<App />)
    expect(await screen.findByText(new RegExp(translate('ru', 'stats')))).toBeInTheDocument()
  })

  it('renders forum stats with authors and top posts section', async () => {
    render(<App />)
    expect(await screen.findByText(new RegExp(translate('ru', 'forum_stats')))).toBeInTheDocument()
    expect(screen.getByText(translate('ru', 'sr_authors'))).toBeInTheDocument()
    expect(await screen.findByText(new RegExp(translate('ru', 'top_likes_header')))).toBeInTheDocument()
  })

  it('renders footer with version and changelog', async () => {
    render(<App />)
    await screen.findAllByText('Romeopro')
    const pkgVersion = require('../package.json').version.replace(/\.0$/, '')
    const footerBrand = within(document.querySelector('footer')).getByText('RomeoPro Marathon').parentElement
    expect(within(footerBrand).getByText(`v${pkgVersion}`)).toBeInTheDocument()
    expect(screen.getByText(translate('ru', 'footer_changelog'))).toBeInTheDocument()
  })

  it('renders pagination', async () => {
    render(<App />)
    await screen.findAllByText('Romeopro')
    const pageInfos = screen.getAllByText(new RegExp(translate('ru', 'page_of')))
    expect(pageInfos.length).toBeGreaterThan(0)
  })

  it('renders filter bar with romeo filter', async () => {
    render(<App />)
    await screen.findAllByText('Romeopro')
    expect(screen.getAllByText(translate('ru', 'day_romeo')).length).toBeGreaterThan(0)
    expect(screen.getByLabelText(translate('ru', 'filter_likes_from'))).toBeInTheDocument()
    expect(screen.getByLabelText(translate('ru', 'filter_reputation_from'))).toBeInTheDocument()
  })

  it('selects numeric filters and finishes their native focus scroll', async () => {
    render(<App />)
    await screen.findAllByText('Romeopro')
    for (const id of ['filter-min-likes', 'filter-min-reputation']) {
      const input = document.getElementById(id)
      const calls = []
      const select = vi.spyOn(input, 'select').mockImplementation(() => calls.push('select'))
      const scroll = vi.spyOn(input, 'scrollIntoView').mockImplementation(opts => calls.push(opts))
      // jsdom has no layout: report the input as sticking out below the viewport, the
      // only case where the helper still has to finish the native focus scroll
      // (a fully visible input is left alone, see reviewChrome.test.jsx)
      const rect = vi.spyOn(input, 'getBoundingClientRect').mockReturnValue({ top: 700, bottom: 9000, left: 0, right: 10, width: 10, height: 8300 })
      input.focus()
      expect(select).not.toHaveBeenCalled()
      // Even deferred select() cancels WebKit's smooth native focus scroll.
      // Re-align only this input, after selection, using its CSS scroll margin.
      await waitFor(() => expect(scroll).toHaveBeenCalledOnce())
      expect(calls).toEqual(['select', { behavior: 'instant', block: 'nearest' }])
      select.mockRestore()
      scroll.mockRestore()
      rect.mockRestore()
    }
  })

  it('does not select a numeric filter after focus has moved away', async () => {
    render(<App />)
    await screen.findAllByText('Romeopro')
    const input = document.getElementById('filter-min-likes')
    const select = vi.spyOn(input, 'select')
    const scroll = vi.spyOn(input, 'scrollIntoView')
    input.focus()
    input.blur()
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))
    expect(select).not.toHaveBeenCalled()
    expect(scroll).not.toHaveBeenCalled()
    select.mockRestore()
    scroll.mockRestore()
  })

  it('shows newest posts first by default', async () => {
    render(<App />)
    await screen.findAllByText('Romeopro')

    expect(screen.getByLabelText(translate('ru', 'filter_sort_label'))).toHaveValue('date_desc')
    const visiblePostText = [...document.querySelectorAll('.post-card .pc-body')]
      .map((node) => node.textContent)
    expect(visiblePostText.slice(0, 2)).toEqual([
      'Day #5 marathon. After session: 11000',
      'Interesting post about poker and Romeo.',
    ])
  })

  it('renders progress bar', async () => {
    render(<App />)
    await screen.findAllByText('Romeopro')
    expect(document.querySelector('.marathon-progress')).toBeInTheDocument()
  })

  it('renders links section in sidebar', async () => {
    render(<App />)
    await screen.findAllByText('Romeopro')
    expect(screen.getByRole('link', { name: new RegExp(translate('ru', 'settings_forum_thread')) })).toBeInTheDocument()
    expect(screen.getByRole('link', { name: new RegExp(translate('ru', 'settings_source')) })).toBeInTheDocument()
  })

  it('renders retry state and recovers after refresh', async () => {
    fetchPublicData.mockReset()
    fetchPublicData
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValueOnce(makeMockData())

    render(<App />)

    expect(await screen.findByText(translate('ru', 'load_failed_title'))).toBeInTheDocument()
    fireEvent.click(screen.getByText(translate('ru', 'retry')))
    expect((await screen.findAllByText('Romeopro')).length).toBeGreaterThan(0)
  })

  it('switches language and persists it', async () => {
    render(<App />)
    await screen.findAllByText('Romeopro')

    fireEvent.click(screen.getAllByRole('button', { name: 'EN' })[0])

    await waitFor(() => {
      expect(screen.getAllByText(translate('en', 'tab_feed')).length).toBeGreaterThanOrEqual(1)
      expect(localStorage.getItem('rpt_lang')).toBe('en')
    })

    expect(screen.getByText(translate('en', 'hs_br'))).toBeInTheDocument()
  })

  it('applies and resets feed filters', async () => {
    render(<App />)
    expect((await screen.findAllByText('TestUser')).length).toBeGreaterThan(0)

    const minLikesInput = screen
      .getAllByTitle(translate('ru', 'filter_min_likes'))
      .find((node) => node.tagName === 'INPUT')
    fireEvent.change(minLikesInput, { target: { value: '50' } })

    await waitFor(() => {
      expect(screen.queryAllByText('TestUser')).toHaveLength(0)
    })

    fireEvent.click(screen.getByTitle(translate('ru', 'filter_reset')))

    expect((await screen.findAllByText('TestUser')).length).toBeGreaterThan(0)
  })

  it('keeps favorited authors visible regardless of active feed filters', async () => {
    render(<App />)
    await screen.findAllByText('Romeopro')

    const testUserCard = findPostCardByAuthor('TestUser')
    fireEvent.click(within(testUserCard).getByTitle(translate('ru', 'pc_fav_add')))

    fireEvent.change(
      screen
        .getAllByTitle(translate('ru', 'filter_min_likes'))
        .find((node) => node.tagName === 'INPUT'),
      { target: { value: '50' } },
    )
    fireEvent.click(screen.getByTitle(translate('ru', 'filter_search_title')))
    fireEvent.change(screen.getByPlaceholderText(translate('ru', 'filter_search_placeholder')), {
      target: { value: 'no chance to match this query' },
    })

    await waitFor(() => {
      const authors = [...document.querySelectorAll('.post-card .pc-author')].map((node) => node.textContent)
      expect(authors).toContain('TestUser')
      expect(findPostCardByAuthor('TestUser')).not.toBeNull()
    })
  })

  it('keeps romeoOnly strict even for favorited authors', async () => {
    render(<App />)
    await screen.findAllByText('Romeopro')

    const testUserCard = findPostCardByAuthor('TestUser')
    fireEvent.click(within(testUserCard).getByTitle(translate('ru', 'pc_fav_add')))
    fireEvent.click(screen.getByTitle(translate('ru', 'filter_romeo_title')))

    await waitFor(() => {
      const authors = [...document.querySelectorAll('.post-card .pc-author')].map((node) => node.textContent)
      expect(authors).not.toContain('TestUser')
      expect(authors.every((author) => author === 'Romeopro')).toBe(true)
    })
  })

  it('hides ignored authors even when they are favorited and match active filters', async () => {
    render(<App />)
    await screen.findAllByText('Romeopro')

    const findTestUserCard = () => findPostCardByAuthor('TestUser')

    fireEvent.click(within(findTestUserCard()).getByTitle(translate('ru', 'pc_fav_add')))
    fireEvent.click(screen.getByTitle(translate('ru', 'filter_search_title')))
    fireEvent.change(screen.getByPlaceholderText(translate('ru', 'filter_search_placeholder')), {
      target: { value: 'Interesting post about poker and Romeo.' },
    })

    await waitFor(() => {
      expect(findTestUserCard()).not.toBeNull()
    })

    fireEvent.click(within(findTestUserCard()).getByTitle(translate('ru', 'pc_ignore')))

    await waitFor(() => {
      const authors = [...document.querySelectorAll('.post-card .pc-author')].map((node) => node.textContent)
      expect(authors).not.toContain('TestUser')
      expect(findTestUserCard()).toBeNull()
    })
  })

  it('mounts the FirstFund banner once on desktop (no hidden duplicate)', async () => {
    fetchPublicData.mockResolvedValue(makeMockData())
    const { container } = render(<App />)
    await screen.findByTestId('pace-widget')
    // matchMedia reports not-narrow in tests, so only the sidebar banner mounts
    // (previously both the sidebar and the hidden mobile-slot copy rendered).
    expect(container.querySelectorAll('.ff-banner').length).toBe(1)
    expect(container.querySelector('.ff-banner-mobile-slot')).toBeNull()
    expect(container.querySelector('.topbar-join')).toBeNull()
    expect(screen.getByText(translate('ru', 'partner_label'))).toBeInTheDocument()
  })

  it('exposes the profile menu triggers as real keyboard-reachable buttons', async () => {
    fetchPublicData.mockResolvedValue(makeMockData())
    const { container } = render(<App />)
    await screen.findByTestId('pace-widget')

    const avatar = container.querySelector('.pc-avatar')
    const author = container.querySelector('.pc-author')
    expect(avatar?.tagName).toBe('BUTTON')
    expect(author?.tagName).toBe('BUTTON')
    expect(avatar).toHaveAttribute('aria-expanded', 'false')

    fireEvent.click(author)
    await waitFor(() => {
      expect(container.querySelector('.pc-author')).toHaveAttribute('aria-expanded', 'true')
    })
  })

  it('leaves click-away wrappers unfocusable while real controls stay reachable', async () => {
    fetchPublicData.mockResolvedValue(makeMockData())
    const { container } = render(<App />)
    await screen.findByTestId('pace-widget')

    // the card-level handler only closes an open menu; it must not advertise
    // itself as a control to keyboard or screen-reader users
    const card = container.querySelector('.post-card')
    expect(card.getAttribute('role')).toBeNull()
    expect(card.tabIndex).toBeLessThan(0)
  })

  it('opens the tooltip when hovering anywhere along the marathon line', async () => {
    const base = makeMockData()
    const brHistory = Array.from({ length:60 }, (_, i) => ({
      brAfter: 10000 + (i + 1) * 900,
      brPrev: 10000 + i * 900,
      date: `D${i + 1}`,
      timestamp: 1712300000 + i * 3600,
      sessionResult: 900,
      totalTournaments: (i + 1) * 100,
      tournaments: 100,
      text: `Session ${i + 1}`,
    }))
    fetchPublicData.mockResolvedValue(makeMockData({
      meta: { ...base.meta, brHistory, totalTournaments: 6000 },
    }))
    render(<App />)
    await screen.findByTestId('pace-widget')
    await act(async () => {}) // let the load settle: a hover right after the mount can be lost

    const overlay = document.querySelector('[data-testid="mc-hover-capture"]')
    expect(overlay).toBeTruthy()
    // jsdom rects are zero-sized, so the overlay treats clientX as SVG units;
    // aim between markers to prove gaps are hoverable too.
    const markers = [...document.querySelectorAll('g[data-start][data-end]')]
    const cx = Number(markers[2].querySelector('.mc-dot').getAttribute('cx'))
    fireEvent.mouseMove(overlay, { clientX: cx + 5 })
    expect(document.querySelector('.mc-tooltip')).toBeInTheDocument()
  })

  it('keeps the hover anchor steady near boundaries and closes on chart leave', async () => {
    const base = makeMockData()
    const brHistory = Array.from({ length:60 }, (_, i) => ({
      brAfter: 10000 + (i + 1) * 900,
      brPrev: 10000 + i * 900,
      date: `D${i + 1}`,
      timestamp: 1712300000 + i * 3600,
      sessionResult: 900,
      totalTournaments: (i + 1) * 100,
      tournaments: 100,
      text: `Session ${i + 1}`,
    }))
    fetchPublicData.mockResolvedValue(makeMockData({
      meta: { ...base.meta, brHistory, totalTournaments: 6000 },
    }))
    render(<App />)
    await screen.findByTestId('pace-widget')
    await act(async () => {}) // let the load settle: a hover right after the mount can be lost
    const overlay = document.querySelector('[data-testid="mc-hover-capture"]')
    const dots = [...document.querySelectorAll('g[data-start][data-end]')]
      .map((g) => ({ end: g.dataset.end, cx: Number(g.querySelector('.mc-dot').getAttribute('cx')) }))
      .sort((a, b) => a.cx - b.cx)
    const [A, B] = [dots[2], dots[3]]

    fireEvent.mouseMove(overlay, { clientX: A.cx })
    const hoveredEnd = () => document.querySelector('g[data-start].is-hovered')?.dataset.end
    const anchorX = () => Number(document.querySelector('.mc-hover-dot')?.getAttribute('cx'))
    expect(hoveredEnd()).toBe(A.end)
    // the filled anchor dot + halo + axis date tag mark the hovered point
    expect(anchorX()).toBeCloseTo(A.cx, 1)
    expect(document.querySelector('.mc-hover-halo')).toBeInTheDocument()
    const tag = document.querySelector('.mc-hover-tag text')
    expect(tag).toBeInTheDocument()
    expect(tag.textContent.length).toBeGreaterThan(2)

    // tiny jitter around the same spot must not move the anchor (hysteresis)
    fireEvent.mouseMove(overlay, { clientX: A.cx + 3 })
    expect(anchorX()).toBeCloseTo(A.cx, 1)
    fireEvent.mouseMove(overlay, { clientX: A.cx - 3 })
    expect(anchorX()).toBeCloseTo(A.cx, 1)

    // clearly on B (a rendered dot): anchor switches and highlights it
    fireEvent.mouseMove(overlay, { clientX: B.cx })
    expect(hoveredEnd()).toBe(B.end)

    // leaving the chart releases the tooltip (React synthesizes mouseleave
    // from mouseout with an outside relatedTarget)
    fireEvent.mouseOut(document.querySelector('.mc-svg'), { relatedTarget: document.body })
    await waitFor(() => expect(document.querySelector('.mc-tooltip')).toBeNull())
  })

  it('keeps the peak callout short and clear of milestone plates', async () => {
    const base = makeMockData()
    // dip below start (recovery), cross $200k, peak at the last point — the
    // crowded top-right shape from the live chart that used to push the peak
    // badge onto the $200k plate with a very long leader.
    const rows = []
    let br = 10000
    for (let i = 0; i < 40; i++) {
      br = i < 3 ? br - 700 : Math.min(298000, br + (i < 10 ? 4000 : 12000))
      rows.push({
        brAfter: br,
        brPrev: rows[i - 1]?.brAfter ?? 10000,
        date: `D${i + 1}`,
        timestamp: 1712300000 + i * 86400,
        sessionResult: br - (rows[i - 1]?.brAfter ?? 10000),
        totalTournaments: (i + 1) * 150,
        tournaments: 150,
        text: `Session ${i + 1}`,
      })
    }
    fetchPublicData.mockResolvedValue(makeMockData({
      meta: { ...base.meta, brHistory: rows, totalTournaments: 6000 },
    }))
    render(<App />)
    await screen.findByTestId('pace-widget')

    const line = document.querySelector('.mc-peak-callout-line')
    expect(line).toBeTruthy()
    const [x1, y1, x2, y2] = ['x1', 'y1', 'x2', 'y2'].map((a) => Number(line.getAttribute(a)))
    expect(Math.hypot(x2 - x1, y2 - y1)).toBeLessThan(150)

    const bg = document.querySelector('.mc-peak-callout-bg')
    const badge = { x:+bg.getAttribute('x'), y:+bg.getAttribute('y'), w:+bg.getAttribute('width'), h:+bg.getAttribute('height') }
    const plates = [...document.querySelectorAll('.mc-milestone-plate')].map((r) => ({
      x:+r.getAttribute('x'), y:+r.getAttribute('y'), w:+r.getAttribute('width'), h:+r.getAttribute('height'),
    }))
    expect(plates.length).toBeGreaterThan(0)
    const overlap = (a, b) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h
    expect(plates.filter((r) => overlap(badge, r))).toHaveLength(0)
    // desktop plates are compact now
    plates.forEach((r) => expect(r.h).toBeLessThanOrEqual(28))
  })

  it('renders the per-session MTT widget with bars, average and last labels', async () => {
    const base = makeMockData()
    const brHistory = Array.from({ length:12 }, (_, i) => ({
      brAfter: 10000 + (i + 1) * 900,
      brPrev: 10000 + i * 900,
      date: `D${i + 1}`,
      timestamp: 1712300000 + i * 86400,
      sessionResult: 900,
      totalTournaments: (i + 1) * 120,
      tournaments: 120,
      text: `Session ${i + 1}`,
    }))
    fetchPublicData.mockResolvedValue(makeMockData({
      meta: { ...base.meta, brHistory, totalTournaments: 1440 },
    }))
    render(<App />)
    const widget = await screen.findByTestId('session-mtt-widget')
    expect(within(widget).getByText(translate('ru', 'smtt_title'))).toBeInTheDocument()
    expect(widget.querySelectorAll('.smtt-bar')).toHaveLength(12)
    // average value sits in the axis gutter (left of the plot), full text in a header chip
    const avgTick = widget.querySelector('.smtt-avg-tick')
    expect(avgTick.textContent).toBe('120')
    expect(Number(avgTick.getAttribute('x'))).toBeLessThan(34)
    expect(widget.querySelector('.smtt-avg-chip').textContent).toContain('120')
    // the gold value is always a labelled header chip (a naked floating number
    // read as noise), and the X axis carries sparse date ticks
    expect(widget.querySelector('.smtt-last-label')).toBeNull()
    expect(widget.querySelector('.smtt-last-chip').textContent).toContain('120')
    expect(widget.querySelectorAll('.smtt-x-label').length).toBeGreaterThanOrEqual(3)
    expect(widget.querySelector('.smtt-bar.last')).toBeTruthy()
    expect(widget.querySelector('.smtt-avg-line')).toBeTruthy()
  })

  it('shows a per-day tooltip when hovering the session widget bars', async () => {
    const base = makeMockData()
    const mtts = [500, 480, 460, 440, 420, 400, 200, 180, 160, 150, 140, 130]
    let total = 0
    const brHistory = mtts.map((mtt, i) => {
      total += mtt
      return {
        brAfter: 10000 + (i + 1) * 900, brPrev: 10000 + i * 900,
        date: `D${i + 1}`, timestamp: 1712300000 + i * 86400,
        sessionResult: i % 2 === 0 ? 900 : -400, totalTournaments: total, tournaments: mtt, text: `S${i}`,
      }
    })
    fetchPublicData.mockResolvedValue(makeMockData({
      meta: { ...base.meta, brHistory, totalTournaments: total },
    }))
    render(<App />)
    const widget = await screen.findByTestId('session-mtt-widget')
    await act(async () => {}) // let the load settle: a hover right after the mount can be lost
    const capture = widget.querySelector('[data-testid="smtt-hover-capture"]')
    expect(capture).toBeTruthy()

    // jsdom rects are zero-sized -> clientX is taken as SVG units; aim at bar 3
    const bar = widget.querySelectorAll('.smtt-bar')[3]
    const cx = Number(bar.getAttribute('x')) + 1
    fireEvent.mouseMove(capture, { clientX: cx })

    const tipEl = widget.querySelector('.smtt-tooltip')
    expect(tipEl).toBeTruthy()
    expect(tipEl.querySelector('.smtt-tooltip-mtt').textContent).toContain('440')
    expect(tipEl.querySelector('.smtt-tooltip-date').textContent.length).toBeGreaterThan(2)
    expect(tipEl.querySelector('.smtt-tooltip-profit')).toBeTruthy()
    expect(widget.querySelector('.smtt-bar.hover')).toBe(bar)

    // leaving the wrap hides the tooltip and the highlight
    fireEvent.mouseLeave(widget.querySelector('.pace-chart-wrap'))
    expect(widget.querySelector('.smtt-tooltip')).toBeNull()
    expect(widget.querySelector('.smtt-bar.hover')).toBeNull()
  })

  it('hides ru-only feed controls in en and keeps search functional', async () => {
    localStorage.setItem('rpt_lang', 'en')
    fetchPublicData.mockResolvedValue(makeMockData())
    render(<App />)
    await screen.findByTestId('pace-widget')

    expect(document.documentElement.lang).toBe('en')
    // ru-only controls gone
    expect(document.querySelector('#filter-min-likes')).toBeNull()
    expect(document.querySelector('#filter-min-reputation')).toBeNull()
    expect(document.querySelector('.filter-romeo')).toBeNull()
    // ignore action hidden on cards
    expect(document.querySelector('.pc-action[aria-label]')).toBeTruthy()
    expect([...document.querySelectorAll('.pc-action')].some((b) => b.textContent.includes('🚫'))).toBe(false)
  })

  it('closes the lightbox with Escape and exposes dialog semantics', async () => {
    fetchPublicData.mockResolvedValue(makeMockData())
    render(<App />)
    await screen.findByTestId('pace-widget')

    const thumb = document.querySelector('.pc-img')
    expect(thumb).toBeTruthy()
    fireEvent.click(thumb)
    const dialog = document.querySelector('.lightbox')
    expect(dialog).toBeTruthy()
    expect(dialog).toHaveAttribute('role', 'dialog')
    expect(dialog.querySelector('.lightbox-close')).toBeTruthy()

    fireEvent.keyDown(document, { key: 'Escape' })
    await waitFor(() => {
      expect(document.querySelector('.lightbox')).toBeNull()
    })
  })

  describe('chart correctness sweep', () => {
    const now = Math.floor(Date.now() / 1000)
    // old history + a recent 30-day window with an early loss — the shape that
    // used to collide «СТАРТ …» with the next label in month view
    const mixedHistory = () => {
      const rows = []
      let br = 10000
      let total = 0
      const add = (daysAgo, delta, mtt) => {
        br += delta
        total += mtt
        rows.push({
          brAfter: br, brPrev: br - delta, date: `D${rows.length + 1}`,
          timestamp: now - daysAgo * 86400, sessionResult: delta,
          totalTournaments: total, tournaments: mtt, text: `S${rows.length + 1}`,
        })
      }
      add(60, 120000, 8000); add(50, 60000, 5000); add(40, 68200, 6000)
      add(25, -9300, 300); add(20, 4000, 250); add(15, -2000, 260)
      add(10, 6000, 240); add(5, 2000, 230); add(1, 13800, 220)
      return rows
    }

    it('month view rescales the Y axis to the visible range', async () => {
      fetchPublicData.mockResolvedValue(makeMockData({
        meta: { ...makeMockData().meta, brHistory: mixedHistory(), totalTournaments: 20500 },
      }))
      render(<App />)
      await screen.findByTestId('pace-widget')
      await act(async () => {}) // let the load settle: a hover right after the mount can be lost
      const chart = document.querySelector('.marathon-chart')
      fireEvent.click(within(chart).getByText(translate('ru', 'period_month')))
      await waitFor(() => {
        const ys = [...document.querySelectorAll('.marathon-chart g[data-start] .mc-dot')]
          .map((d) => +d.getAttribute('cy'))
        expect(ys.length).toBeGreaterThan(2)
        const span = Math.max(...ys) - Math.min(...ys)
        // plot height is ~182 units on desktop; before the fix the line used <18%
        expect(span).toBeGreaterThan(182 * 0.4)
      })
      // $10k start is far outside the zoomed domain — its line must be hidden
      expect(document.querySelector('.mc-zero')).toBeNull()
    })

    it('keeps visible month/week x-labels from overlapping', async () => {
      fetchPublicData.mockResolvedValue(makeMockData({
        meta: { ...makeMockData().meta, brHistory: mixedHistory(), totalTournaments: 20500 },
      }))
      render(<App />)
      await screen.findByTestId('pace-widget')
      await act(async () => {}) // let the load settle: a hover right after the mount can be lost
      const chart = document.querySelector('.marathon-chart')
      for (const period of ['period_month', 'period_week']) {
        fireEvent.click(within(chart).getByText(translate('ru', period)))
        await waitFor(() => {
          expect(document.querySelectorAll('.mc-x-tick').length).toBeGreaterThan(0)
        })
        const boxes = [...document.querySelectorAll('.mc-x-tick')].flatMap((g) => {
          const measure = (el, fs) => {
            if (!el) return []
            const x = +el.getAttribute('x')
            const w = (el.textContent || '').length * fs * 0.58
            const a = el.getAttribute('text-anchor') || 'middle'
            const left = a === 'start' ? x : a === 'end' ? x - w : x - w / 2
            return [{ left, right: left + w, row: fs }]
          }
          return [
            ...measure(g.querySelector('.mc-xaxis-label-main'), 10.5),
            ...measure(g.querySelector('.mc-xaxis-label-sub'), 8.3),
          ]
        })
        for (let i = 0; i < boxes.length; i++) {
          for (let j = i + 1; j < boxes.length; j++) {
            if (boxes[i].row !== boxes[j].row) continue
            const ov = Math.min(boxes[i].right, boxes[j].right) - Math.max(boxes[i].left, boxes[j].left)
            expect(ov).toBeLessThanOrEqual(2)
          }
        }
      }
    })

    it('sums pace MTT from cumulative totals even with null and zero-delta rows', async () => {
      const rows = mixedHistory()
      // Diverge the two historical code paths: a row with no cumulative (its
      // play is absorbed by the next delta) and a zero-delta row whose
      // *reported* count is phantom (cumulative unchanged) — summing reported
      // numbers now disagrees with the authoritative cumulative total.
      rows[4] = { ...rows[4], totalTournaments: null }
      rows[5] = { ...rows[5], totalTournaments: rows[3].totalTournaments + rows[4].tournaments, tournaments: 260 }
      for (let i = 6; i < rows.length; i++) {
        rows[i] = { ...rows[i], totalTournaments: rows[i].totalTournaments - 260 }
      }
      const last = rows[rows.length - 1].totalTournaments
      fetchPublicData.mockResolvedValue(makeMockData({
        meta: { ...makeMockData().meta, brHistory: rows, totalTournaments: last },
      }))
      render(<App />)
      const widget = await screen.findByTestId('pace-widget')
      await act(async () => {}) // let the load settle: a hover right after the mount can be lost
      const note = widget.querySelector('.pace-summary-note')?.textContent || ''
      // "+288.2k$ / 28 987 МТТ" — compare the MTT figure exactly
      const mtt = (note.match(/\/\s*([\d\s\u202F]+)\s*МТТ/)?.[1] || '').replace(/\D/g, '')
      expect(mtt).toBe(String(last))
      // the session widget follows the same cumulative-first rule: the
      // zero-delta report contributes no bar (reported 260 is phantom)
      const smtt = await screen.findByTestId('session-mtt-widget')
      expect(smtt.querySelectorAll('.smtt-bar').length).toBe(rows.length - 1)
    })

    it('never merges more than 6 sessions into one marker', async () => {
      const rows = []
      let br = 10000
      let total = 0
      for (let i = 0; i < 10; i++) { br += 5000; total += 2000; rows.push({ brAfter: br, brPrev: br - 5000, date: `A${i}`, timestamp: now - (90 - i) * 86400, sessionResult: 5000, totalTournaments: total, tournaments: 2000, text: `A${i}` }) }
      for (let i = 0; i < 20; i++) {
        const delta = i === 10 ? 6000 : 100 // best day lives inside the dense run
        br += delta; total += 1
        rows.push({ brAfter: br, brPrev: br - delta, date: `B${i}`, timestamp: now - (30 - i) * 86400, sessionResult: delta, totalTournaments: total, tournaments: 1, text: `B${i}` })
      }
      fetchPublicData.mockResolvedValue(makeMockData({
        meta: { ...makeMockData().meta, brHistory: rows, totalTournaments: total },
      }))
      render(<App />)
      await screen.findByTestId('mc-hover-capture')
      await act(async () => {}) // let the load settle: a hover right after the mount can be lost
      const markers = [...document.querySelectorAll('g[data-start][data-end]')]
      const biggest = markers.reduce((b, m) => +m.dataset.count > +(b?.dataset.count || 0) ? m : b, null)
      // the old 20-session blob is impossible now — 6 is the hard ceiling
      markers.forEach(m => expect(+m.dataset.count).toBeLessThanOrEqual(6))
      expect(+biggest.dataset.count).toBeGreaterThan(1)
      fireEvent.mouseEnter(biggest.querySelector('circle[fill="transparent"]'))
      const breakdownRows = document.querySelectorAll('.mc-session-row').length
      expect(breakdownRows).toBe(+biggest.dataset.count)
      expect(document.querySelector('.mc-session-more')).toBeNull()
    })
  })

  describe('review round 3', () => {
    it('revealing an ignored post inside a day popup does not crash the app', async () => {
      const base = makeMockData()
      const now = Math.floor(Date.now() / 1000)
      const dayTs = now - 3 * 86400
      const posts = [
        ...base.posts,
        { id: 'troll-1', author: 'Troll', text: 'ignored body text here', likes: 5, timestamp: dayTs,
          date: '30.08.26', avatar: null, rating: 1, msgCount: 3, regData: '2025', images: [], url: 'https://e/t' },
      ]
      localStorage.setItem('rpt_ignored', JSON.stringify(['Troll']))
      fetchPublicData.mockResolvedValue({ ...base, posts })
      render(<App />)
      await screen.findByTestId('pace-widget')
      // open the activity day that holds the ignored author's post — its bar is
      // labelled "<warsaw day key>: <count>"
      const findStub = () => [...document.querySelectorAll('.post-card')]
        .find((c) => /Troll/.test(c.textContent) && c.getAttribute('title'))
      let stub = null
      for (const bar of document.querySelectorAll('.activity-bar')) {
        fireEvent.keyDown(bar, { key: 'Enter' })
        await new Promise((r) => setTimeout(r, 0))
        stub = findStub()
        if (stub) break
      }
      expect(stub).toBeTruthy()
      // revealing used to change PostCard's hook order and crash the whole tree
      fireEvent.click(stub)
      await waitFor(() => expect(document.body.textContent).toContain('ignored body text here'))
      expect(document.querySelector('.marathon-chart')).toBeInTheDocument()
    })

    it('ships session dots visible by default (CSS guard)', () => {
      const css = require('node:fs').readFileSync(require('node:path').resolve(__dirname, 'app.css'), 'utf8')
      expect(css).toMatch(/\.mc-svg \.mc-dot\{opacity:1/)
      expect(css).not.toMatch(/\.mc-svg \.mc-dot,\.mc-svg \.mc-dot-grouped-ring\{opacity:0/)
      expect(css).toMatch(/\.mc-svg \.mc-dot-hidden\{opacity:0\}/)
    })
  })

  describe('a11y + theme sweep', () => {
    it('opens the lightbox from a post image with the keyboard', async () => {
      fetchPublicData.mockResolvedValue(makeMockData())
      render(<App />)
      await screen.findByTestId('pace-widget')
      const img = document.querySelector('.pc-img')
      expect(img).toHaveAttribute('role', 'button')
      expect(img.tabIndex).toBe(0)
      fireEvent.keyDown(img, { key: 'Enter' })
      expect(document.querySelector('.lightbox')).toBeInTheDocument()
      fireEvent.keyDown(document, { key: 'Escape' })
      await waitFor(() => expect(document.querySelector('.lightbox')).toBeNull())
    })

    it('closes the profile menu with Escape and drops fake menu semantics', async () => {
      fetchPublicData.mockResolvedValue(makeMockData())
      render(<App />)
      await screen.findByTestId('pace-widget')
      const avatar = document.querySelector('.pc-avatar')
      expect(avatar).not.toHaveAttribute('aria-haspopup')
      fireEvent.click(avatar)
      await waitFor(() => expect(avatar).toHaveAttribute('aria-expanded', 'true'))
      fireEvent.keyDown(document, { key: 'Escape' })
      await waitFor(() => expect(document.querySelector('.pc-avatar')).toHaveAttribute('aria-expanded', 'false'))
    })

    it('toggles activity-day selection from the keyboard on desktop bars', async () => {
      fetchPublicData.mockResolvedValue(makeMockData())
      // "today" next to the fixture posts (2024-04-07) so the month window holds a day with posts
      vi.useFakeTimers({ toFake: ['Date'] })
      vi.setSystemTime(1712500000 * 1000 + 3600_000)
      render(<App />)
      await screen.findByTestId('pace-widget')
      const bar = document.querySelector('.activity-bar')
      expect(bar).toBeTruthy()
      expect(bar).toHaveAttribute('role', 'button')
      fireEvent.keyDown(bar, { key: 'Enter' })
      await waitFor(() => expect(document.querySelector('.activity-bar[aria-pressed="true"], .activity-bar-rect.active')).toBeTruthy())
    })

    it('uses darker chart line colors in the light theme', async () => {
      localStorage.setItem('rpt_theme', 'light')
      fetchPublicData.mockResolvedValue(makeMockData())
      render(<App />)
      await screen.findByTestId('pace-widget')
      const stopColors = [...document.querySelectorAll('.marathon-chart defs stop, .pace-chart defs stop')]
        .map((st) => st.getAttribute('stop-color') || st.getAttribute('stopColor'))
      expect(stopColors.some((c) => c === '#2e8b3a' || c === '#c8362e')).toBe(true)
      expect(stopColors).not.toContain('#76d982')
    })
  })

  describe('activity day events and ignored authors', () => {
    const now = Math.floor(Date.now() / 1000)
    const mkPost = (id, author, over = {}) => ({
      id, author, text: `text of ${id}`, likes: 10, timestamp: now - 3600, date: 'x', avatar: null,
      rating: 1000, msgCount: 10, regData: '2021', images: [], url: `https://forum.gipsyteam.ru/${id}`, ...over,
    })
    const mount = async (posts) => {
      fetchPublicData.mockResolvedValue({ ...makeMockData(), posts })
      render(<App />)
      await screen.findByTestId('pace-widget')
      await act(async () => {}) // let the load settle: a hover right after the mount can be lost
    }
    const barFor = (ts) => [...document.querySelectorAll('[role="button"][aria-label]')]
      .find((bar) => bar.getAttribute('aria-label').startsWith(`${warsawDayKey(ts)}:`))
    const activePage = () => document.querySelector('.pagination .page-btn.active')?.textContent
    const openDay = (ts) => fireEvent.click(barFor(ts))
    const hoverDay = async (ts) => {
      fireEvent.mouseEnter(barFor(ts))
      await waitFor(() => expect(document.querySelector('.chart-tooltip')).toBeTruthy())
      return document.querySelector('.chart-tooltip')
    }
    // a Romeo report ten days back that sits on feed page 3 behind 40 newer posts
    const oldDay = now - 10 * 86400
    const fillers = Array.from({ length: 40 }, (_, i) => mkPost(`filler-${i}`, `Filler${i}`, { timestamp: now - i * 60 }))

    beforeEach(() => {
      vi.spyOn(window, 'scrollTo').mockImplementation(() => {})
    })
    afterEach(() => {
      vi.restoreAllMocks()
    })

    it('expanded day rows navigate to the post and switch the feed page like mobile does', async () => {
      await mount([...fillers, mkPost('romeo-old', 'Romeopro', { timestamp: oldDay, likes: 50, text: 'Old Romeo report' })])
      expect(activePage()).toBe('1')
      openDay(oldDay)
      const row = await waitFor(() => {
        const el = document.querySelector('.chart-wrap .day-events .day-event-clickable')
        expect(el).toBeTruthy()
        return el
      })
      fireEvent.click(row)
      await waitFor(() => expect(activePage()).toBe('3'))
      await waitFor(() => expect(document.getElementById('post-romeo-old')).toHaveClass('post-highlight'))
    })

    it('puts the target post at the top edge through scroll-margin, not a fixed 80px offset under the sticky stack', async () => {
      const scrollIntoView = vi.spyOn(Element.prototype, 'scrollIntoView').mockImplementation(() => {})
      await mount([...fillers, mkPost('romeo-old', 'Romeopro', { timestamp: oldDay, likes: 50, text: 'Old Romeo report' })])
      openDay(oldDay)
      const row = await waitFor(() => {
        const el = document.querySelector('.chart-wrap .day-events .day-event-clickable')
        expect(el).toBeTruthy()
        return el
      })
      fireEvent.click(row)
      await waitFor(() => expect(document.getElementById('post-romeo-old')).toHaveClass('post-highlight'))
      const post = document.getElementById('post-romeo-old')
      const at = scrollIntoView.mock.contexts.indexOf(post)
      expect(at, 'scrollIntoView was called on the post wrapper').toBeGreaterThanOrEqual(0)
      expect(scrollIntoView.mock.calls[at][0]).toEqual({ behavior: 'smooth', block: 'start' })
      // .jump-target is what carries scroll-margin-top: calc(var(--sticky-stack-h) + 12px) in app.css
      expect(post).toHaveClass('jump-target')
      expect(window.scrollTo).not.toHaveBeenCalled()
    })

    // WebKit drops a smooth scroll that is in flight when the page height changes
    // under it, and a jump that swaps the feed page loads lazy images while it runs
    // (Playwright WebKit: about 1 jump in 12 stopped hundreds of px short, the post
    // left above the viewport). Once the page holds still the app asks for the same
    // place again, instantly: a no-op when it landed, the missing stretch when not.
    describe('a jump the browser cut short is finished once the page holds still', () => {
      // jsdom never scrolls: scrollY is whatever the fake browser below says
      const fakeScroll = (start, onRequest) => {
        const saved = Object.getOwnPropertyDescriptor(window, 'scrollY')
        const state = { y: start }
        Object.defineProperty(window, 'scrollY', { configurable: true, get: () => state.y })
        const spy = vi.spyOn(Element.prototype, 'scrollIntoView').mockImplementation(function (opts) { onRequest(opts, state) })
        const restore = () => { if (saved) Object.defineProperty(window, 'scrollY', saved); else delete window.scrollY }
        return { state, spy, restore }
      }
      const instants = (spy) => spy.mock.calls.filter(([o]) => o?.behavior === 'instant')
      const jumpFromDayRow = async () => {
        await mount([...fillers, mkPost('romeo-old', 'Romeopro', { timestamp: oldDay, likes: 50, text: 'Old Romeo report' })])
        openDay(oldDay)
        const row = await waitFor(() => {
          const el = document.querySelector('.chart-wrap .day-events .day-event-clickable')
          expect(el).toBeTruthy()
          return el
        })
        fireEvent.click(row)
        await waitFor(() => expect(document.getElementById('post-romeo-old')).toHaveClass('post-highlight'))
      }
      const pause = (ms) => new Promise((r) => setTimeout(r, ms))

      it('re-asks instantly until the post is in place, then stops', async () => {
        const { spy, restore } = fakeScroll(5000, (opts, st) => {
          if (opts.behavior === 'smooth') st.y -= 40                    // WebKit dropped the animation 40px in
          else if (opts.behavior === 'instant') st.y = Math.min(st.y, 2000) // the place the post really is at
        })
        try {
          await jumpFromDayRow()
          // 1st snap moves 4960 -> 2000, the 2nd finds it in place and ends the loop
          await waitFor(() => expect(instants(spy)).toHaveLength(2), { timeout: 3000 })
          await pause(500)
          expect(instants(spy)).toHaveLength(2)
          const post = document.getElementById('post-romeo-old')
          expect(spy.mock.contexts.every((el) => el === post)).toBe(true)
          expect(spy.mock.calls[0][0]).toEqual({ behavior: 'smooth', block: 'start' })
          expect(instants(spy).every(([o]) => o.block === 'start')).toBe(true)
        } finally { restore() }
      })

      it('only checks once, without moving anything, when the smooth scroll landed', async () => {
        const { spy, restore } = fakeScroll(5000, (opts, st) => { if (opts.behavior === 'smooth') st.y = 2000 })
        try {
          await jumpFromDayRow()
          await waitFor(() => expect(instants(spy)).toHaveLength(1), { timeout: 3000 })
          await pause(500)
          expect(instants(spy)).toHaveLength(1)
        } finally { restore() }
      })

      it('lets go as soon as the reader scrolls', async () => {
        const { spy, restore } = fakeScroll(5000, (opts, st) => { if (opts.behavior === 'smooth') st.y -= 40 })
        try {
          await jumpFromDayRow()
          window.dispatchEvent(new Event('wheel'))
          await pause(700)
          expect(instants(spy)).toHaveLength(0)
        } finally { restore() }
      })

      it('lets go when a newer jump takes over', async () => {
        const { spy, restore } = fakeScroll(5000, (opts, st) => { if (opts.behavior === 'smooth') st.y = 2000 })
        try {
          await jumpFromDayRow()
          // the same day row again: the first settle is replaced, so one check in total
          fireEvent.click(document.querySelector('.chart-wrap .day-events .day-event-clickable'))
          await waitFor(() => expect(instants(spy)).toHaveLength(1), { timeout: 3000 })
          await pause(500)
          expect(instants(spy)).toHaveLength(1)
        } finally { restore() }
      })
    })

    it('opens the forum post when a tooltip row points at a post the feed filters hide', async () => {
      const open = vi.spyOn(window, 'open').mockImplementation(() => null)
      // 1 like < default minimum of 3, so the feed does not list it
      await mount([...fillers, mkPost('romeo-low', 'Romeopro', { timestamp: oldDay, likes: 1, text: 'Quiet Romeo note' })])
      expect(document.getElementById('post-romeo-low')).toBeNull()
      const tip = await hoverDay(oldDay)
      fireEvent.click(tip.querySelector('.day-event-clickable'))
      expect(open).toHaveBeenCalledWith('https://forum.gipsyteam.ru/romeo-low', '_blank', 'noopener,noreferrer')
      expect(activePage()).toBe('1')
    })

    it('does the same from the expanded day list', async () => {
      const open = vi.spyOn(window, 'open').mockImplementation(() => null)
      await mount([...fillers, mkPost('romeo-low', 'Romeopro', { timestamp: oldDay, likes: 1, text: 'Quiet Romeo note' })])
      openDay(oldDay)
      const row = await waitFor(() => {
        const el = document.querySelector('.chart-wrap .day-events .day-event-clickable')
        expect(el).toBeTruthy()
        return el
      })
      fireEvent.click(row)
      expect(open).toHaveBeenCalledWith('https://forum.gipsyteam.ru/romeo-low', '_blank', 'noopener,noreferrer')
    })

    describe('ignored authors', () => {
      const secret = 'SECRET-TROLL-TEXT you are all wrong'
      const dayPosts = () => [
        mkPost('d-romeo', 'Romeopro', { likes: 80, rating: 25707, text: 'Daily update' }),
        mkPost('d-troll', 'Troll', { likes: 30, rating: 30000, text: secret }),
        mkPost('d-nice', 'NiceGuy', { likes: 12, rating: 20000, text: 'nice message' }),
      ]

      it('keeps an ignored author out of the hover tooltip and the expanded day list', async () => {
        localStorage.setItem('rpt_ignored', JSON.stringify(['Troll']))
        await mount(dayPosts())
        const tip = await hoverDay(now - 3600)
        expect(tip.textContent).toContain('NiceGuy')
        expect(tip.textContent).not.toContain('Troll')
        expect(tip.textContent).not.toContain('SECRET-TROLL-TEXT')
        fireEvent.click(barFor(now - 3600))
        await waitFor(() => expect(document.querySelector('.chart-wrap .day-events')).toBeTruthy())
        expect(document.querySelector('.chart-wrap .day-events').textContent).not.toContain('SECRET-TROLL-TEXT')
        // the day's own post list keeps its stub, never the ignored body
        expect(document.body.textContent).not.toContain('SECRET-TROLL-TEXT')
      })

      it('applies the same rule on the mobile day view', async () => {
        vi.spyOn(responsive, 'useIsMobile').mockReturnValue(true)
        localStorage.setItem('rpt_ignored', JSON.stringify(['Troll']))
        await mount(dayPosts())
        fireEvent.click(barFor(now - 3600))
        await waitFor(() => expect(document.querySelector('.chart-wrap .day-events')).toBeTruthy())
        expect(document.body.textContent).not.toContain('SECRET-TROLL-TEXT')
        expect(document.querySelector('.chart-wrap .day-events').textContent).toContain('NiceGuy')
      })

      it('refreshes the tooltip as soon as an author is ignored', async () => {
        await mount(dayPosts())
        const before = await hoverDay(now - 3600)
        expect(before.textContent).toContain('NiceGuy')
        fireEvent.mouseLeave(document.querySelector('.chart-svg'))
        fireEvent.click(within(findPostCardByAuthor('NiceGuy')).getByTitle(translate('ru', 'pc_ignore')))
        await waitFor(() => expect(findPostCardByAuthor('NiceGuy')).toBeNull())
        // let the previous tooltip close, then open it again for the same day
        await waitFor(() => expect(document.querySelector('.chart-tooltip')).toBeNull(), { timeout: 2000 })
        const after = await hoverDay(now - 3600)
        expect(after.textContent).not.toContain('NiceGuy')
        expect(after.textContent).not.toContain('nice message')
      })

      it('matches a manually added name regardless of case and surrounding spaces', async () => {
        await mount(dayPosts())
        fireEvent.click(screen.getAllByText(translate('ru', 'tab_settings'))[0])
        fireEvent.change(screen.getByPlaceholderText(translate('ru', 'settings_add_author')), {
          target: { value: '  TROLL ' },
        })
        fireEvent.click(screen.getByRole('button', { name: translate('ru', 'settings_add_btn') }))
        // shown as typed (trimmed), hides nothing extra and adds no duplicate
        expect(document.querySelector('.ignore-list').textContent).toContain('TROLL')
        expect(JSON.parse(localStorage.getItem('rpt_ignored'))).toEqual(['TROLL'])
        fireEvent.click(screen.getAllByText(translate('ru', 'tab_feed'))[0])
        await screen.findAllByText('NiceGuy')
        expect(findPostCardByAuthor('Troll')).toBeNull()
        expect(document.body.textContent).not.toContain('SECRET-TROLL-TEXT')
        expect(findPostCardByAuthor('NiceGuy')).not.toBeNull()
      })

      it('honours an existing stored list whatever its casing, and restores every spelling', async () => {
        localStorage.setItem('rpt_ignored', JSON.stringify(['troll']))
        await mount(dayPosts())
        expect(findPostCardByAuthor('Troll')).toBeNull()
        expect(document.body.textContent).not.toContain('SECRET-TROLL-TEXT')
        // the stub in the day list offers "restore" with the post's own spelling
        fireEvent.click(barFor(now - 3600))
        const restore = await screen.findByRole('button', { name: translate('ru', 'pc_unignore') })
        fireEvent.click(restore)
        await waitFor(() => expect(findPostCardByAuthor('Troll')).not.toBeNull())
        expect(JSON.parse(localStorage.getItem('rpt_ignored'))).toEqual([])
      })
    })
  })
})

describe('build constants', () => {
  it('stamps a date-only build marker so the entry chunk hash stays stable', () => {
    // A full ISO timestamp here changes on every build, which re-hashes the
    // entry chunk and defeats the immutable Cache-Control on /assets/*.
    expect(__BUILD_DATE__).toMatch(/^\d{4}-\d{2}-\d{2}$/)
  })
})

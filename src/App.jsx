import { useState, useEffect, useLayoutEffect, useMemo, useRef, useCallback, useDeferredValue, memo } from 'react'
import { Analytics } from '@vercel/analytics/react'
import {
  timeAgo, fmtBR, fmtNum, fmtInt, fmtExact, fmtExactSigned, fmtDateShort, extractDay, extractBR,
  fk, fkAbs, fmtMoneyShort, fmtMoneyTick, ROMEO_RE, autoCloseQuotes, stripQuoteTags, extractQuoteBody,
  pl, plural, safeHttpUrl,
  warsawDayKey, warsawParts, fmtDateTimeLang, spansMultipleYears, isOtherYear,
} from './utils.js'
import { createTranslator, DEFAULT_LANG, FORUM_WORD, LANG_DICT, fmtDateShortLang } from './i18n.js'
import { computeFixedPopupLayout, computePointTooltipLayout, computeSvgTooltipLayout, computeTouchSheetLayout, findHoverListIndexAtPoint, getZoomedViewportMetrics, watchPopupContentLoad } from './floating.js'
import { useIsMobile } from './hooks/useIsMobile.js'
import { useFinePointer } from './hooks/useMediaQuery.js'
import { useExclusiveHoverPopup } from './hooks/useExclusiveHoverPopup.js'
import { usePersistentState } from './hooks/usePersistentState.js'
import { usePostsData } from './hooks/usePostsData.js'
import { safeEmbedUrls } from '../scripts/lib/embed-url.mjs'
import AnimatedValue, { useTweenValue } from './components/AnimatedValue.jsx'
import { buildPaceTrend, computePaceTrendStats } from './paceTrend.js'
import { placePaceLabelSpots, samplePacePath } from './paceLabels.js'
import { buildGlobalAuthorCounts, pickTopAuthors, buildActivityWindow, dayKeyTimestamp, topPostPreview } from './activityAuthors.js'
import { addIgnoredAuthor, isIgnoredAuthor, removeIgnoredAuthor } from './ignoredAuthors.js'
import { normalizeMarathonDistance } from './marathonMonths.js'
import { hasUsableBankroll, sanitizeMeta, trustedCumulativeTotals } from './historyGuards.js'
import MarathonChartControls from './components/MarathonChartControls.jsx'
import MonthlyMarathonChart from './components/MonthlyMarathonChart.jsx'

let _lang = DEFAULT_LANG
let _translate = createTranslator(DEFAULT_LANG)
const _t = (key) => _translate(key)

function plPosts(n, lang) {
  if (lang === 'ru') return pl(n, ['пост','поста','постов'])
  return `${n} post${n === 1 ? '' : 's'}`
}
// Feed counters group thousands like the rest of the page (5 159, not 5159); the
// plural form still follows the real number.
function plFeedPosts(n, lang) {
  if (lang === 'ru') return `${fmtInt(n)} ${plural(n, ['пост','поста','постов'])}`
  return `${fmtInt(n)} post${n === 1 ? '' : 's'}`
}
function plDays(n, lang) {
  if (lang === 'ru') return pl(n, ['день','дня','дней'])
  if (lang === 'es') return `${n} día${n === 1 ? '' : 's'}`
  return `${n} day${n === 1 ? '' : 's'}`
}
function plBrUpdates(n, lang) {
  if (lang === 'ru') return pl(n, ['BR-апдейт','BR-апдейта','BR-апдейтов'])
  if (lang === 'es') return `${n} ${n === 1 ? 'actualización BR' : 'actualizaciones BR'}`
  return `${n} BR update${n === 1 ? '' : 's'}`
}

// ─── HELPERS (imported from utils.js) ────────────────────────────────────────

// ─── SPARKLINE ────────────────────────────────────────────────────────────────

const MARATHON_TARGET = 10_000_000
const PACE_PERIOD_SECONDS = { week:7 * 86400, month:30 * 86400 }
const PACE_BIN_SIZE = 2000
const PACE_BIN_OPTIONS = [1000, 2000, 5000, 10000]
// One marathon session never comes near this many MTT; a larger per-report value
// (1e9, Infinity from "1e999" in the JSON) is a mis-read and counts as "no data".
const MAX_SESSION_MTT = 100_000

function parsePaceBinSize(value) {
  const parsed = Number(value)
  return PACE_BIN_OPTIONS.includes(parsed) ? parsed : PACE_BIN_SIZE
}

function formatDollarPerMTT(value, unit = 'MTT') {
  if (value == null || !Number.isFinite(value)) return '—'
  const rounded = Math.round(value * 10) / 10
  const abs = Math.abs(rounded)
  const body = Number.isInteger(abs) ? String(abs) : abs.toFixed(1)
  return `${rounded > 0 ? '+' : rounded < 0 ? '-' : ''}${body}$/${unit}`
}

function formatPaceMoney(value) {
  if (value == null || !Number.isFinite(value)) return '—'
  return fmtBR(Math.round(value))
}

function historySessionProfit(row, sorted, idx, startBR) {
  if (row?.sessionResult != null) return row.sessionResult
  const prev = idx === 0 ? startBR : sorted[idx - 1]?.brAfter
  return row?.brAfter != null && prev != null ? row.brAfter - prev : 0
}

function computePaceWindow(sorted, predicate, startBR, fallbackTotal = null) {
  const indexed = sorted
    .map((row, idx) => ({ row, idx }))
    .filter(({ row }) => predicate(row))

  if (!indexed.length) return null

  const profit = indexed.reduce((sum, { row, idx }) =>
    sum + historySessionProfit(row, sorted, idx, startBR), 0)
  let tournaments = indexed.reduce((sum, { row, idx }) => sum + historySessionTournaments(row, sorted, idx), 0)

  if (!tournaments) {
    const firstIdx = indexed[0].idx
    const lastIdx = indexed[indexed.length - 1].idx
    const totals = trustedCumulativeTotals(sorted)
    const beforeTotal = previousTrustedTotal(totals, firstIdx)
    const allowFallback = lastIdx === sorted.length - 1
    const lastTotal = totals[lastIdx] || (allowFallback ? fallbackTotal : 0) || 0
    tournaments = Math.max(0, lastTotal - beforeTotal)
  }

  return {
    profit,
    tournaments:tournaments || null,
    sessions:indexed.length,
    startTs:indexed[0].row.timestamp,
    endTs:indexed[indexed.length - 1].row.timestamp,
    rate:tournaments ? profit / tournaments : null,
  }
}

function previousTrustedTotal(totals, idx) {
  for (let i = idx - 1; i >= 0; i--) {
    if (totals[i]) return totals[i]
  }
  return 0
}

// Cumulative totals are the authoritative MTT source (same one the hero counter
// shows), so every widget sums to the same number. Per-session reported counts
// are only trusted when no cumulative context exists. A total that disagrees
// with its neighbours (decreasing, non-finite) counts as "no cumulative on this
// row", so one mis-read value cannot become the baseline of the next delta.
// A count that is not finite, below one tournament or above MAX_SESSION_MTT is
// "no data" (0): it can neither freeze the pace split nor drown the rate. Real
// counts are whole numbers from 1; a sliver such as 5e-324 is positive but would
// turn any profit into an infinite rate.
function historySessionTournaments(row, sorted, idx) {
  const count = reportedSessionTournaments(row, sorted, idx)
  return Number.isFinite(count) && count >= 1 && count <= MAX_SESSION_MTT ? count : 0
}

function reportedSessionTournaments(row, sorted, idx) {
  const totals = trustedCumulativeTotals(sorted)
  const total = totals[idx] || 0
  const prevTotal = previousTrustedTotal(totals, idx)
  if (total && prevTotal) return Math.max(0, total - prevTotal)
  if (total) return idx > 0 ? total : (row?.tournaments || total)
  // No cumulative on this row: if a later row has one, its delta will absorb
  // this session — counting the reported number here would double it.
  for (let i = idx + 1; i < sorted.length; i++) {
    if (totals[i]) return 0
  }
  return row?.tournaments || 0
}

// One definition of "MTT per session" for the sidebar, the mobile strip, the
// week/month stats and the session-MTT widget. A session counts when its
// cumulative-first tournament delta is positive; a report whose cumulative did
// not move has no known count, so it is in neither the sum nor the divisor.
export function buildSessionMttRows(sorted) {
  // A report that leaves the cumulative unchanged has no count of its own; its
  // tournaments are in the next report's delta. The bar that absorbs them also
  // shows their money (same carry-forward as buildPaceSegments), and `reports`
  // says how many reports the bar covers; the date stays the last report's.
  const rows = []
  let carried = 0
  let hasCarried = false
  let carriedReports = 0
  sorted.forEach((row, idx) => {
    const mtt = historySessionTournaments(row, sorted, idx)
    const own = row.sessionResult ?? null
    if (!mtt) {
      if (own != null) { carried += own; hasCarried = true }
      carriedReports += 1
      return
    }
    rows.push({
      timestamp:row.timestamp || 0,
      mtt,
      profit:own == null && !hasCarried ? null : (own ?? 0) + carried,
      reports:carriedReports + 1,
    })
    carried = 0
    hasCarried = false
    carriedReports = 0
  })
  return rows
}

// Week/month keep the rows inside the window, falling back to everything when
// fewer than two sessions are inside — exactly what the session chart plots.
function pickSessionMttWindow(rows, period, nowSec = Math.floor(Date.now() / 1000)) {
  if (period === 'all' || !rows.length) return rows
  const cutoff = nowSec - (period === 'week' ? 7 : 30) * 86400
  const inside = rows.filter(r => r.timestamp >= cutoff)
  return inside.length >= 2 ? inside : rows
}

function averageSessionMtt(rows) {
  return rows.length ? rows.reduce((sum, r) => sum + r.mtt, 0) / rows.length : null
}

export function buildPaceSegments(sorted, predicate, startBR, binSize = PACE_BIN_SIZE) {
  if (!(binSize >= 1) || !Number.isFinite(binSize)) binSize = PACE_BIN_SIZE
  // A session of at most MAX_SESSION_MTT crosses at most this many bin edges,
  // so the split below ends however hostile the row (and however it got here).
  const maxSplitSteps = Math.ceil(MAX_SESSION_MTT / binSize) + 2
  const segments = []
  let active = { profit:0, tournaments:0 }

  const flush = () => {
    if (!active.tournaments) return
    const startMtt = segments.reduce((sum, seg) => sum + seg.tournaments, 0)
    segments.push({
      ...active,
      startMtt,
      endMtt:startMtt + active.tournaments,
      rate:active.profit / active.tournaments,
      full:active.tournaments >= binSize - 0.01,
    })
    active = { profit:0, tournaments:0 }
  }

  sorted.forEach((row, idx) => {
    if (!predicate(row)) return
    const tournaments = historySessionTournaments(row, sorted, idx)
    const profit = historySessionProfit(row, sorted, idx, startBR)
    if (!tournaments) {
      // Zero-MTT report (cumulative unchanged): keep the money in the open bin
      // instead of dropping it from the rate.
      active.profit += profit
      return
    }

    // Reports are session-level, so split session profit proportionally when it crosses a bin.
    let left = tournaments
    for (let step = 0; left > 0 && step < maxSplitSteps; step++) {
      const room = binSize - active.tournaments
      const take = Math.min(room, left)
      active.tournaments += take
      active.profit += profit * (take / tournaments)
      left -= take
      if (active.tournaments >= binSize - 0.01) flush()
    }
  })

  flush()
  // If trailing zero-MTT report(s) landed right after a full bin flush, fold
  // their profit into the last segment instead of silently dropping it.
  if (!active.tournaments && active.profit && segments.length > 0) {
    const last = segments[segments.length - 1]
    last.profit += active.profit
    last.rate = last.profit / last.tournaments
  }
  const labelled = segments.map((seg, idx) => ({
    ...seg,
    index:idx,
    label:formatPaceSegmentLabel(seg.endMtt, binSize),
  }))
  // A partial tail that ends a few MTT past a step boundary rounds to the very
  // label of the full chunk before it ("5k" twice): add digits until it differs.
  const tail = labelled[labelled.length - 1]
  const before = labelled[labelled.length - 2]
  if (tail && before && !tail.full) {
    for (let digits = 3; tail.label === before.label && digits <= 6; digits++) {
      tail.label = formatPaceSegmentLabel(tail.endMtt, binSize, digits)
    }
  }
  return labelled
}

function formatPaceSegmentLabel(endMtt, binSize, minDigits = 0) {
  if (!minDigits && Math.abs(endMtt % binSize) < 0.01) return `${Math.round(endMtt / 1000)}k`
  const thousands = endMtt / 1000
  const digits = minDigits || (thousands < 10 ? 2 : 1)
  return `${Number(thousands.toFixed(digits))}k`
}

function clampNumber(value, min, max) {
  return Math.min(Math.max(value, min), max)
}

function interpolateLinearChartY(coords, x) {
  if (!coords?.length || !Number.isFinite(x)) return null
  if (coords.length === 1) return coords[0].y

  for (let i = 1; i < coords.length; i++) {
    const a = coords[i - 1]
    const b = coords[i]
    const minX = Math.min(a.x, b.x)
    const maxX = Math.max(a.x, b.x)
    if (x < minX || x > maxX) continue

    const span = b.x - a.x
    if (Math.abs(span) < 0.001) return b.y
    const t = (x - a.x) / span
    return a.y + (b.y - a.y) * t
  }

  const first = coords[0]
  const last = coords[coords.length - 1]
  return Math.abs(x - first.x) < Math.abs(x - last.x) ? first.y : last.y
}

function mergeMarathonMarkerCluster(cluster, yAtX = null) {
  if (!cluster.length) return null
  if (cluster.length === 1) return cluster[0]

  const first = cluster[0]
  const last = cluster[cluster.length - 1]
  const sessions = cluster.flatMap(marker => marker.sessions || [])
  const count = cluster.reduce((sum, marker) => sum + (marker.count || 1), 0)
  const profit = cluster.reduce((sum, marker) => sum + (marker.profit || 0), 0)
  const weightTotal = cluster.reduce((sum, marker) => sum + Math.max(1, marker.count || 1), 0) || 1
  const x = cluster.reduce((sum, marker) => sum + marker.x * Math.max(1, marker.count || 1), 0) / weightTotal
  const weightedY = cluster.reduce((sum, marker) => sum + marker.y * Math.max(1, marker.count || 1), 0) / weightTotal
  const projectedY = typeof yAtX === 'function' ? yAtX(x) : null
  const y = Number.isFinite(projectedY) ? projectedY : weightedY
  const hasPositive = cluster.some(marker => (marker.profit || 0) > 0 || (marker.sessions || []).some(session => session.profit > 0))
  const hasNegative = cluster.some(marker => (marker.profit || 0) < 0 || (marker.sessions || []).some(session => session.profit < 0))

  return {
    start:first.start,
    end:last.end,
    p:last.p,
    x,
    y,
    profit,
    count,
    sessions,
    parts:cluster.map(marker => ({
      start:marker.start,
      end:marker.end,
      x:marker.x,
      y:marker.y,
      profit:marker.profit,
      count:marker.count || 1,
    })),
    compacted:true,
    mixedTone:hasPositive && hasNegative,
  }
}

function compactCrowdedMarathonMarkers(markers, minGap, yAtX = null) {
  if (!markers?.length || markers.length <= 2) return markers || []

  const latest = markers[markers.length - 1]
  // The latest point keeps the original breathing room even now that the
  // general marker density is higher — it carries the live value.
  const latestGap = Math.max(minGap, 24)
  const keepLatestReadable = items => {
    const output = items.slice(0, -1)
    const previous = output[output.length - 1]
    if (previous && !previous.protected && Math.hypot(latest.x - previous.x, latest.y - previous.y) < latestGap * .82) {
      const beforePrevious = output[output.length - 2]
      const targetX = latest.x - latestGap * .95
      const leftLimit = beforePrevious ? beforePrevious.x + latestGap * .72 : previous.x - latestGap
      const nextX = clampNumber(targetX, leftLimit, previous.x)
      const projectedY = typeof yAtX === 'function' ? yAtX(nextX) : null
      output[output.length - 1] = {
        ...previous,
        x:nextX,
        y:Number.isFinite(projectedY) ? projectedY : previous.y,
      }
    }
    return [...output, latest]
  }
  // Dense periods can occur anywhere in the marathon, including historical months.
  const body = markers.slice(1, -1)
  if (body.length < 2) return keepLatestReadable(markers)
  const head = [markers[0]]
  const compacted = []
  let cluster = []

  const flushCluster = () => {
    const merged = mergeMarathonMarkerCluster(cluster, yAtX)
    if (merged) compacted.push(merged)
    cluster = []
  }

  body.forEach(marker => {
    if (!cluster.length) {
      cluster = [marker]
      return
    }

    const prev = cluster[cluster.length - 1]
    const prevGap = Math.hypot(marker.x - prev.x, marker.y - prev.y)
    const clusterSessions = cluster.reduce((sum, m) => sum + (m.count || 1), 0)
    const shouldMerge = !marker.protected && !cluster.some(m => m.protected)
      && prevGap < minGap
      && clusterSessions + (marker.count || 1) <= 6

    if (shouldMerge) {
      cluster.push(marker)
      return
    }

    flushCluster()
    cluster = [marker]
  })

  flushCluster()

  return keepLatestReadable([...head, ...compacted, latest])
}

function makeLinearChartPath(coords) {
  if (!coords?.length) return ''
  return `M ${coords.map(point => `${point.x.toFixed(1)} ${point.y.toFixed(1)}`).join(' L ')}`
}

function makeLinearChartArea(coords, baseline) {
  if (!coords?.length) return ''
  return `${makeLinearChartPath(coords)} L ${coords[coords.length - 1].x.toFixed(1)} ${baseline} L ${coords[0].x.toFixed(1)} ${baseline} Z`
}

function estimateSvgTextWidth(text, fontSize) {
  return String(text || '').length * fontSize * .58
}

function formatPaceAxisTick(value, unit) {
  if (Math.abs(value) < .05) return '0'
  return formatDollarPerMTT(value, unit).replace(`/${unit}`, '')
}

function buildSmoothSvgPath(points, tension = .64, minY = -Infinity, maxY = Infinity) {
  if (!points.length) return ''
  const p = point => `${point.x.toFixed(1)} ${point.y.toFixed(1)}`
  if (points.length === 1) return `M ${p(points[0])}`
  if (points.length === 2) return `M ${p(points[0])} L ${p(points[1])}`

  let d = `M ${p(points[0])}`
  for (let i = 0; i < points.length - 1; i += 1) {
    const p0 = points[i - 1] || points[i]
    const p1 = points[i]
    const p2 = points[i + 1]
    const p3 = points[i + 2] || p2
    const cp1x = p1.x + (p2.x - p0.x) * tension / 6
    const cp1y = clampNumber(p1.y + (p2.y - p0.y) * tension / 6, minY, maxY)
    const cp2x = p2.x - (p3.x - p1.x) * tension / 6
    const cp2y = clampNumber(p2.y - (p3.y - p1.y) * tension / 6, minY, maxY)
    d += ` C ${cp1x.toFixed(1)} ${cp1y.toFixed(1)} ${cp2x.toFixed(1)} ${cp2y.toFixed(1)} ${p(p2)}`
  }
  return d
}

function computePaceMetrics({ meta, stats, period, binSize = PACE_BIN_SIZE, target = MARATHON_TARGET, now = Date.now() / 1000 }) {
  const sorted = (meta?.brHistory || [])
    .slice()
    .sort((a, b) => (a.timestamp || 0) - (b.timestamp || 0))
  if (!sorted.length || !stats?.br) return null

  const startBR = stats.startBR || meta?.startBankroll || 10000
  const totalTournaments = stats.totalTourneys || meta?.totalTournaments || null
  const currentPredicate = period === 'all'
    ? () => true
    : (() => {
      const seconds = PACE_PERIOD_SECONDS[period]
      if (!seconds) return () => false
      const cutoff = now - seconds
      return row => (row.timestamp || 0) >= cutoff
    })()
  const current = computePaceWindow(sorted, currentPredicate, startBR, totalTournaments)

  // No report inside the week/month window: keep a stub so the widget can say so
  // instead of vanishing together with its own period switch. One report is not
  // a pace either: the marathon chart falls back to the whole archive below two
  // reports, so the pace widget and the progress-bar tempo give way too.
  if (!current) return { empty:true, current:null, period, target, remaining:Math.max(0, target - stats.br) }
  if (period !== 'all' && current.sessions < 2) {
    return { empty:true, few:true, current:null, period, target, remaining:Math.max(0, target - stats.br) }
  }
  if (!current.tournaments) return { current, period, target, remaining:Math.max(0, target - stats.br) }

  let previous = null
  if (period !== 'all' && PACE_PERIOD_SECONDS[period]) {
    const seconds = PACE_PERIOD_SECONDS[period]
    const start = now - seconds * 2
    const end = now - seconds
    previous = computePaceWindow(sorted, row => {
      const ts = row.timestamp || 0
      return ts >= start && ts < end
    }, startBR)
  }

  const remaining = Math.max(0, target - stats.br)
  const rate = current.rate
  const finishMTT = rate > 0 ? Math.ceil(remaining / rate) : null
  const bustMTT = rate < 0 ? Math.ceil(stats.br / Math.abs(rate)) : null
  const deltaRate = previous?.rate != null && rate != null ? rate - previous.rate : null
  const segments = buildPaceSegments(sorted, currentPredicate, startBR, binSize)

  return {
    period,
    target,
    current,
    previous,
    segments,
    trend:computePaceTrendStats(segments),
    binSize,
    rate,
    deltaRate,
    finishMTT,
    bustMTT,
    remaining,
  }
}

function PaceRateValue({ value, unit, className = '', animate = true }) {
  const animated = useTweenValue(value ?? 0, animate ? 620 : 0)
  const [pulse, setPulse] = useState(false)
  const prev = useRef(value)
  useEffect(() => {
    if (animate && prev.current !== value) {
      prev.current = value
      setPulse(true)
      const t = setTimeout(() => setPulse(false), 650)
      return () => clearTimeout(t)
    }
    prev.current = value
  }, [animate, value])
  if (value == null) return <span className={className}>—</span>
  const tone = value > 0 ? 'pos' : value < 0 ? 'neg' : ''
  return <span className={`pace-rate-value ${tone} ${pulse ? 'pulse' : ''} ${className}`}>{formatDollarPerMTT(animated, unit)}</span>
}

const PaceMiniChart = memo(function PaceMiniChart({ segments, binSize, unit, countUnit = unit, t, light = false }) {
  const [hovered, setHovered] = useState(null)
  const wrapRef = useRef(null)
  // Must stay above any early return so hook order never changes.
  const isMobile = useIsMobile()
  const closeTooltip = useCallback(() => setHovered(null), [])
  const { announceOpen: announceHoverPopupOpen } = useExclusiveHoverPopup(closeTooltip)

  useEffect(() => setHovered(null), [segments, isMobile])

  useEffect(() => {
    if (!hovered) return undefined
    const onDocClick = (e) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target)) closeTooltip()
    }
    const onKey = (e) => {
      if (e.key === 'Escape') closeTooltip()
    }
    document.addEventListener('click', onDocClick)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('click', onDocClick)
      document.removeEventListener('keydown', onKey)
    }
  }, [hovered, closeTooltip])

  const geom = useMemo(() => {
    if (!segments?.length) return null
    // Same reasoning as the marathon chart: a 920-wide canvas rendered into a
    // ~335px column scaled everything to 0.36, leaving the axis labels at ~3px.
    // Authoring near the real render width keeps them legible.
    const width = isMobile ? 340 : 920
    const height = isMobile ? 220 : 230
    // left must clear the right-aligned Y tick labels, which are drawn at
    // gridLeft - 13 and run ~34 units wide at the mobile font size.
    const pad = isMobile
      ? { left:54, right:14, top:26, bottom:36 }
      : { left:58, right:28, top:32, bottom:42 }
    const gridLeft = pad.left
    const gridRight = width - pad.right
    const basePlotW = gridRight - gridLeft
    const plotH = height - pad.top - pad.bottom
    const maxAbs = Math.max(5, ...segments.map(seg => Math.abs(seg.rate || 0)))
    const zeroY = pad.top + plotH / 2
    const barW = Math.max(12, Math.min(34, basePlotW / Math.max(1, segments.length) * .48))
    const pointLeft = gridLeft
    const pointRight = gridRight - barW / 2
    const pointW = pointRight - pointLeft
    const maxMtt = Math.max(1, ...segments.map(seg => seg.endMtt || 0))
    const xByMtt = value => pointLeft + clampNumber(value / maxMtt, 0, 1) * pointW
    const x = idx => xByMtt(segments[idx]?.endMtt || 0)
    const y = value => pad.top + (maxAbs - value) / (maxAbs * 2) * plotH
    const yTicks = [maxAbs, maxAbs / 2, 0, -maxAbs / 2, -maxAbs]
    const points = segments.map((seg, idx) => ({ x:x(idx), y:y(seg.rate) }))
    const originPoint = { x:pointLeft, y:zeroY }
    const hasPartialTail = !segments[segments.length - 1].full
    const fullPoints = hasPartialTail ? points.slice(0, -1) : points
    const solidPoints = [originPoint, ...fullPoints]
    const solidLinePath = buildSmoothSvgPath(solidPoints, .62, pad.top, pad.top + plotH)
    const lastSolidPoint = solidPoints[solidPoints.length - 1]
    const areaPath = solidLinePath && solidPoints.length > 1 && lastSolidPoint
      ? `${solidLinePath} L ${lastSolidPoint.x.toFixed(1)} ${zeroY.toFixed(1)} L ${solidPoints[0].x.toFixed(1)} ${zeroY.toFixed(1)} Z`
      : ''
    const partialStartPoint = fullPoints.length ? fullPoints[fullPoints.length - 1] : originPoint
    const partialTailPath = hasPartialTail
      ? `M ${partialStartPoint.x.toFixed(1)} ${partialStartPoint.y.toFixed(1)} L ${points[points.length - 1].x.toFixed(1)} ${points[points.length - 1].y.toFixed(1)}`
      : ''
    const partialTailTone = hasPartialTail && segments[segments.length - 1].rate >= 0 ? 'pos' : 'neg'
    const bestIdx = segments.reduce((best, seg, idx) => seg.rate > segments[best].rate ? idx : best, 0)
    const worstIdx = segments.reduce((worst, seg, idx) => seg.rate < segments[worst].rate ? idx : worst, 0)
    const labelIndexes = new Set([segments.length - 1, bestIdx, worstIdx])
    if (segments.length <= 3) segments.forEach((_, idx) => labelIndexes.add(idx))
    const trend = buildPaceTrend(segments, { maxMtt, maxAbs, xByMtt, y })
    const xLabelIndexes = new Set()
    segments.forEach((_, idx) => {
      if (segments.length <= 8 || idx % 2 === 0 || idx === segments.length - 1) xLabelIndexes.add(idx)
    })
    // Keep the current total visible, then space the other ticks by text width.
    const lastLabelIdx = segments.length - 1
    const lastLabelX = x(lastLabelIdx)
    const labelWidth = idx => estimateSvgTextWidth(segments[idx].label, 10)
    let previousLabelIdx = null
    for (const idx of [...xLabelIndexes]) {
      if (idx === lastLabelIdx) continue
      const finalGap = Math.max(40, (labelWidth(idx) + labelWidth(lastLabelIdx)) / 2 + 8)
      const previousGap = previousLabelIdx == null ? 0 : (labelWidth(idx) + labelWidth(previousLabelIdx)) / 2 + 8
      if (lastLabelX - x(idx) < finalGap || (previousLabelIdx != null && x(idx) - x(previousLabelIdx) < previousGap)) {
        xLabelIndexes.delete(idx)
      } else {
        previousLabelIdx = idx
      }
    }
    const xLabelY = height - 22
    const valueLabelText = seg => formatDollarPerMTT(seg.rate, unit).replace(`/${unit}`, '')
    const lastRate = segments[lastLabelIdx].rate
    const lastX = x(lastLabelIdx)
    const lastY = y(lastRate)
    // +3: mono glyphs are a hair wider than the estimate and carry a 2px halo
    const lastLabelW = estimateSvgTextWidth(valueLabelText(segments[lastLabelIdx]), 10.5) + 3
    const lastAboveX = Math.min(lastX, width - 1.5 - lastLabelW / 2)
    const lastPositions = [
      { x:lastAboveX, anchor:'middle', baseline:lastY - 15 },
      { x:lastAboveX, anchor:'middle', baseline:lastY + 24 },
      { x:lastX + 12, anchor:'start', baseline:lastY + 4 },
      { x:lastX - 12, anchor:'end', baseline:lastY + 4 },
      { x:lastX - 12, anchor:'end', baseline:lastY - 3 },
      { x:lastX + 12, anchor:'start', baseline:lastY - 3 },
      { x:lastX - 12, anchor:'end', baseline:lastY - 9 },
      { x:lastX + 12, anchor:'start', baseline:lastY - 9 },
    ]
    if (lastRate < 0) [lastPositions[0], lastPositions[1]] = [lastPositions[1], lastPositions[0]]
    const dotBox = (point, r) => ({ left:point.x - r, right:point.x + r, top:point.y - r, bottom:point.y + r })
    const lastAvoid = points.map((point, idx) => dotBox(point, idx === lastLabelIdx ? 9.8 : 5.2))
    const lastAvoidPaths = [solidLinePath, partialTailPath, trend?.path].filter(Boolean).map(d => samplePacePath(d))
    const valueLabelSpots = placePaceLabelSpots(
      [...new Set([lastLabelIdx, worstIdx, bestIdx, ...labelIndexes])]
        .filter(idx => labelIndexes.has(idx)
          && (idx === lastLabelIdx || Math.abs(segments[idx].rate) >= Math.max(1, maxAbs * .08)))
        .map(idx => {
          const rateY = y(segments[idx].rate)
          const isLast = idx === lastLabelIdx
          const widthOf = isLast ? lastLabelW : estimateSvgTextWidth(valueLabelText(segments[idx]), 10.5)
          const baselines = segments[idx].rate >= 0 ? [rateY - 11, rateY + 17] : [rateY + 17, rateY - 11]
          return {
            key: idx,
            width: widthOf,
            positions: isLast ? lastPositions : baselines.map(baseline => ({ x:x(idx), anchor:'middle', baseline })),
            avoid: isLast ? lastAvoid : undefined,
            avoidPaths: isLast ? lastAvoidPaths : undefined,
            pathPad: isLast ? 4 : undefined,
            keep: isLast,
          }
        }),
      [...xLabelIndexes].map(idx => {
        const half = labelWidth(idx) / 2
        return { left: x(idx) - half, right: x(idx) + half, top: xLabelY - 8, bottom: xLabelY + 3 }
      }),
      { minX: 1, maxX: width - 1, minY: 0, maxY: height },
    )
    // Dense steps must not put one point's hit area over another point's center.
    const hitRadii = points.map((point, idx) => Math.min(isMobile ? 16 : 12,
      ...points.flatMap((other, otherIdx) => otherIdx === idx ? [] : [Math.hypot(point.x - other.x, point.y - other.y) * .45])))
    const paceTone = ok => ok ? (light ? '#2e8b3a' : '#78d984') : (light ? '#c8362e' : '#f0756d')
    const firstTone = paceTone(segments[0]?.rate >= 0)
    const lineStops = [
      { offset:'0%', color:firstTone },
      ...segments.map(seg => ({
        offset:`${(seg.endMtt || 0) / maxMtt * 100}%`,
        color:paceTone(seg.rate >= 0),
      })),
    ]
    return {
      width, height, pad, gridLeft, gridRight, basePlotW, plotH, yTicks, x, y,
      solidPoints, solidLinePath, areaPath, partialTailPath, partialTailTone,
      bestIdx, worstIdx, trend, xLabelIndexes, xLabelY, valueLabelText,
      valueLabelSpots, hitRadii, lineStops,
    }
  }, [segments, isMobile, unit, light])

  if (!geom) return <div className="pace-chart-empty">{t('pace_chart_empty')}</div>

  const {
    width, height, pad, gridLeft, gridRight, basePlotW, plotH, yTicks, x, y,
    solidPoints, solidLinePath, areaPath, partialTailPath, partialTailTone,
    bestIdx, worstIdx, trend, xLabelIndexes, xLabelY, valueLabelText,
    valueLabelSpots, hitRadii, lineStops,
  } = geom

  const openTooltip = (seg, idx, cx, cy) => {
    setHovered((prev) => {
      if (prev?.idx === idx && prev.seg === seg) return prev
      announceHoverPopupOpen()
      return {
        seg,
        idx,
        x:cx,
        y:cy,
        align:cx > width * .72 ? 'left' : cx < width * .28 ? 'right' : 'center',
        vertical:cy < height * .38 ? 'below' : 'above',
      }
    })
  }

  return (
    <div ref={wrapRef} className="pace-chart-wrap" data-testid="pace-chart" onMouseLeave={closeTooltip}>
      <svg className="pace-chart" viewBox={`0 0 ${width} ${height}`} role="img" aria-label={t('pace_chart_label').replace('{step}', String(binSize))}>
        <defs>
          <linearGradient id="paceAreaGrad" x1="0" y1={pad.top} x2="0" y2={pad.top + plotH} gradientUnits="userSpaceOnUse">
            <stop offset="0%" stopColor="#ffffff" stopOpacity=".12"/>
            <stop offset="60%" stopColor="#ffffff" stopOpacity=".04"/>
            <stop offset="100%" stopColor="#ffffff" stopOpacity="0"/>
          </linearGradient>
          <linearGradient id="paceLineGrad" x1={gridLeft} y1="0" x2={gridRight} y2="0" gradientUnits="userSpaceOnUse">
            {lineStops.map((stop, idx) => <stop key={`${stop.offset}-${idx}`} offset={stop.offset} stopColor={stop.color}/>)}
          </linearGradient>
        </defs>
        <rect x={gridLeft} y={pad.top} width={basePlotW} height={plotH} rx="12" className="pace-plot-bg"/>
        {yTicks.map(rate => {
          const tickY = y(rate)
          const isZero = Math.abs(rate) < .05
          return (
            <g key={`yt-${rate.toFixed(3)}`} className={isZero ? 'pace-y-tick zero' : 'pace-y-tick'}>
              <line className={`pace-grid-line ${isZero ? 'pace-zero' : ''}`} x1={gridLeft} x2={gridRight} y1={tickY} y2={tickY}/>
              <text className={`pace-y-label ${isZero ? 'zero' : ''}`} x={gridLeft - 13} y={tickY + 4}>
                {formatPaceAxisTick(rate, unit)}
              </text>
            </g>
          )
        })}
        {segments.map((seg, idx) => {
          const cx = x(idx)
          return <line key={`guide-${idx}`} className="pace-chunk-guide" x1={cx} x2={cx} y1={pad.top + 6} y2={pad.top + plotH - 6}/>
        })}
        {areaPath && <path className="pace-area" d={areaPath}/>}
        {trend && (
          <g className={`pace-trend ${trend.rising ? 'rising' : 'falling'}`} aria-hidden="true">
            <path className="pace-trend-line" d={trend.path}/>
          </g>
        )}
        {solidPoints.length > 1 && <path className="pace-line-rail" d={solidLinePath}/>}
        {solidPoints.length > 1 && <path className="pace-line" d={solidLinePath}/>}
        {partialTailPath && <path className="pace-line-rail partial" d={partialTailPath}/>}
        {partialTailPath && <path className={`pace-line partial ${partialTailTone}`} d={partialTailPath}/>}
        {segments.map((seg, idx) => {
          const cx = x(idx)
          const rateY = y(seg.rate)
          const tone = seg.rate >= 0 ? 'pos' : 'neg'
          const isLatest = idx === segments.length - 1
          const isBest = idx === bestIdx
          const isWorst = idx === worstIdx
          const valueSpot = valueLabelSpots.get(idx)
          const isPartial = !seg.full
          return (
            <g key={`${idx}-${seg.endMtt}`} className={`pace-segment ${tone} ${isPartial ? 'partial' : ''} ${isLatest ? 'latest' : ''} ${isBest ? 'best' : ''} ${isWorst ? 'worst' : ''}`}
              onMouseEnter={() => openTooltip(seg, idx, cx, rateY)}
              onPointerEnter={() => openTooltip(seg, idx, cx, rateY)}
              onFocus={() => openTooltip(seg, idx, cx, rateY)}
              onBlur={closeTooltip}
              onClick={(e) => { e.stopPropagation(); openTooltip(seg, idx, cx, rateY) }}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openTooltip(seg, idx, cx, rateY) }
                else if (e.key === 'Escape') closeTooltip()
              }}
              tabIndex="0" role="button" aria-label={`${seg.label}: ${formatDollarPerMTT(seg.rate, unit)}${isPartial ? `, ${t('pace_tip_partial')}` : ''}`}>
              <circle className="pace-dot-hit" cx={cx} cy={rateY} r={hitRadii[idx]}/>
              {isPartial && <circle className="pace-dot-partial-ring" cx={cx} cy={rateY} r="8.2"/>}
              {isLatest && <circle className="pace-dot-latest-ring" cx={cx} cy={rateY} r="8.4"/>}
              <circle className="pace-dot" cx={cx} cy={rateY} r={isLatest ? 5 : 3.8}/>
              {valueSpot && (
                <text className={`pace-chart-value ${tone} ${valueSpot.anchor === 'end' ? 'edge' : valueSpot.anchor === 'start' ? 'edge-start' : ''} ${valueSpot.overLine ? 'over-line' : ''}`} x={valueSpot.x} y={valueSpot.baseline}>
                  {valueLabelText(seg)}
                </text>
              )}
              {xLabelIndexes.has(idx) && <text className="pace-x-label" x={cx} y={xLabelY}>{seg.label}</text>}
            </g>
          )
        })}
      </svg>
      {hovered && (
        <div className={`pace-point-tooltip ${hovered.align} ${hovered.vertical}`}
          style={{ left:`${hovered.x / width * 100}%`, top:`${hovered.y / height * 100}%` }}>
          <div className="pace-point-tooltip-head">
            <span>{t('pace_tip_chunk')} {hovered.seg.label}{!hovered.seg.full && <em>{t('pace_tip_partial')}</em>}</span>
            <b className={hovered.seg.rate >= 0 ? 'pos' : 'neg'}>{formatDollarPerMTT(hovered.seg.rate, unit)}</b>
          </div>
          {!hovered.seg.full && (
            <div className="pace-point-tooltip-row">
              <span>{t('pace_tip_net')}</span>
              <b className={hovered.seg.profit >= 0 ? 'pos' : 'neg'}>{formatPaceMoney(hovered.seg.profit)}</b>
            </div>
          )}
          <div className="pace-point-tooltip-row">
            <span>{t('pace_tip_tournaments')}</span>
            <b>{fmtInt(Math.round(hovered.seg.tournaments))} {countUnit}</b>
          </div>
          <div className="pace-point-tooltip-formula">
            <span className="pace-formula-label">{t('pace_tip_formula')}</span>
            <span className="pace-formula-eq"><b>{formatPaceMoney(hovered.seg.profit)}</b> / <b>{fmtInt(Math.round(hovered.seg.tournaments))}</b> = <b className={hovered.seg.rate >= 0 ? 'pos' : 'neg'}>{formatDollarPerMTT(hovered.seg.rate, unit)}</b></span>
          </div>
        </div>
      )}
    </div>
  )
})

const PaceWidget = memo(function PaceWidget({ pace, period, setPeriod, binSize, setBinSize, lang, t, light = false }) {
  if (!pace) return null

  const periodToggle = (
    <div className="pace-periods">
      {[['week', t('period_week')], ['month', t('period_month')], ['all', t('period_all')]].map(([key, label]) => (
        <button type="button" key={key} className={`mc-period ${period === key ? 'active' : ''}`}
          aria-pressed={period === key} onClick={() => setPeriod(key)}>
          {label}
        </button>
      ))}
    </div>
  )

  if (!pace.current) {
    return (
      <section className="pace-widget" data-testid="pace-widget" data-empty="true">
        <div className="pace-head">
          <div>
            <h2 className="section-title">{t('pace_title')}</h2>
          </div>
          {periodToggle}
        </div>
        <div className="pace-chart-empty" role="status">{t(pace.few ? 'pace_empty_few' : 'pace_empty_period')}</div>
      </section>
    )
  }

  const currentRate = pace.rate
  const prevRate = pace.previous?.rate
  const deltaRate = pace.deltaRate
  const isNegative = currentRate != null && currentRate < 0
  const paceRateLabel = period === 'all' ? t('pace_rate_all') : t('pace_rate_now')
  const mttUnit = t('sr_mtt_short')
  // Rates read "+10.5$/MTT" (singular); only counts take the plural label.
  const rateUnit = t('mtt_unit_singular')
  const projectionUnit = n => lang === 'ru' ? plural(n, ['турнир', 'турнира', 'турниров']) : n === 1 ? t('mtt_unit_singular') : t('pace_projection_unit')
  const finishTarget = pace.finishMTT || pace.bustMTT || null
  const showHistory = prevRate != null
  const showTrend = pace.trend?.endRate != null

  return (
    <section className={`pace-widget ${isNegative ? 'negative' : currentRate > 0 ? 'positive' : ''}`} data-testid="pace-widget">
      <div className="pace-head">
        <div>
          <h2 className="section-title">{t('pace_title')}</h2>
        </div>
        {periodToggle}
      </div>

      <div className="pace-dashboard">
        <div className={`pace-summary-panel marathon-progress-side ${showHistory ? 'has-history' : 'no-history'} ${showTrend ? 'has-trend' : 'no-trend'}`}>
          <div className="mps-item pace-rate-item">
            <span className="mps-label">{paceRateLabel}</span>
            <span className="mps-value-row">
              <PaceRateValue value={currentRate} unit={rateUnit} className="mps-value" animate={false}/>
            </span>
            <span className="pace-summary-note">{fmtBR(pace.current.profit)} / {fmtInt(pace.current.tournaments)} {mttUnit}</span>
          </div>
          <div className="mps-divider"/>
          <div className="mps-item pace-projection-item">
            <span className="mps-label">{isNegative ? t('pace_to_zero') : t('pace_finish')}</span>
            {finishTarget ? <TempoValue target={finishTarget} title={t('pace_at_current')} animate={false} suffix={n => ` ${projectionUnit(n)}`}/> : <span className="mps-value">—</span>}
          </div>
          {showTrend && <>
            <div className="mps-divider"/>
            <div className="mps-item pace-trend-item">
              <span className="mps-label">{t('pace_trend_card')}</span>
              <span className="mps-value">
                <PaceRateValue value={pace.trend.endRate} unit={rateUnit} animate={false}/>
              </span>
              <span className="pace-summary-note">{t('pace_trend_note')}</span>
            </div>
          </>}
          {showHistory && <>
            <div className="mps-divider"/>
            <div className="mps-item pace-history-item">
              <span className="mps-label">{t('pace_rate_prev')}</span>
              <span className="mps-value">
                <PaceRateValue value={prevRate} unit={rateUnit} animate={false}/>
              </span>
              <span className="pace-summary-note">{`${t('pace_delta')}: ${formatDollarPerMTT(deltaRate, rateUnit)}`}</span>
            </div>
          </>}
        </div>
        <div className="pace-chart-meta">
          <div className="pace-chart-title">
            <label className="pace-step-control" htmlFor="pace-bin-size">
              {t('pace_chart_step')}
              <select id="pace-bin-size" className="pace-step-select" value={binSize}
                aria-label={t('pace_chart_step_label')} onChange={e => setBinSize(parsePaceBinSize(e.target.value))}>
                {PACE_BIN_OPTIONS.map(size => <option key={size} value={size}>{fmtInt(size)} {mttUnit}</option>)}
              </select>
            </label>
          </div>
          {showTrend && <div className={`pace-trend-legend ${pace.trend.rising ? 'rising' : 'falling'}`}>
            <span className="pace-trend-swatch" aria-hidden="true"/>
            <span className="pace-trend-label">{t('pace_trend_label')} {formatPaceAxisTick(pace.trend.endRate, rateUnit)}</span>
          </div>}
        </div>
        <PaceMiniChart segments={pace.segments} binSize={binSize} unit={rateUnit} countUnit={mttUnit} t={t} light={light}/>
      </div>
    </section>
  )
})

// ─── MARATHON CHART (bezier functions imported from utils.js) ─────────────────

const CHART_ROOMS = [
  { key:'gg',   label:'GG',    logo:'https://t3.gstatic.com/faviconV2?client=SOCIAL&type=FAVICON&fallback_opts=TYPE,SIZE,URL&url=http://ggpoker.com&size=64' },
  { key:'ps',   label:'Stars', logo:'https://www.gipsyteam.ru/upload/Pokerroomwidgetlogo/default/1.png?1651069603' },
  { key:'king', label:'King',  logo:'https://www.gipsyteam.ru/upload/Pokerroomwidgetlogo/default/9.png?1650962615' },
  { key:'coin', label:'Coin',  logo:'https://www.gipsyteam.ru/upload/Pokerroomwidgetlogo/default/1/109.webp?1772698374' },
  { key:'lux',  label:'Lux',   logo:'https://t3.gstatic.com/faviconV2?client=SOCIAL&type=FAVICON&fallback_opts=TYPE,SIZE,URL&url=http://luxon.com&size=64' },
]

const CHART_MONTHS_BY_LANG = {
  ru:['ЯНВ','ФЕВ','МАР','АПР','МАЙ','ИЮН','ИЮЛ','АВГ','СЕН','ОКТ','НОЯ','ДЕК'],
  en:['JAN','FEB','MAR','APR','MAY','JUN','JUL','AUG','SEP','OCT','NOV','DEC'],
  es:['ENE','FEB','MAR','ABR','MAY','JUN','JUL','AGO','SEP','OCT','NOV','DIC'],
}

// Milestone plate geometry — shared with the peak-callout scorer so the peak
// leader can steer around these plates. Sizes kept compact on purpose.
const MILESTONE_PLATE_LAYOUTS = {
  recovery:{ desktop:{ width:92, height:28, dx:-14, dy:-36 }, mobile:{ width:116, height:40, dx:4, dy:-56 } },
  best:{ desktop:{ width:72, height:28, dx:-31, dy:-36 }, mobile:{ width:94, height:40, dx:-54, dy:-56 } },
  twoHundred:{ desktop:{ width:64, height:28, dx:-24, dy:-36 }, mobile:{ width:86, height:40, dx:-44, dy:-56 } },
}
// `line` is the list of the chart's points in order. A plate must not lie on the line: its home spot is above
// its point, but for a point in the top corner the plate is clamped beside the dot and used to cover the final
// climb of the line (the best-day plate after the record of 16 Nov 2026). It then slides sideways to the nearest
// spot where the line, with the room its rail takes, stays outside the plate.
// Bottom edge of what is pinned over the top of the viewport (the page header and the progress block), 0 if none.
function pinnedHeaderBottom() {
  if (typeof document === 'undefined') return 0
  return ['.topbar', '.marathon-progress'].reduce((bottom, selector) => {
    const rect = document.querySelector(selector)?.getBoundingClientRect()
    return rect && rect.height > 0 && rect.top <= 64 ? Math.max(bottom, rect.bottom) : bottom
  }, 0)
}

export function milestonePlateRect(type, point, isMobile, frame, line = null, others = []) {
  const layout = MILESTONE_PLATE_LAYOUTS[type]?.[isMobile ? 'mobile' : 'desktop']
  if (!layout || !point) return null
  const { W, pL, pR, pT, plotBottom } = frame
  const minCx = pL + layout.width / 2 + 5
  const maxCx = W - pR - layout.width / 2 - 5
  const minCy = pT + layout.height / 2 + 5
  const maxCy = plotBottom - layout.height / 2 - 5
  let cx = clampNumber(point.x + layout.dx, minCx, maxCx)
  let cy = clampNumber(point.y + layout.dy, minCy, maxCy)
  let lifted = false
  if (line && line.length > 1) {
    const margin = isMobile ? 3.6 : 3
    const onLine = (x, y) => {
      const top = y - layout.height / 2 - margin
      const bottom = y + layout.height / 2 + margin
      const left = x - layout.width / 2 - margin
      const right = x + layout.width / 2 + margin
      for (let i = 1; i < line.length; i++) {
        const a = line[i - 1]
        const b = line[i]
        if (Math.max(a.x, b.x) < left || Math.min(a.x, b.x) > right) continue
        if (Math.max(a.y, b.y) < top || Math.min(a.y, b.y) > bottom) continue
        // Liang-Barsky: does the segment a-b enter the padded plate?
        const dx = b.x - a.x
        const dy = b.y - a.y
        let enter = 0
        let leave = 1
        let outside = false
        for (const [p, q] of [[-dx, a.x - left], [dx, right - a.x], [-dy, a.y - top], [dy, bottom - a.y]]) {
          if (p === 0) { if (q < 0) { outside = true; break } continue }
          const ratio = q / p
          if (p < 0) { if (ratio > leave) { outside = true; break } if (ratio > enter) enter = ratio }
          else { if (ratio < enter) { outside = true; break } if (ratio < leave) leave = ratio }
        }
        if (!outside) return true
      }
      return false
    }
    // at another height the plate must not land on a neighbour either
    const onPlate = (x, y) => others.some(o => Math.abs(x - o.cx) < (layout.width + o.layout.width) / 2 + 2
      && Math.abs(y - o.cy) < (layout.height + o.layout.height) / 2 + 2)
    const taken = (x, y) => onLine(x, y) || (y !== cy && onPlate(x, y))
    const freeCx = y => {
      if (!taken(cx, y)) return cx
      for (let step = 4; step <= 96; step += 4) {
        if (cx - step >= minCx && !taken(cx - step, y)) return cx - step
        if (cx + step <= maxCx && !taken(cx + step, y)) return cx + step
      }
      return null
    }
    // Its own height first. When the line fills that whole band (a long history packs the points closer), the
    // nearest height with room is taken, above before below.
    let spot = null
    for (let lift = 0; lift <= 96 && !spot; lift += 4) {
      for (const y of lift ? [cy - lift, cy + lift] : [cy]) {
        if (y < minCy || y > maxCy) continue
        const x = freeCx(y)
        if (x != null) { spot = { x, y }; break }
      }
    }
    if (spot) { lifted = spot.y !== cy; cx = spot.x; cy = spot.y }
  }
  return {
    layout, cx, cy, lifted,
    left:cx - layout.width / 2, right:cx + layout.width / 2,
    top:cy - layout.height / 2, bottom:cy + layout.height / 2,
  }
}

function MarathonMilestoneCallout({ milestone, type, isMobile, W, pL, pR, pT, plotBottom }) {
  if (!milestone) return null
  const { point, p, i, primary, secondary } = milestone
  const sourceId = p?.id || `point-${i}`

  if (isMobile && type !== 'best') {
    return (
      <g className={`mc-milestone-callout ${type} compact`} data-source-id={sourceId} data-source-index={i}>
        <circle className="mc-milestone-anchor muted" cx={point.x} cy={point.y} r="4.3"/>
      </g>
    )
  }

  const plate = milestone.plate || milestonePlateRect(type, point, isMobile, { W, pL, pR, pT, plotBottom })
  if (!plate) return null
  const { layout, cx, cy, left, top } = plate
  const right = left + layout.width
  const bottom = top + layout.height
  // The leader normally drops from the plate's bottom edge to the point below it. A plate that stands BESIDE
  // its point (clamped under the top edge, or slid off the line) is joined from its nearer side edge instead.
  const beside = point.y < bottom + 2 && (point.x > right || point.x < left)
  const leaderX = beside ? (point.x > right ? right : left) : clampNumber(point.x, left + 8, right - 8)
  const leaderY = beside ? clampNumber(point.y, top + 6, bottom - 6) : bottom

  return (
    <g className={`mc-milestone-callout ${type}`} data-source-id={sourceId} data-source-index={i}>
      <line className="mc-milestone-leader" data-role="milestone-leader"
        x1={point.x} y1={point.y} x2={leaderX} y2={leaderY}/>
      <circle className="mc-milestone-anchor" cx={point.x} cy={point.y} r={isMobile ? 5.1 : 4.1}/>
      <rect className="mc-milestone-plate" x={left} y={top}
        width={layout.width} height={layout.height} rx={isMobile ? 8 : 6}/>
      <text className="mc-milestone-label" x={cx} y={cy - (isMobile ? 3 : 2)} textAnchor="middle">
        <tspan className="mc-milestone-primary" x={cx}>{primary}</tspan>
        <tspan className="mc-milestone-secondary" x={cx} dy={isMobile ? 17 : 12}>{secondary}</tspan>
      </text>
    </g>
  )
}

function buildMarathonPoints(posts, meta, startBR) {
  if (meta?.brHistory?.length) {
    return meta.brHistory
      .filter(hasUsableBankroll)
      .sort((a,b) => (a.timestamp||0)-(b.timestamp||0))
      .map((h,i,arr) => ({
        id:h.id,
        br:h.brAfter, brPrev:i===0?startBR:arr[i-1].brAfter,
        date:h.date, timestamp:h.timestamp, text:h.text||'',
        url:h.url||`https://forum.gipsyteam.ru/index.php?viewtopic=181676&view=findpost&p=${h.id}`,
        images:[], sessionResult:h.sessionResult, rooms:h.rooms||null,
        tournaments:h.tournaments ?? null, totalTournaments:h.totalTournaments ?? null,
      }))
  }
  return posts
    .filter(p => ROMEO_RE.test(p.author) && p.brAfter != null)
    .sort((a,b) => (a.timestamp||0)-(b.timestamp||0))
    .map((p,i,arr) => ({
      id:p.id,
      br:p.brAfter, brPrev:i===0?startBR:arr[i-1].brAfter,
      date:p.date, timestamp:p.timestamp, text:p.text, url:p.url,
      images:p.images||[], sessionResult:p.sessionResult,
      tournaments:p.tournaments ?? null, totalTournaments:p.totalTournaments ?? null,
    }))
}

// A refreshed meta object almost always carries the same bankroll history. Reuse the
// previous points array when every point is unchanged, so the chart geometry (label
// placement, ~150 ms at 4x CPU) is not rebuilt for an identical chart.
export function sameMarathonPoints(a, b) {
  if (a === b) return true
  if (!a || !b || a.length !== b.length) return false
  for (let i = 0; i < a.length; i++) {
    const x = a[i], y = b[i]
    const keys = Object.keys(x)
    if (keys.length !== Object.keys(y).length) return false
    for (const k of keys) {
      const u = x[k], v = y[k]
      if (u === v || (Number.isNaN(u) && Number.isNaN(v))) continue
      if (u && v && typeof u === 'object' && typeof v === 'object' && JSON.stringify(u) === JSON.stringify(v)) continue
      return false
    }
  }
  return true
}

// Test seam: how many times the session chart geometry was rebuilt. Inert in production (one increment).
export const marathonGeomBuilds = { count: 0 }

// Everything the two marathon charts draw from the clock, as one string (see MarathonChart).
function marathonClockSignature(points, nowSec) {
  const cut7 = nowSec - 7 * 86400, cut30 = nowSec - 30 * 86400
  let in7 = 0, in30 = 0
  for (const p of points) {
    const ts = p.timestamp || 0
    if (ts >= cut7) in7++
    if (ts >= cut30) in30++
  }
  const month = sec => { const w = warsawParts(sec); return w ? `${w.year}-${w.month}` : '-' }
  return `${in7}|${in30}|${month(nowSec)}|${month(cut7)}|${month(cut30)}`
}

const MarathonChart = memo(function MarathonChart(props) {
  const [grouping, persistGrouping] = usePersistentState('rpt_marathon_grouping', 'sessions', {
    serialize:String,
    deserialize:value => value === 'months' ? 'months' : 'sessions',
  })
  const restoreControlFocus = useRef(false)
  const setGrouping = useCallback(value => {
    restoreControlFocus.current = document.activeElement?.id === 'marathon-grouping'
    persistGrouping(value)
  }, [persistGrouping])
  useLayoutEffect(() => {
    if (restoreControlFocus.current) document.getElementById('marathon-grouping')?.focus()
    restoreControlFocus.current = false
  }, [grouping])
  const builtPoints = useMemo(() => normalizeMarathonDistance(buildMarathonPoints(props.posts, props.meta, props.startBR)), [props.posts, props.meta, props.startBR])
  // The child charts read the clock only when `allPoints` changes: the week/month window cut
  // (SessionMarathonChart, MonthlyMarathonChart) and the Warsaw month of now and of the two cuts
  // (the partial-month marker). An equal-content array is therefore reused only while none of
  // those can have changed, i.e. while the clock signature is the one stored with it: how many
  // points lie inside the 7-day and the 30-day window (always both, the period may be switched
  // later; for fixed content the windows are nested and only shrink, so equal counts mean equal
  // windows) and the Warsaw year-month of now, now - 7 days and now - 30 days.
  // The decision is taken once per built array (`built`), i.e. once per payload: a re-render
  // for any other reason (theme, language, resize) keeps the array it already has, as it
  // did before this reuse existed. `points` is always content-equal to `builtPoints`.
  const stablePoints = useRef(null)
  if (stablePoints.current === null || stablePoints.current.built !== builtPoints) {
    const signature = marathonClockSignature(builtPoints, Date.now() / 1000)
    const stable = stablePoints.current
    stablePoints.current = stable && stable.signature === signature && sameMarathonPoints(stable.points, builtPoints)
      ? { points: stable.points, built: builtPoints, signature }
      : { points: builtPoints, built: builtPoints, signature }
  }
  const allPoints = stablePoints.current.points
  return grouping === 'months'
    ? <MonthlyMarathonChart {...props} allPoints={allPoints} grouping={grouping} setGrouping={setGrouping}/>
    : <SessionMarathonChart {...props} allPoints={allPoints} grouping={grouping} setGrouping={setGrouping}/>
})

const LINE_STOP_COLORS = { light:{ up:'#2e8b3a', down:'#c8362e' }, dark:{ up:'#76d982', down:'#ff665d' } }
const SessionMarathonChart = memo(function SessionMarathonChart({ allPoints, startBR, setLightbox, period, setPeriod, grouping, setGrouping, lang, t, light = false }) {
  const [tip, setTip]     = useState(null)
  const [tipVisible, setTipVisible] = useState(false)
  const [pathLen, setPathLen] = useState(null)
  const setPeriodPersist = (p) => {
    setPeriod(p)
  }
  const pathRef = useRef(null)
  const chartRef = useRef(null)
  const tipCloseTimer = useRef(null)
  const tipRafRef = useRef(null)
  const longPressTimer = useRef(null)
  const longPressOpened = useRef(false)
  const isMobile = useIsMobile()
  // The width decides the chart's layout, the pointer decides how its tooltip works: long-press and a
  // sheet for touch, hover and an anchored tooltip for a mouse, also in a window as narrow as a phone.
  const finePointer = useFinePointer()
  const touchSheet = isMobile && !finePointer
  const cancelTipRaf = useCallback(() => {
    if (tipRafRef.current == null) return
    if (typeof window !== 'undefined' && window.cancelAnimationFrame) window.cancelAnimationFrame(tipRafRef.current)
    else clearTimeout(tipRafRef.current)
    tipRafRef.current = null
  }, [])
  const closeTip = useCallback(() => {
    cancelTipRaf()
    setTipVisible(false)
    clearTimeout(tipCloseTimer.current)
    tipCloseTimer.current = setTimeout(() => setTip(null), 130)
  }, [cancelTipRaf])
  const openTipState = useCallback((nextTip) => {
    clearTimeout(tipCloseTimer.current)
    cancelTipRaf()
    setTip(nextTip)
    const raf = typeof window !== 'undefined' && window.requestAnimationFrame
      ? window.requestAnimationFrame
      : (fn) => setTimeout(fn, 0)
    tipRafRef.current = raf(() => {
      tipRafRef.current = null
      setTipVisible(true)
    })
  }, [cancelTipRaf])
  const { announceOpen: announceHoverPopupOpen } = useExclusiveHoverPopup(closeTip)

  // Phone long-press tooltip: measured and placed in real pixels so it always
  // stays inside the viewport (above the finger, else below it, else on the
  // roomier side with its content scrolling inside).
  const sheetRef = useRef(null)
  const [sheetPos, setSheetPos] = useState(null)
  useLayoutEffect(() => {
    if (!touchSheet || !tip || !sheetRef.current) { setSheetPos(null); return undefined }
    const place = () => {
      const el = sheetRef.current
      if (!el) return
      // The pinned header and progress block cover the top of the screen: the sheet must open below them, or its
      // first rows (the date, the result pill, the bankroll) are hidden.
      const pinnedBottom = pinnedHeaderBottom()
      // The nearest point is picked by x, so it can be far above or below the finger: the sheet keeps clear of
      // both when it can (see computeTouchSheetLayout).
      const svg = chartRef.current?.querySelector('svg.mc-svg')
      const svgRect = svg?.getBoundingClientRect()
      const viewBoxWidth = svg?.viewBox?.baseVal?.width || 0
      const pointY = svgRect && svgRect.width > 0 && viewBoxWidth > 0 && Number.isFinite(tip.y)
        ? svgRect.top + tip.y * (svgRect.width / viewBoxWidth)
        : null
      setSheetPos(computeTouchSheetLayout({
        touchY: tip.screenY || 0,
        pointY,
        // scrollHeight is the full content height even when maxHeight caps it
        panelHeight: el.scrollHeight + (el.offsetHeight - el.clientHeight),
        viewportHeight: window.innerHeight,
        topInset: pinnedBottom > 0 ? pinnedBottom + 4 : 0,
      }))
    }
    place()
    window.addEventListener('resize', place)
    return () => window.removeEventListener('resize', place)
  }, [touchSheet, tip])

  // Desktop hover tooltip: placed in real pixels beside its point. The inline style used to mix viewBox units
  // with CSS pixels (bottom:(H - y + 24)px, measured from the card's bottom edge), so on a wide screen the
  // tooltip landed 100-180 px below the dot it explains and covered it.
  const [tipPos, setTipPos] = useState(null)
  useLayoutEffect(() => {
    if (touchSheet || !tip || !sheetRef.current || !chartRef.current) { setTipPos(null); return undefined }
    const place = () => {
      const card = chartRef.current
      const el = sheetRef.current
      const svg = card?.querySelector('svg.mc-svg')
      if (!card || !el || !svg) return
      const { zoom } = getZoomedViewportMetrics()
      setTipPos(computePointTooltipLayout({
        cardRect: card.getBoundingClientRect(),
        svgRect: svg.getBoundingClientRect(),
        // the chart's W is declared further down; the rendered svg knows its own viewBox
        viewBoxWidth: svg.viewBox?.baseVal?.width || 0,
        point: { x: tip.x, y: tip.y },
        tipWidth: el.offsetWidth,
        tipHeight: el.offsetHeight,
        border: card.clientLeft || 0,
        zoom,
        // a card scrolled partly under the pinned header (also a phone held sideways, which gets this layout)
        minViewportTop: pinnedHeaderBottom() || null,
      }))
    }
    place()
    window.addEventListener('resize', place)
    return () => window.removeEventListener('resize', place)
  }, [touchSheet, tip])

  useEffect(() => () => {
    clearTimeout(tipCloseTimer.current)
    clearTimeout(longPressTimer.current)
    cancelTipRaf()
  }, [cancelTipRaf])

  // Close tooltip on click outside chart
  useEffect(() => {
    if (!tip) return
    const handler = (e) => {
      if (chartRef.current && !chartRef.current.contains(e.target)) closeTip()
    }
    const onKey = (e) => { if (e.key === 'Escape') closeTip() }
    document.addEventListener('click', handler)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('click', handler)
      document.removeEventListener('keydown', onKey)
    }
  }, [tip, closeTip])

  // Period filter: keep points within cutoff. If result < 2 points, fall back to all.
  // Share the exact same cutoff timestamp for both the plotted window and the
  // distance summary so they can never drift out of sync mid-session.
  const { windowPoints, periodDistancePoints, usesWholeArchiveFallback } = useMemo(() => {
    if (period === 'all' || !allPoints.length) {
      return { windowPoints: allPoints, periodDistancePoints: allPoints, usesWholeArchiveFallback: false }
    }
    const now = Date.now() / 1000
    const cutoff = period === 'week' ? now - 7*86400 : period === 'month' ? now - 30*86400 : 0
    const filtered = allPoints.filter(p => (p.timestamp||0) >= cutoff)
    const fallback = filtered.length < 2 && filtered.length < allPoints.length
    return {
      windowPoints: filtered.length >= 2 ? filtered : allPoints,
      periodDistancePoints: filtered,
      usesWholeArchiveFallback: fallback,
    }
  }, [allPoints, period])
  // A week/month window plots the state BEFORE its first report as its first
  // point (the START label), so the first report keeps its own step and the
  // labels add up to the bankroll at the end. Not a report: tooltips say so.
  // A window that starts at the first report of the marathon has no earlier state.
  const rangeStartPoint = useMemo(() => {
    if (period === 'all' || !windowPoints.length || windowPoints.length >= allPoints.length) return null
    const idx = allPoints.indexOf(windowPoints[0])
    const prev = idx > 0 ? allPoints[idx - 1] : null
    if (!prev || prev.totalTournaments == null) return null
    return {
      id:`range-start-${prev.id}`, synthetic:true, br:prev.br, brPrev:prev.br,
      date:prev.date, timestamp:prev.timestamp, text:'', url:null, images:[],
      sessionResult:0, rooms:null, tournaments:null, totalTournaments:prev.totalTournaments,
      cumulativeMTT:prev.cumulativeMTT, distanceMTT:null,
    }
  }, [allPoints, windowPoints, period])
  const points = useMemo(() => rangeStartPoint ? [rangeStartPoint, ...windowPoints] : windowPoints, [rangeStartPoint, windowPoints])
  // Same rule as the monthly chart: once the shown range crosses a calendar
  // year, month names and date tags get a short "yy" so 2026 and 2027 never
  // read as the same month.
  const hasMultipleYears = useMemo(() => spansMultipleYears(points.map(p => p.timestamp)), [points])

  // Drop any open tooltip when coordinate space or underlying points change.
  useEffect(() => {
    clearTimeout(tipCloseTimer.current)
    cancelTipRaf()
    setTipVisible(false)
    setTip(null)
  }, [period, isMobile, touchSheet, points, cancelTipRaf])

  // Memoize the entire chart geometry + peak callout solver (~470 candidates) so
  // hovering across points only updates tooltip state instead of re-solving layout.
  const chartGeom = useMemo(() => {
    if (!points.length) return null
    marathonGeomBuilds.count++
  // On mobile the SVG is authored close to the width it actually renders at
  // (~340px), so one user unit ≈ one CSS px and the axis labels keep their
  // intended size. A wider canvas (the old 520) got scaled down to ~0.66,
  // shrinking every label with it. Label collision math is in the same user
  // units, so a narrower canvas simply thins the labels out on its own.
  const W = isMobile ? 360 : 700
  // Desktop: the step select moved into the title row, and the height it freed went to the plot (240 -> 262).
  const H = isMobile ? (period === 'all' ? 380 : 310) : 262
  const pR = isMobile ? 18 : 22
  const pT = isMobile ? 18 : 14
  // The all-time view has one label row under the plot (months), week and month have two (event and date), so
  // on desktop the all-time view needs less room below the plot.
  const pB = isMobile ? 58 : period === 'all' ? 38 : 44
  const plotBottom = H - pB
  // 'all' keeps the legacy absolute scale (start anchored); week/month zoom the
  // Y domain to the visible points — previously the line used 10-17% of the
  // plot height because the $10k start stayed pinned into the domain.
  const isZoomedView = period !== 'all' && windowPoints.length < allPoints.length
  const dataMin = isZoomedView
    ? Math.min(...points.map(p=>p.br))
    : Math.min(...points.map(p=>p.br), startBR)
  const dataMax = isZoomedView
    ? Math.max(...points.map(p=>p.br))
    : Math.max(...points.map(p=>p.br), startBR)
  const rangePad = Math.max((dataMax - dataMin) * 0.12, 400)
  const minV = isZoomedView
    ? Math.max(0, Math.floor((dataMin - rangePad) / 1000) * 1000)
    : Math.max(0, Math.floor(dataMin * 0.7 / 1000) * 1000)
  const maxV = isZoomedView ? dataMax + rangePad : dataMax * 1.05
  const yOf = v => pT + (1-(v-minV)/(maxV-minV)) * (plotBottom-pT)

  // Continue the 1/2/5 sequence as bankroll grows. The old $50k ceiling
  // fell back to $2k at a $400k range, drawing hundreds of overlapping labels.
  const yTicks = (() => {
    const range = maxV - minV
    const candidates = []
    for (let magnitude = 1000; magnitude <= Math.max(1000, range); magnitude *= 10) {
      candidates.push(magnitude, magnitude * 2, magnitude * 5)
    }
    const step = candidates.find(s => { const n = Math.floor(range / s); return n >= 3 && n <= 7 }) || 2000
    const ticks = []
    const first = Math.ceil(minV / step) * step
    for (let v = first; v < maxV; v += step) {
      ticks.push({ v, y: yOf(v) })
    }
    return ticks
  })()
  // Narrow zooms near a million can need labels such as $1.002M. Keep them
  // inside the SVG without rounding different tick values to the same text.
  const pL = Math.max(isMobile ? 46 : 58, ...yTicks.map(({ v }) => Math.ceil(12 + fmtMoneyTick(v).length * 6.5)))

  // Two arrays: cumMTT (absolute totals, used for display labels) and cumMTTX
  // (normalized + anti-overlap, used for X-axis positioning). Mixing them caused
  // the "last point shows 5004 instead of 5171" bug — normalization subtracted
  // the first session's own MTT count as base.
  const hasMTT = points.length > 1 && points.some(p => p.totalTournaments)
  const { cumMTT, cumMTTX } = (() => {
    const raw = points.map(p => p.totalTournaments || 0)
    // Forward-fill zeros (use previous value + session tournaments)
    for (let i = 1; i < raw.length; i++) {
      if (!raw[i] && raw[i-1]) raw[i] = raw[i-1] + (points[i].tournaments || 0)
    }
    // Positioning: normalize so filtered views start at x=0
    const base = raw[0] || 0
    const norm = raw.map(c => c - base)
    // Anti-overlap nudge: only for data anomalies (duplicate/decreasing totalTournaments).
    // Strict proportionality otherwise. ~0.8% of total range = visible gap.
    // Nudge sized below the typical real step: 0.8% of range used to exceed the
    // dense tail's session deltas, so every later point got re-nudged and the
    // "MTT-proportional" axis degenerated into uniform spacing.
    const deltas = []
    for (let i = 1; i < norm.length; i++) {
      const d = norm[i] - norm[i-1]
      if (d > 0) deltas.push(d)
    }
    const medianDelta = deltas.length
      ? deltas.slice().sort((a, b) => a - b)[Math.floor(deltas.length / 2)]
      : 0
    const maxSoFar = norm[norm.length - 1] || 1
    const nudge = Math.max(1, Math.min(maxSoFar * 0.008, medianDelta ? medianDelta * 0.5 : maxSoFar * 0.008))
    for (let i = 1; i < norm.length; i++) {
      if (norm[i] <= norm[i-1]) norm[i] = norm[i-1] + nudge
    }
    return { cumMTT: raw, cumMTTX: norm }
  })()
  const totalMTTX = cumMTTX[cumMTTX.length - 1] || 1

  const xOf = (() => {
    if (!hasMTT || totalMTTX === 0)
      return i => pL + (i / Math.max(points.length - 1, 1)) * (W - pL - pR)
    return i => pL + (cumMTTX[i] / totalMTTX) * (W - pL - pR)
  })()
  const coords = points.map((p,i) => ({ x:xOf(i), y:yOf(p.br) }))
  const allTimeMonthTicks = (() => {
    if (period !== 'all') return []
    const seen = new Set()
    const months = CHART_MONTHS_BY_LANG[lang] || CHART_MONTHS_BY_LANG.ru
    return points.flatMap((p, i) => {
      const parts = warsawParts(p.timestamp)
      if (!parts) return []
      const key = `${parts.year}-${parts.month}`
      if (seen.has(key)) return []
      seen.add(key)
      return [{
        i,
        p,
        x:coords[i]?.x,
        label:`${months[parts.month - 1]}${hasMultipleYears ? ` ${String(parts.year).slice(-2)}` : ''}`,
        year:parts.year,
      }]
    }).filter(tick => Number.isFinite(tick.x))
  })()
  const monthTicks = (() => {
    if (!allTimeMonthTicks.length) return []
    // The tick line marks the month boundary (its first session); the LABEL is
    // centred over the month's span — pinning labels to the boundary made АПР
    // vanish under a crude gap filter and left «АВГ» floating mid-July's air.
    const plotRight = W - pR
    const withSpan = allTimeMonthTicks.map((tick, k) => {
      const spanEnd = allTimeMonthTicks[k + 1]?.x ?? plotRight
      return {
        ...tick,
        spanEnd,
        labelX:clampNumber((tick.x + spanEnd) / 2, pL + 14, plotRight - 14),
      }
    })
    // Phones: the gap follows the real label widths (about 9 user units per
    // letter, "МАР 27" is wider than "МАР") instead of a fixed 58 that left
    // three unlabelled months between two labels. Desktop keeps its constants.
    const monthLabelWidth = tick => tick.label.length * 9 - (tick.label.includes(' ') ? 4 : 0)
    const minLabelGapFor = (a, b) => isMobile
      ? (monthLabelWidth(a) + monthLabelWidth(b)) / 2 + 14
      : hasMultipleYears ? 64 : 44
    const minSpan = isMobile ? 30 : 20
    const kept = []
    withSpan.forEach((tick, k) => {
      const isEdge = k === 0 || k === withSpan.length - 1
      if (!isEdge && tick.spanEnd - tick.x < minSpan) return
      const prev = kept[kept.length - 1]
      if (prev && tick.labelX - prev.labelX < minLabelGapFor(prev, tick)) {
        if (isEdge && kept.length > 1) kept.pop()
        else if (!isEdge) return
        else return
      }
      kept.push(tick)
    })
    return kept
  })()
  const yAtChartX = x => interpolateLinearChartY(coords, x)
  const linePath = makeLinearChartPath(coords)
  const areaPath = makeLinearChartArea(coords, plotBottom)
  const xAxisY = plotBottom + (isMobile ? 18 : 16)
  const xMainLabelY = xAxisY + (isMobile ? 19 : 16)
  const xSubLabelY = xMainLabelY + (isMobile ? 13 : 11)
  const xLabelEdgePad = isMobile ? 6 : 8
  const knownDistancePoints = points.map((point, idx) => ({ idx, value:point.cumulativeMTT, x:coords[idx].x }))
    .filter(point => point.value != null)
  const distanceTicks = (() => {
    if (!knownDistancePoints.length) return []
    const first = knownDistancePoints[0]
    const last = knownDistancePoints.at(-1)
    const candidates = new Map([[first.idx, first], [last.idx, last]])
    const tickCount = isMobile ? 4 : 6
    for (let i = 1; i < tickCount - 1; i++) {
      const target = first.value + (last.value - first.value) * i / (tickCount - 1)
      const closest = knownDistancePoints.reduce((best, point) => Math.abs(point.value - target) < Math.abs(best.value - target) ? point : best, first)
      candidates.set(closest.idx, closest)
    }
    const kept = []
    for (const point of [...candidates.values()].sort((a, b) => a.idx - b.idx)) {
      if (point !== last && last.x - point.x < 48) continue
      if (kept.length && point.x - kept.at(-1).x < 48) continue
      kept.push(point)
    }
    return kept
  })()
  const distanceAxisY = !isMobile && period === 'all' ? xMainLabelY + 20 : xSubLabelY + (isMobile ? 27 : 22)
  const visibleDistance = periodDistancePoints.every(point => point.distanceMTT != null) ? periodDistancePoints.reduce((sum, point) => sum + point.distanceMTT, 0) : null
  const totalDistance = points.at(-1)?.cumulativeMTT ?? null
  const compactDistance = value => value >= 1000 ? `${(value / 1000).toFixed(value % 1000 ? 1 : 0)}k` : String(value)
  const xLabelExtraBottom = 0
  const signOfProfit = v => v > 0 ? 1 : v < 0 ? -1 : 0
  const sessionProfitAt = i => {
    const p = points[i]
    if (!p) return 0
    return p.sessionResult ?? (p.br - p.brPrev)
  }
  const profitSignAt = i => signOfProfit(sessionProfitAt(i))
  const mttDeltaAt = i => {
    const p = points[i]
    if (!p) return null
    if (p.tournaments) return p.tournaments
    const prevTotal = i > 0 ? points[i - 1]?.totalTournaments : null
    if (p.totalTournaments && prevTotal) return Math.max(0, p.totalTournaments - prevTotal)
    return null
  }
  const isRangeView = period !== 'all' && windowPoints.length < allPoints.length
  const rangeBaseline = (() => {
    if (!isRangeView || !points.length) return null
    if (rangeStartPoint) {
      return { br:rangeStartPoint.br, profit:rangeStartPoint.br - startBR, tournaments:rangeStartPoint.totalTournaments }
    }
    const first = points[0]
    const allIndex = allPoints.findIndex(p => p === first)
    const prevPoint = allIndex > 0 ? allPoints[allIndex - 1] : null
    const firstSessionMTT = first.tournaments
      ?? (first.totalTournaments && prevPoint?.totalTournaments
        ? Math.max(0, first.totalTournaments - prevPoint.totalTournaments)
        : null)
    const tournaments = prevPoint?.totalTournaments
      ?? (first.totalTournaments != null && firstSessionMTT != null
        ? Math.max(0, first.totalTournaments - firstSessionMTT)
        : null)
    const br = first.brPrev ?? prevPoint?.br ?? startBR
    return {
      br,
      profit:br - startBR,
      tournaments,
    }
  })()
  const rangeStartText = (() => {
    if (lang === 'en') return 'START'
    if (lang === 'es') return 'INICIO'
    return 'СТАРТ'
  })()
  const firstSessionText = (() => {
    if (lang === 'en') return 'first session'
    if (lang === 'es') return 'primera sesión'
    return 'первая сессия'
  })()
  const recoveryText = (() => {
    if (lang === 'en') return 'turnaround'
    if (lang === 'es') return 'punto de giro'
    return 'перелом'
  })()
  const eventLabel = kind => {
    if (lang === 'en') return ({ best:'BEST', worst:'WORST', peak:'PEAK' })[kind]
    if (lang === 'es') return ({ best:'MEJOR', worst:'PEOR', peak:'PICO' })[kind]
    return ({ best:'БЕСТ', worst:'ВОРСТ', peak:'ПИК' })[kind]
  }
  const mttUnit = lang === 'ru' ? 'МТТ' : 'MTT'
  const xLabelItems = (() => {
    if (!points.length) return []

    const byIndex = new Map()
    const labelNote = item => item.note || (
      ['milestone','best','worst','range-start','recovery'].includes(item.kind) ? item.main : null
    )
    const uniq = arr => [...new Set(arr.filter(Boolean))]
    const put = (i, item) => {
      if (i < 0 || i >= points.length || !coords[i]) return
      const prev = byIndex.get(i)
      const next = { ...item, notes:uniq(item.notes || []) }
      if (!prev) {
        byIndex.set(i, { ...next, i, x:coords[i].x, y:coords[i].y, p:points[i] })
      } else {
        const primary = next.priority > prev.priority ? next : prev
        const secondary = next.priority > prev.priority ? prev : next
        byIndex.set(i, {
          ...primary,
          i,
          x:coords[i].x,
          y:coords[i].y,
          p:points[i],
          kind:uniq([primary.kind, secondary.kind]).join(' '),
          notes:uniq([...(primary.notes || []), labelNote(secondary), ...(secondary.notes || [])]),
        })
      }
    }

    if (rangeBaseline) {
      // Phones: the word on the main line, the value alone on the sub line (no
      // MTT note, no date), so the first report's own label fits beside it.
      put(0, isMobile && rangeStartPoint ? {
        kind:'range-start',
        main:rangeStartText,
        priority:134,
        notes:[fk(rangeBaseline.profit)],
        noDate:true,
      } : {
        kind:'range-start',
        main:`${rangeStartText} ${fk(rangeBaseline.profit)}`,
        priority:134,
        notes:[
          rangeBaseline.tournaments != null ? `${fmtInt(rangeBaseline.tournaments)} ${mttUnit}` : null,
        ],
      })
    } else {
      put(0, {
        kind:'start',
        main:firstSessionText,
        priority:58,
      })
    }
    if (rangeStartPoint && points.length > 1) {
      const step = sessionProfitAt(1)
      put(1, {
        kind:`range-first ${step >= 0 ? 'first-pos' : 'first-neg'}`,
        main:fk(step),
        priority:128,
      })
    }
    put(points.length - 1, {
      kind:'last',
      main:cumMTT[points.length - 1] ? fmtInt(cumMTT[points.length - 1]) : ({ ru:'сейчас', es:'ahora' }[lang] || 'now'),
      priority:122,
    })

    const milestoneStep = dataMax >= 125000 ? 50000 : 25000
    const milestoneMarks = []
    if (startBR < 25000 && dataMax >= 25000) milestoneMarks.push(25000)
    const firstMilestone = Math.ceil(Math.max(startBR + 1, milestoneStep) / milestoneStep) * milestoneStep
    for (let mark = firstMilestone; mark <= dataMax; mark += milestoneStep) milestoneMarks.push(mark)
    for (const mark of uniq(milestoneMarks).sort((a,b) => a - b)) {
      for (let i = 0; i < points.length; i++) {
        // A range view starts from the bankroll BEFORE its first report, not
        // from the marathon start: otherwise START carried a false milestone.
        const prevBR = i === 0 ? (rangeBaseline ? rangeBaseline.br : startBR) : points[i - 1].br
        if (prevBR < mark && points[i].br >= mark) {
          put(i, {
            kind:'milestone',
            main:fmtMoneyShort(mark, 0, 3),
            priority:mark >= 100000 ? 112 : 92 + mark / milestoneStep,
            note:fmtMoneyShort(mark, 0, 3),
          })
          break
        }
      }
    }

    if (!rangeBaseline && points.length > 1 && Number.isFinite(startBR)) {
      let dippedBelowStart = false
      for (let i = 0; i < points.length; i++) {
        const prevBR = i === 0 ? startBR : points[i - 1].br
        if (points[i].br < startBR) dippedBelowStart = true
        if (dippedBelowStart && prevBR < startBR && points[i].br >= startBR) {
          const stayedAboveStart = points.slice(i).every(p => p.br >= startBR)
          if (stayedAboveStart) {
            put(i, {
              kind:'recovery',
              main:fmtMoneyShort(startBR),
              priority:96,
              notes:[recoveryText],
            })
            break
          }
        }
      }
    }

    const dayStats = new Map()
    points.forEach((p, i) => {
      if (p.synthetic) return
      const key = warsawDayKey(p.timestamp) || `idx-${i}`
      const prev = dayStats.get(key) || { profit:0, firstIdx:i, lastIdx:i }
      prev.profit += sessionProfitAt(i)
      prev.lastIdx = i
      dayStats.set(key, prev)
    })
    const days = [...dayStats.values()]
    const bestDay = days.reduce((best, day) => !best || day.profit > best.profit ? day : best, null)
    const worstDay = days.reduce((worst, day) => !worst || day.profit < worst.profit ? day : worst, null)
    if (bestDay?.profit > 0) {
      put(bestDay.lastIdx, {
        kind:'best',
        main:fk(bestDay.profit),
        priority:130,
      })
    }
    if (worstDay?.profit < 0) {
      put(worstDay.lastIdx, {
        kind:'worst',
        main:fk(worstDay.profit),
        priority:126,
        note:eventLabel('worst').toLowerCase(),
      })
    }

    let selected = []
    const maxLabels = isMobile ? 7 : 9
    // The solver used to compare nominal centres while the renderer clamps
    // edge labels to the plot bounds and joins notes+date into one sub line —
    // so clamped labels could land on top of each other (month view). Model
    // the exact rendered interval instead.
    const buildSub = item => uniq(item.notes || [])
      .filter(note => note !== item.main)
      .filter(note => !(String(item.kind || '').includes('best') && String(note).trim().startsWith('$')))
      .slice(0, String(item.kind || '').includes('range-start') ? 2 : 1)
      .concat(item.noDate ? [] : [fmtDateShortLang(item.p.timestamp, lang, hasMultipleYears)])
      .join(' · ')
    const intervalFor = (item, floor = 48) => {
      const mainWidth = String(item.main || '').length * (isMobile ? 7.4 : 7.1)
      const subWidth = buildSub(item).length * (isMobile ? 5.5 : 5.3)
      const textWidth = Math.min(isMobile ? 150 : 196, Math.max(floor, mainWidth, subWidth))
      const lx = Math.min(Math.max(item.x, pL), W - pR)
      const leftBound = pL + xLabelEdgePad
      const rightBound = W - pR - xLabelEdgePad
      // alignStart: the label begins at its own tick instead of being centred on it.
      if (item.alignStart) return { left:lx - 3, right:lx - 3 + textWidth }
      const anchor = lx - textWidth / 2 < leftBound ? 'start' : lx + textWidth / 2 > rightBound ? 'end' : 'middle'
      const left = anchor === 'start' ? leftBound : anchor === 'end' ? rightBound - textWidth : lx - textWidth / 2
      return { left, right:left + textWidth }
    }
    // Legacy centre-distance test kept for the 'all' view, whose label layer is
    // display:none — there the solver only feeds marker significance, and the
    // rendered-interval test would change which markers show for no visual gain.
    const legacyWidth = item => {
      const notes = uniq(item.notes || [])
      const mainWidth = String(item.main || '').length * (isMobile ? 7.4 : 7.1)
      const noteWidth = notes.reduce((max, note) => Math.max(max, String(note || '').length * (isMobile ? 5.5 : 5.3)), 0)
      return Math.min(isMobile ? 150 : 196, Math.max(48, mainWidth, noteWidth))
    }
    const legacyGap = (a, b) => Math.max(isMobile ? 78 : 68, (legacyWidth(a) + legacyWidth(b)) / 2 + (isMobile ? 16 : 14))
    const labelsCollide = (a, b) => {
      if (period === 'all') return Math.abs(a.x - b.x) < legacyGap(a, b)
      // START and the first report sit close together by construction (one report
      // of MTT apart): they may stand a little closer than other labels.
      const kinds = String(a.kind) + '|' + String(b.kind)
      const startPair = kinds.includes('range-start') && kinds.includes('range-first')
      const floor = startPair && isMobile ? 0 : 48
      const ia = intervalFor(a, floor)
      const ib = intervalFor(b, floor)
      return Math.min(ia.right, ib.right) - Math.max(ia.left, ib.left) > -(startPair ? (isMobile ? 6 : 3) : isMobile ? 12 : 10)
    }
    const candidates = [...byIndex.values()].sort((a,b) => b.priority - a.priority)
    for (const candidate of candidates) {
      const conflicts = selected.filter(item => labelsCollide(item, candidate))
      // Phones: the first report sits right beside START, so its centred label
      // runs into the START label. Start the label at its own tick instead when
      // that clears START, every other chosen label and the plot edge.
      if (isMobile && period !== 'all' && selected.length < maxLabels
        && String(candidate.kind).includes('range-first')
        && conflicts.length === 1 && String(conflicts[0].kind).includes('range-start')) {
        const shifted = { ...candidate, alignStart:true }
        const fits = intervalFor(shifted).right <= W - pR - xLabelEdgePad
          && selected.every(item => !labelsCollide(item, shifted))
        if (fits) {
          selected.push(shifted)
          continue
        }
      }
      if (!conflicts.length && selected.length < maxLabels) {
        selected.push(candidate)
        continue
      }

      if (conflicts.length && conflicts.every(item => candidate.priority > item.priority)) {
        selected = selected.filter(item => !conflicts.includes(item))
        if (selected.length < maxLabels) selected.push(candidate)
        continue
      }

      if (!conflicts.length && selected.length >= maxLabels) {
        const weakest = selected.slice().sort((a,b) => a.priority - b.priority)[0]
        const withoutWeakest = selected.filter(item => item !== weakest)
        const stillFits = withoutWeakest.every(item => !labelsCollide(item, candidate))
        if (weakest && candidate.priority > weakest.priority && stillFits) {
          selected = [...withoutWeakest, candidate]
        }
      }
    }

    return selected
      .sort((a,b) => a.x - b.x)
      .map(item => ({
        ...item,
        sub:buildSub({
          ...item,
          notes:uniq(item.notes || []).sort((a, b) => {
            const rank = note => {
              const lower = String(note).toLowerCase()
              if (lower.includes('пик') || lower.includes('peak') || lower.includes('pico')) return 0
              if (lower.includes('мтт') || lower.includes('mtt')) return 0
              if (lower.includes('$100k')) return 1
              if (lower.startsWith('$')) return 2
              return 3
            }
            return rank(a) - rank(b)
          }),
        }),
      }))
  })()
  const allTimeMilestones = (() => {
    if (period !== 'all' || !points.length) return []

    let recoveryIndex = -1
    let dippedBelowStart = false
    for (let i = 0; i < points.length; i++) {
      const previousBR = i === 0 ? startBR : points[i - 1].br
      if (points[i].br < startBR) dippedBelowStart = true
      if (dippedBelowStart && previousBR < startBR && points[i].br >= startBR) {
        if (points.slice(i).every(point => point.br >= startBR)) {
          recoveryIndex = i
          break
        }
      }
    }

    const dayStats = new Map()
    points.forEach((p, i) => {
      const key = warsawDayKey(p.timestamp) || `idx-${i}`
      const current = dayStats.get(key) || { profit:0, lastIndex:i }
      current.profit += sessionProfitAt(i)
      current.lastIndex = i
      dayStats.set(key, current)
    })
    const bestDay = [...dayStats.values()].reduce(
      (best, current) => !best || current.profit > best.profit ? current : best,
      null,
    )
    const twoHundredIndex = points.findIndex((p, i) => {
      const previousBR = i === 0 ? startBR : points[i - 1].br
      return previousBR < 200000 && p.br >= 200000
    })

    const formatBestDay = value => {
      const absolute = Math.abs(value)
      // toFixed(0) below would print "$1000k" from 999 500 up.
      if (absolute >= 999_500) return `${value >= 0 ? '+' : '−'}${fmtMoneyShort(absolute)}`
      const precision = absolute < 100000 && absolute % 1000 !== 0 ? 1 : 0
      const amount = absolute >= 1000
        ? `${(absolute / 1000).toFixed(precision)}k`
        : `${Math.round(absolute)}`
      return `${value >= 0 ? '+' : '−'}$${amount}`
    }
    const startLabel = fmtMoneyShort(startBR, 1)
    const recoveryLabel = lang === 'en'
      ? `TURNAROUND ${startLabel}`
      : lang === 'es'
        ? `GIRO ${startLabel}`
        : `ПЕРЕЛОМ ${startLabel}`
    const create = (type, i, primary) => {
      if (i < 0 || !points[i] || !coords[i]) return null
      return {
        type,
        i,
        p:points[i],
        point:coords[i],
        // one rect for the painter and for the peak-plate scorer
        plate:milestonePlateRect(type, coords[i], isMobile, { W, pL, pR, pT, plotBottom }, coords),
        primary,
        secondary:fmtDateShortLang(points[i].timestamp, lang, hasMultipleYears),
      }
    }

    const milestones = [
      create('recovery', recoveryIndex, recoveryLabel),
      create('best', bestDay?.profit > 0 ? bestDay.lastIndex : -1, formatBestDay(bestDay?.profit || 0)),
      create('twoHundred', twoHundredIndex, '$200k'),
    ].filter(Boolean)
    for (const m of milestones) {
      if (!m.plate?.lifted) continue
      const others = milestones.filter(o => o !== m && o.plate).map(o => o.plate)
      m.plate = milestonePlateRect(m.type, m.point, isMobile, { W, pL, pR, pT, plotBottom }, coords, others)
    }
    return milestones
  })()
  const peakCallout = (() => {
    if (!points.length) return null
    let peakIdx = 0
    points.forEach((p, i) => { if (p.br > points[peakIdx].br) peakIdx = i })
    const point = coords[peakIdx]
    if (!point) return null
    // In a week/month view the highest point of the WINDOW is not the marathon
    // record unless it equals it: say "HIGH", not "PEAK".
    const peakLabel = isRangeView && points[peakIdx].br < Math.max(...allPoints.map(p => p.br))
      ? t('chart_peak_period') : eventLabel('peak')
    const badgeW = isMobile ? 76 : 72
    const badgeH = isMobile ? 25 : 23
    const clamp = (v, min, max) => Math.min(Math.max(v, min), max)
    const clampCx = x => clamp(x, pL + badgeW / 2 + 8, W - pR - badgeW / 2 - 8)
    const clampCy = y => clamp(y, pT + badgeH / 2 + 8, plotBottom - badgeH / 2 - 8)
    const lineSegments = coords.slice(1).map((coord, i) => ({ a:coords[i], b:coord }))
    const dangerPoints = coords.flatMap((coord, i) => {
      const prev = coords[i - 1]
      return prev ? [
        coord,
        { x:(prev.x * 2 + coord.x) / 3, y:(prev.y * 2 + coord.y) / 3 },
        { x:(prev.x + coord.x) / 2, y:(prev.y + coord.y) / 2 },
        { x:(prev.x + coord.x * 2) / 3, y:(prev.y + coord.y * 2) / 3 },
      ] : [coord]
    })
    const leaderDangerPoints = coords.filter((_, i) => Math.abs(i - peakIdx) > 1)
    const milestonePlates = allTimeMilestones
      .map(m => m.plate)
      .filter(Boolean)
    // Plates actually painted: phones draw only the best-day plate, the other
    // milestones are bare markers there.
    const drawnPlates = allTimeMilestones
      .filter(m => !isMobile || m.type === 'best')
      .map(m => m.plate)
      .filter(Boolean)
    // Plates painted for the record report itself: it can also be the best day, the $200k crossing
    // or the turnaround. Such a plate sits right beside the dot, so a straight leader from the badge
    // to the dot would run through its text. The badge then docks to that plate instead (a short
    // connector to the plate, which is already tied to the dot); a leader that still has to pass an
    // own plate stops at its edge.
    // A plate of a report whose dot is practically on the record dot (within 12 units: the report or two before a
    // new record, for example the best day followed by a small win) counts as the record's own: the corner is
    // one spot for the eye, and the plate fills the only room beside the record dot.
    const atRecord = m => m.i === peakIdx || Math.hypot(m.point.x - point.x, m.point.y - point.y) <= 12
    const isOwnPlate = m => atRecord(m) && (!isMobile || m.type === 'best')
    const ownPlates = allTimeMilestones.filter(isOwnPlate)
      .map(m => m.plate)
      .filter(Boolean)
    const foreignPlates = allTimeMilestones.filter(m => !isOwnPlate(m))
      .map(m => m.plate)
      .filter(Boolean)
    // Painted plates of OTHER reports. When no spot keeps the leader off them (a best-day plate
    // right beside a newer record), the leader is hidden where it passes one: it reads as running
    // behind the plate instead of striking through its text.
    const leaderMaskRects = allTimeMilestones.filter(m => !isOwnPlate(m) && (!isMobile || m.type === 'best'))
      .map(m => m.plate)
      .filter(Boolean)
    const rectsOverlap = (a, b) =>
      a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom
    const nearX = badgeW / 2 + (isMobile ? 12 : 14)
    const farX = badgeW + (isMobile ? 20 : 22)
    const nearY = badgeH / 2 + (isMobile ? 13 : 12)
    const farY = badgeH + (isMobile ? 20 : 16)
    const candidateOffsets = [
      { cx:point.x - badgeW * 2.1, cy:pT + badgeH / 2 + 16, affinity:34 },
      { cx:point.x - badgeW * 2.6, cy:pT + badgeH / 2 + 16, affinity:30 },
      { cx:point.x - badgeW * 3.1, cy:pT + badgeH / 2 + 17, affinity:22 },
      { cx:point.x - badgeW * 3.7, cy:pT + badgeH / 2 + 18, affinity:10 },
      { cx:pL + (W - pL - pR) * .58, cy:pT + badgeH / 2 + 18, affinity:5 },
      { cx:pL + (W - pL - pR) * .46, cy:pT + badgeH / 2 + 18, affinity:-4 },
      { cx:pL + badgeW * 2.2, cy:pT + badgeH / 2 + 16, affinity:-12 },
      { cx:pL + badgeW / 2 + 18, cy:pT + badgeH / 2 + 14, affinity:-42 },
      { dx:-nearX, dy:-nearY, affinity:160 },
      { dx:-farX, dy:0, affinity:115 },
      { dx:-nearX, dy:nearY, affinity:85 },
      { dx:-nearX, dy:0, affinity:72 },
      { dx:-farX, dy:nearY, affinity:48 },
      { dx:-farX, dy:farY, affinity:2 },
      { dx:0, dy:farY, affinity:3 },
      { dx:nearX, dy:nearY, affinity:0 },
      { dx:nearX, dy:-nearY, affinity:-4 },
      { dx:-nearX, dy:farY * 1.7, affinity:26 },
      { dx:-farX, dy:farY * 1.9, affinity:22 },
      { dx:-badgeW * 1.3, dy:farY * 2.3, affinity:14 },
      { dx:-badgeW * 1.9, dy:farY * 2.8, affinity:6 },
    ]
    // Short-leader search: a dense ring of spots hugging the peak on both
    // sides. They only win when they are HARD clear (no line, dot, latest
    // marker or milestone plate under or beside them), so the plate lands
    // next to a peak that sits at the top/right edge instead of far away.
    const nearOffsets = []
    for (const side of [-1, 1]) {
      for (let gap = 8; gap <= 80; gap += 2) {
        for (const dy of [-999, -14, 0, 14, 28, 42]) {
          nearOffsets.push({ dx:side * (badgeW / 2 + gap), dy, affinity:0, near:true })
        }
      }
    }
    // Dock spots: the badge beside, below or above an own plate, joined to it by a short straight
    // connector at the badge's own centre line. `dock` is the preference order.
    const dockGap = isMobile ? 7 : 8
    const dockOffsets = ownPlates.flatMap(r => {
      const midX = (r.left + r.right) / 2
      const midY = (r.top + r.bottom) / 2
      return [
        { cx:r.left - dockGap - badgeW / 2, cy:midY, from:{ x:r.left, y:midY }, to:{ x:r.left - dockGap, y:midY } },
        { cx:r.right + dockGap + badgeW / 2, cy:midY, from:{ x:r.right, y:midY }, to:{ x:r.right + dockGap, y:midY } },
        { cx:midX, cy:r.bottom + dockGap + badgeH / 2, from:{ x:midX, y:r.bottom }, to:{ x:midX, y:r.bottom + dockGap } },
        { cx:midX, cy:r.top - dockGap - badgeH / 2, from:{ x:midX, y:r.top }, to:{ x:midX, y:r.top - dockGap } },
      ].map((spot, order) => ({ ...spot, affinity:0, near:true, dock:order }))
    })
    // Gap between the leader and the line. A leader that starts at the peak dot ignores the two
    // segments that meet there; those only need a clear angle to the leader.
    const segmentsCross = (p1, p2, p3, p4) => {
      const ccw = (u, v, w) => (w.y - u.y) * (v.x - u.x) > (v.y - u.y) * (w.x - u.x)
      return ccw(p1, p3, p4) !== ccw(p2, p3, p4) && ccw(p1, p2, p3) !== ccw(p1, p2, p4)
    }
    // With many reports the line reaches a record in steps a few units long, so a short leader beside the dot
    // always has the line's last steps within 2-3 units of it: they meet at the dot. Those steps (an end within
    // 6 units of the dot) are judged like the two segments at the dot itself, by the angle rule only. Without
    // this no spot beside a record at the top-right corner was ever accepted and the plate landed 60-100 units away.
    const atPeak = p => Math.hypot(p.x - point.x, p.y - point.y) <= 6
    const leaderLineGap = (anchor, start = point) => {
      let gap = Infinity
      lineSegments.forEach(({ a, b }, j) => {
        if (start === point && (j === peakIdx - 1 || j === peakIdx || atPeak(a) || atPeak(b))) return
        if (segmentsCross(start, anchor, a, b)) { gap = 0; return }
        gap = Math.min(gap, distanceToSegment(a, start, anchor), distanceToSegment(b, start, anchor),
          distanceToSegment(start, a, b), distanceToSegment(anchor, a, b))
      })
      return gap
    }
    // Where a leader walking from the badge to the dot first meets an own plate (Liang-Barsky
    // clipping); the dot itself when no own plate is in the way.
    const leaderStartFor = anchor => {
      let start = point
      let first = Infinity
      const dx = point.x - anchor.x
      const dy = point.y - anchor.y
      ownPlates.forEach(r => {
        let enter = 0
        let leave = 1
        const edges = [[-dx, anchor.x - r.left], [dx, r.right - anchor.x], [-dy, anchor.y - r.top], [dy, r.bottom - anchor.y]]
        for (const [p, q] of edges) {
          if (p === 0) { if (q < 0) return; continue }
          const ratio = q / p
          if (p < 0) { if (ratio > leave) return; if (ratio > enter) enter = ratio }
          else { if (ratio < enter) return; if (ratio < leave) leave = ratio }
        }
        if (enter < first) {
          first = enter
          start = { x:anchor.x + dx * enter, y:anchor.y + dy * enter }
        }
      })
      return start
    }
    const leaderAngleOk = anchor => {
      const lx = anchor.x - point.x
      const ly = anchor.y - point.y
      const ll = Math.hypot(lx, ly) || 1
      return [coords[peakIdx - 1], coords[peakIdx + 1]].every(n => {
        if (!n) return true
        const nl = Math.hypot(n.x - point.x, n.y - point.y) || 1
        const cos = (lx * (n.x - point.x) + ly * (n.y - point.y)) / (ll * nl)
        return cos < Math.cos(25 * Math.PI / 180)
      })
    }
    const distanceToRect = (p, rect) => {
      const dx = Math.max(rect.left - p.x, 0, p.x - rect.right)
      const dy = Math.max(rect.top - p.y, 0, p.y - rect.bottom)
      return Math.hypot(dx, dy)
    }
    const rectContainsPoint = (rect, p) =>
      p.x >= rect.left && p.x <= rect.right && p.y >= rect.top && p.y <= rect.bottom
    const segmentIntersectsRect = (a, b, rect) => {
      if (rectContainsPoint(rect, a) || rectContainsPoint(rect, b)) return true
      const intersects = (p1, p2, p3, p4) => {
        const ccw = (u, v, w) => (w.y - u.y) * (v.x - u.x) > (v.y - u.y) * (w.x - u.x)
        return ccw(p1, p3, p4) !== ccw(p2, p3, p4) && ccw(p1, p2, p3) !== ccw(p1, p2, p4)
      }
      const corners = [
        { x:rect.left, y:rect.top },
        { x:rect.right, y:rect.top },
        { x:rect.right, y:rect.bottom },
        { x:rect.left, y:rect.bottom },
      ]
      return corners.some((corner, i) => intersects(a, b, corner, corners[(i + 1) % corners.length]))
    }
    const distanceToSegment = (p, a, b) => {
      const vx = b.x - a.x
      const vy = b.y - a.y
      const wx = p.x - a.x
      const wy = p.y - a.y
      const c1 = vx * wx + vy * wy
      if (c1 <= 0) return Math.hypot(p.x - a.x, p.y - a.y)
      const c2 = vx * vx + vy * vy
      if (c2 <= c1) return Math.hypot(p.x - b.x, p.y - b.y)
      const t = c1 / c2
      return Math.hypot(p.x - (a.x + t * vx), p.y - (a.y + t * vy))
    }
    const anchorForRect = rect => point.x < rect.left
      ? { x:rect.left, y:clamp(point.y, rect.top + 5, rect.bottom - 5) }
      : point.x > rect.right
        ? { x:rect.right, y:clamp(point.y, rect.top + 5, rect.bottom - 5) }
        : point.y < rect.top
          ? { x:clamp(point.x, rect.left + 7, rect.right - 7), y:rect.top }
          : { x:clamp(point.x, rect.left + 7, rect.right - 7), y:rect.bottom }
    const candidates = [...candidateOffsets, ...nearOffsets, ...dockOffsets].map(({ dx, dy, cx:targetAbsCx, cy:targetAbsCy, affinity, near, dock, from:dockFrom, to:dockTo }) => {
      const docked = Number.isFinite(dock)
      const targetCx = Number.isFinite(targetAbsCx) ? targetAbsCx : point.x + dx
      const targetCy = Number.isFinite(targetAbsCy) ? targetAbsCy : point.y + dy
      const cx = clampCx(targetCx)
      const cy = near ? clamp(targetCy, pT + badgeH / 2 + 3, plotBottom - badgeH / 2 - 8) : clampCy(targetCy)
      const rect = {
        left:cx - badgeW / 2,
        right:cx + badgeW / 2,
        top:cy - badgeH / 2,
        bottom:cy + badgeH / 2,
      }
      const padded = {
        left:rect.left - 12,
        right:rect.right + 12,
        top:rect.top - 12,
        bottom:rect.bottom + 12,
      }
      const minDistance = Math.min(...dangerPoints.map(p => distanceToRect(p, rect)))
      const minPaddedDistance = Math.min(...dangerPoints.map(p => distanceToRect(p, padded)))
      const overlaps = dangerPoints.filter(p =>
        p.x >= padded.left && p.x <= padded.right && p.y >= padded.top && p.y <= padded.bottom
      ).length
      const dotBounds = {
        left:rect.left - 4,
        right:rect.right + 4,
        top:rect.top - 4,
        bottom:rect.bottom + 4,
      }
      const dotOverlaps = coords.filter(p =>
        p.x >= dotBounds.left && p.x <= dotBounds.right && p.y >= dotBounds.top && p.y <= dotBounds.bottom
      ).length
      const lineIntersections = lineSegments.filter(({ a, b }) => segmentIntersectsRect(a, b, padded)).length
      const anchor = docked ? dockTo : anchorForRect(rect)
      // The painted leader runs from leaderStart to anchor: the dot, the edge of an own plate
      // the straight leader would otherwise cross, or the connector of a dock spot.
      const leaderStart = docked ? dockFrom : leaderStartFor(anchor)
      const padPlate = r => ({ left:r.left - 3, right:r.right + 3, top:r.top - 3, bottom:r.bottom + 3 })
      // Direct: a straight leader to the dot that keeps the usual 3 units from every own plate.
      const direct = !docked && !ownPlates.some(r => segmentIntersectsRect(point, anchor, padPlate(r)))
      const leaderLength = Math.hypot(cx - point.x, cy - point.y)
      const plateLeaderHits = foreignPlates.filter(r => segmentIntersectsRect(leaderStart, anchor, padPlate(r))).length
      const tightRect = { left:rect.left - 2, right:rect.right + 2, top:rect.top - 2, bottom:rect.bottom + 2 }
      const plateOverlaps = milestonePlates.filter(r => rectsOverlap(tightRect, r)).length
      const drawnPlateOverlaps = drawnPlates.filter(r => rectsOverlap(tightRect, r)).length
      const leaderDistance = leaderDangerPoints.length
        ? Math.min(...leaderDangerPoints.map(p => distanceToSegment(p, leaderStart, anchor)))
        : 32
      const leaderCrowding = Math.max(0, 14 - leaderDistance)
      const clampPenalty = Math.hypot(cx - targetCx, cy - targetCy)
      const topAir = Math.max(0, rect.top - pT)
      const farLeaderPenalty = Math.max(0, leaderLength - (isMobile ? 150 : 130))
      const clearRectScore = Math.min(minDistance, isMobile ? 96 : 110)
      const clearPaddedScore = Math.min(minPaddedDistance, isMobile ? 74 : 84)
      const edgePenalty = rect.top < pT + 7 || rect.right > W - pR - 7 || rect.left < pL + 7 ? 8 : 0
      // Hard clearance: 3.2 units clears the line stroke and most of its faint aura.
      const lineClearRect = { left:rect.left - 3.2, right:rect.right + 3.2, top:rect.top - 3.2, bottom:rect.bottom + 3.2 }
      // A ring spot needs a straight, unobstructed leader to the dot; a dock spot must sit exactly
      // where its connector expects it and keep the connector clear of the line.
      // On the line: the badge would cover the line's own stroke (1.6 units of margin; the 3.2 of a hard-clear
      // spot also keeps the faint rail free, which a fallback spot does not have to).
      const strokeRect = { left:rect.left - 1.6, right:rect.right + 1.6, top:rect.top - 1.6, bottom:rect.bottom + 1.6 }
      const onLine = lineSegments.some(({ a, b }) => segmentIntersectsRect(a, b, strokeRect))
      const hardClear = !!near && dotOverlaps === 0 && plateOverlaps === 0 && plateLeaderHits === 0
        && Math.abs(cx - targetCx) < 0.5
        && !lineSegments.some(({ a, b }) => segmentIntersectsRect(a, b, lineClearRect))
        && (docked
          ? Math.abs(cy - targetCy) < 0.5 && leaderLineGap(anchor, leaderStart) >= 2.6
          : direct && leaderLineGap(anchor) >= 2.6 && leaderAngleOk(anchor))
      return {
        near:!!near,
        hardClear,
        onLine,
        docked,
        // Dock spots compete as if their connector were 30 units longer, so a spot right beside
        // the dot still wins whenever one is free.
        anchorLength:docked
          ? Math.hypot(anchor.x - leaderStart.x, anchor.y - leaderStart.y) + 30 + dock
          : Math.hypot(anchor.x - point.x, anchor.y - point.y),
        minDistance,
        cx,
        cy,
        rect,
        anchor,
        leaderStart,
        overlaps,
        dotOverlaps,
        lineIntersections,
        plateOverlaps,
        drawnPlateOverlaps,
        plateLeaderHits,
        score:clearRectScore * 2.4 + clearPaddedScore * 2 + Math.min(leaderDistance, 34) * .8
          + affinity - overlaps * 220 - lineIntersections * 180 - leaderLength * .38
          - plateLeaderHits * 260 - plateOverlaps * 300
          - farLeaderPenalty * 2.4 - leaderCrowding * 4 - clampPenalty * 1.8 - topAir * .18 - edgePenalty,
      }
    }).sort((a,b) => b.score - a.score)
    const preferredCx = clampCx(point.x - nearX)
    const preferredCy = clampCy(point.y - nearY)
    // The badge must never sit on a painted milestone plate — that hides the
    // best-day figure or the "$200k"-style label. Tiers, best first: clear of
    // dots and plates with a leader that skips the plates; clear of dots and
    // painted plates (the leader may cross one); clear of painted plates only
    // (may cover dots).
    // 0) The nearest hard-clear spot wins (shortest leader, a little bonus for
    // air around the plate); only if none exists the legacy tiers below decide.
    const MAX_NEAR_LEADER = 90
    const nearBest = candidates
      .filter(candidate => candidate.hardClear && candidate.drawnPlateOverlaps === 0 && candidate.anchorLength <= MAX_NEAR_LEADER)
      .reduce((best, candidate) => {
        const key = candidate.anchorLength - Math.min(candidate.minDistance, 8)
        return !best || key < best.key ? { ...candidate, key } : best
      }, null)
    if (nearBest) {
      return {
        idx:peakIdx, point, cx:nearBest.cx, cy:nearBest.cy, anchor:nearBest.anchor, badgeW, badgeH,
        leaderFrom:nearBest.leaderStart, docked:nearBest.docked, leaderMaskRects,
        label:peakLabel, value:fmtMoneyShort(points[peakIdx].br),
      }
    }
    const legacyCandidates = candidates.filter(candidate => !candidate.near)
    const plateFreeCandidates = legacyCandidates.filter(candidate => candidate.drawnPlateOverlaps === 0)
    const tiers = [
      legacyCandidates.filter(candidate => candidate.dotOverlaps === 0
        && candidate.plateOverlaps === 0 && candidate.plateLeaderHits === 0),
      plateFreeCandidates.filter(candidate => candidate.dotOverlaps === 0),
      plateFreeCandidates,
    ]
    // The badge must not sit on the line while some spot off the line exists: a leader that passes behind a
    // plate (the mask hides it) costs less than a badge covering the line. Only when every spot of every tier
    // is on the line do the tiers decide as before.
    const offLine = tiers.map(pool => pool.filter(candidate => !candidate.onLine)).find(pool => pool.length)
    const candidatePool = offLine || tiers.find(pool => pool.length) || []
    // Every spot would bury a plate: drop the badge instead of covering it.
    if (!candidatePool.length) return null
    const preferred = candidatePool.reduce((best, candidate) => {
      const distance = Math.hypot(candidate.cx - preferredCx, candidate.cy - preferredCy)
      const selectionScore = candidate.score - distance * 8
      return !best || selectionScore > best.selectionScore
        ? { ...candidate, distance, selectionScore }
        : best
    }, null)
    const { cx, cy, anchor, leaderStart } = preferred
    return {
      idx:peakIdx,
      point,
      cx,
      cy,
      anchor,
      leaderFrom:leaderStart,
      docked:false,
      leaderMaskRects,
      badgeW,
      badgeH,
      label:peakLabel,
      value:fmtMoneyShort(points[peakIdx].br),
    }
  })()

  const sessionProfits = points.map((_, i) => sessionProfitAt(i))
  const lineStops = (() => {
    if (!coords.length) return []
    const pctOfX = x => Math.max(0, Math.min(100, ((x - pL) / Math.max(W - pL - pR, 1)) * 100))
    // A tone, not a colour: the theme picks the colour at render time, so
    // switching it does not re-run this whole label solver.
    const colorFor = profit => profit >= 0 ? 'up' : 'down'
    const stops = []
    const pushStop = (offset, color) => {
      const clamped = Math.max(0, Math.min(100, offset))
      const prev = stops[stops.length - 1]
      if (prev && Math.abs(prev.offsetValue - clamped) < 0.01 && prev.color === color) return
      stops.push({ offsetValue:clamped, offset:`${clamped}%`, color })
    }
    let prevColor = colorFor(sessionProfits[1] ?? sessionProfits[0] ?? 0)
    pushStop(0, prevColor)

    for (let i = 1; i < coords.length; i++) {
      const startPct = pctOfX(coords[i - 1].x)
      const endPct = pctOfX(coords[i].x)
      const color = colorFor(sessionProfits[i])
      if (color !== prevColor) {
        const transition = Math.min(1.2, Math.max(0.28, Math.abs(endPct - startPct) * 0.22))
        pushStop(startPct - transition, prevColor)
        pushStop(startPct + transition, color)
      } else {
        pushStop(startPct, color)
      }
      pushStop(endPct, color)
      prevColor = color
    }

    return stops
  })()
  const significantIndexes = (() => {
    if (!points.length) return new Set()

    const indexes = new Set([0, points.length - 1])
    let peakIdx = 0
    let troughIdx = 0
    points.forEach((p, i) => {
      if (p.br > points[peakIdx].br) peakIdx = i
      if (p.br < points[troughIdx].br) troughIdx = i
    })
    indexes.add(peakIdx)
    indexes.add(troughIdx)
    xLabelItems.forEach(item => indexes.add(item.i))

    const bankrollRange = Math.max(1, dataMax - dataMin)
    const localTurnMoney = Math.max(4500, bankrollRange * .045)
    const largeSessionMoney = Math.max(7000, bankrollRange * .06)
    const localTurnPixels = isMobile ? 15 : 11

    points.forEach((point, idx) => {
      if (Math.abs(sessionProfitAt(idx)) >= largeSessionMoney) indexes.add(idx)
      if (idx <= 0 || idx >= points.length - 1) return

      const prev = points[idx - 1]
      const next = points[idx + 1]
      const isLocalPeak = point.br > prev.br && point.br > next.br
      const isLocalTrough = point.br < prev.br && point.br < next.br
      if (!isLocalPeak && !isLocalTrough) return

      const moneySwing = Math.min(Math.abs(point.br - prev.br), Math.abs(point.br - next.br))
      const pixelSwing = Math.min(
        Math.abs(coords[idx].y - coords[idx - 1].y),
        Math.abs(coords[idx].y - coords[idx + 1].y),
      )
      if (moneySwing >= localTurnMoney || pixelSwing >= localTurnPixels) indexes.add(idx)
    })

    return indexes
  })()
  const markerGroups = (() => {
    if (!points.length) return []
    if (points.length === 1) return [{
      start:0,
      end:0,
      p:points[0],
      x:coords[0].x,
      y:coords[0].y,
      profit:sessionProfitAt(0),
      count:1,
      sessions:[{ p:points[0], profit:sessionProfitAt(0), tournaments:mttDeltaAt(0) }],
    }]

    const groups = points.length > 5 ? [{ start:0, end:0 }] : []
    const minMarkerGap = isMobile ? 16 : 12
    const detailedTailStart = Math.max(0, points.length - 5)
    let start = points.length > 5 ? 1 : 0
    let runSign = profitSignAt(0)

    const emit = end => {
      if (end < start) return
      groups.push({ start, end })
    }

    for (let i = 1; i < detailedTailStart; i++) {
      // Key updates keep their own point on the exact bankroll line.
      if (significantIndexes.has(i)) {
        emit(i - 1)
        groups.push({ start:i, end:i })
        start = i + 1
        runSign = profitSignAt(start)
        continue
      }
      const sign = profitSignAt(i) || runSign
      if (!runSign && sign) runSign = sign

      const signChanged = runSign && sign && sign !== runSign
      const enoughGap = coords[i].x - coords[start].x >= minMarkerGap
      // Hard cap: a winning/losing streak must not collapse into one dot no
      // matter how tight the pixels are (a 24-session blob was one hover stop).
      const sizeCap = i - start + 1 >= 6

      if (signChanged) {
        emit(i - 1)
        start = i
        runSign = profitSignAt(i)
      } else if (enoughGap || sizeCap) {
        emit(i)
        start = i + 1
        runSign = start < points.length ? (profitSignAt(start) || runSign) : runSign
      }
    }

    if (start < detailedTailStart) emit(detailedTailStart - 1)
    for (let i = detailedTailStart; i < points.length; i++) {
      groups.push({ start:i, end:i })
    }

    const rawMarkers = groups
      .filter((g, idx, arr) => idx === 0 || g.end !== arr[idx - 1].end)
      .map(g => ({
        ...g,
        protected: [...significantIndexes].some(i => i >= g.start && i <= g.end),
        p: points[g.end],
        x: coords[g.end].x,
        y: coords[g.end].y,
        profit: points
          .slice(g.start, g.end + 1)
          .reduce((sum, p, offset) => sum + sessionProfitAt(g.start + offset), 0),
        count: g.end - g.start + 1,
        sessions: points.slice(g.start, g.end + 1).map((p, offset) => {
          const idx = g.start + offset
          return { p, profit:sessionProfitAt(idx), tournaments:mttDeltaAt(idx) }
        }),
      }))

    return compactCrowdedMarathonMarkers(rawMarkers, isMobile ? 20 : 16, yAtChartX)
  })()
  const significantMarkerGroups = markerGroups.filter(marker =>
    [...significantIndexes].some(idx => idx >= marker.start && idx <= marker.end)
  )
  // Every group gets a dot (43 of 62 used to be invisible); label-bearing
  // groups keep the loud styling, the rest render as small muted session dots.
  const significantSet = new Set(significantMarkerGroups)
  // Crowding keeps its original meaning: distance between LOUD markers only —
  // small minor dots must not demote the styling of labelled/last points.
  const crowdingByMarker = new Map(significantMarkerGroups.map((marker, _, arr) => {
    // A sharp zigzag can bring non-adjacent updates close together.
    const distances = arr.filter(other => other !== marker)
      .map(other => Math.hypot(marker.x - other.x, marker.y - other.y))
    const nearestDistance = Math.min(...distances)
    return [marker, { nearestDistance, isCrowded:nearestDistance < (isMobile ? 23 : 20) }]
  }))
  let lastDrawnMarker = null
  const latestMarkerX = markerGroups.length ? markerGroups[markerGroups.length - 1].x : 0
  const nearMarker = (a, b, gap) => Math.hypot(a.x - b.x, a.y - b.y) < gap
  const minorGap = isMobile ? 9 : 8
  const markerVisuals = markerGroups.map((marker, idx) => {
    const significant = significantSet.has(marker)
    const crowding = crowdingByMarker.get(marker) || { nearestDistance:Infinity, isCrowded:false }
    // Thin overlapping minor dots by visual distance, retaining vertically separated turns.
    // A minor dot yields to any loud dot within
    // ~2r, whichever side it is on), and keep a quiet zone around the latest
    // (live) point so its gold dot stays readable (hover still works)
    const isLatest = idx === markerGroups.length - 1
    let dotHidden = false
    if (!isLatest && Math.abs(marker.x - latestMarkerX) < (isMobile ? 18 : 14)) {
      dotHidden = true
    } else if (significant) {
      lastDrawnMarker = marker
    } else if (significantMarkerGroups.some(m => nearMarker(m, marker, minorGap))
      || (lastDrawnMarker && nearMarker(lastDrawnMarker, marker, minorGap))) {
      dotHidden = true
    } else {
      lastDrawnMarker = marker
    }
    const nearestHitDistance = Math.min(...markerGroups.filter(other => other !== marker)
      .map(other => Math.hypot(marker.x - other.x, marker.y - other.y)))
    return {
      ...marker,
      hitRadius:Math.min(isLatest ? 14 : 10, nearestHitDistance * .45),
      nearestDistance:crowding.nearestDistance,
      significant,
      dotHidden,
      isCrowded:!isLatest && crowding.isCrowded,
    }
  })

    return {
      W, H, pR, pT, pB, plotBottom, minV, maxV, yOf, yTicks, pL, cumMTT, coords,
      monthTicks, linePath, areaPath, xAxisY, xMainLabelY, xSubLabelY, xLabelEdgePad,
      distanceTicks, distanceAxisY, visibleDistance, totalDistance, compactDistance,
      xLabelExtraBottom, mttUnit, xLabelItems, allTimeMilestones, peakCallout,
      sessionProfits, lineStops, markerGroups, latestMarkerX, markerVisuals,
    }
  }, [allPoints, windowPoints, periodDistancePoints, rangeStartPoint, points, hasMultipleYears, startBR, period, isMobile, lang, t])

  const linePath = chartGeom?.linePath || ''
  useEffect(() => {
    if (!pathRef.current) { setPathLen(null); return }
    setPathLen(pathRef.current.getTotalLength())
  }, [linePath, period, isMobile])

  if (!chartGeom) return (
    <div className="marathon-chart">
      <div className="section-head"><h2 className="section-title">{t('chart_marathon')}</h2></div>
      <div className="empty-state">{t('empty_data_scraper')}</div>
    </div>
  )

  const {
    W, H, pR, pT, pB, plotBottom, minV, maxV, yOf, yTicks, pL, cumMTT, coords,
    monthTicks, areaPath, xAxisY, xMainLabelY, xSubLabelY, xLabelEdgePad,
    distanceTicks, distanceAxisY, visibleDistance, totalDistance, compactDistance,
    xLabelExtraBottom, mttUnit, xLabelItems, allTimeMilestones, peakCallout,
    sessionProfits, lineStops, markerGroups, latestMarkerX, markerVisuals,
  } = chartGeom

  // ── Touch: long-press (300ms) to show tooltip ──
  const handleTouchStart = e => {
    clearTimeout(longPressTimer.current)
    longPressOpened.current = false
    if (e.touches.length !== 1) return
    const touch = e.touches[0]
    const rect = e.currentTarget.getBoundingClientRect()
    if (!touch || !rect.width) return
    const tx = (touch.clientX - rect.left) * (W / rect.width)
    const sy = touch.clientY
    longPressTimer.current = setTimeout(() => {
      let nearest=null, minD=Infinity
      markerGroups.forEach(m => { const d=Math.abs(m.x-tx); if(d<minD){minD=d;nearest=m} })
      if (!nearest) return
      longPressOpened.current = true
      const p = nearest.p
      announceHoverPopupOpen()
      openTipState({ p, profit:nearest.profit, x:nearest.x, y:nearest.y, screenY: sy, groupCount:nearest.count, sessions:nearest.sessions, totalMTT:cumMTT[nearest.end] || null, pinned:true })
    }, 300)
  }
  const handleTouchEnd = e => {
    clearTimeout(longPressTimer.current)
    // Suppress the compatibility click that would immediately close the popup.
    if (longPressOpened.current) e.preventDefault()
    longPressOpened.current = false
  }
  const handleTouchMove = () => { clearTimeout(longPressTimer.current) }

  // Mouse. The tooltip follows the pointer, so on the way to its forum link it used to jump to another point.
  // A click pins it: it then stays until a second click on its point, a click elsewhere, Esc or its close button.
  const nearestMarker = e => {
    const svgRect = e.currentTarget.ownerSVGElement?.getBoundingClientRect?.()
    const scale = svgRect && svgRect.width ? W / svgRect.width : 1
    const mx = (e.clientX - (svgRect?.left || 0)) * scale
    let nearest = null, minD = Infinity
    markerGroups.forEach(m => { const d = Math.abs(m.x - mx); if (d < minD) { minD = d; nearest = m } })
    return { nearest, minD, mx }
  }
  const tipOfGroup = m => ({ p:m.p, profit:m.profit, x:m.x, y:m.y,
    groupCount:m.count, sessions:m.sessions, totalMTT:cumMTT[m.end] || null })
  const pinTip = nextTip => {
    if (tip?.pinned && tip.p === nextTip.p) { closeTip(); return }
    announceHoverPopupOpen()
    openTipState({ ...nextTip, pinned:true })
  }

  return (
    <div className="marathon-chart" ref={chartRef} onClick={tip ? closeTip : undefined}>
      <MarathonChartControls {...{ period, setPeriod:setPeriodPersist, grouping, setGrouping, t }}/>
      {usesWholeArchiveFallback && <p className="mc-view-hint">{t('chart_session_fallback')}</p>}
      <svg className="mc-svg" viewBox={`0 0 ${W} ${H+pB+xLabelExtraBottom}`}
        role="img" aria-label={`${t('chart_marathon')}: ${plBrUpdates(windowPoints.length, lang)}`}
        onMouseLeave={(e)=>{
          // Desktop tooltip is pointer-events:none, so it can never be the
          // relatedTarget — close unconditionally. The old "stay open when
          // moving into the card header" guard was the source of tooltips
          // stuck open after the cursor left through the top of the card.
          if (!tip?.pinned) closeTip()
        }}
        onMouseEnter={() => { clearTimeout(tipCloseTimer.current); if (tip) setTipVisible(true) }}
        onTouchStart={handleTouchStart} onTouchMove={handleTouchMove} onTouchEnd={handleTouchEnd}
        style={{touchAction:'pan-y',WebkitUserSelect:'none',userSelect:'none',WebkitTouchCallout:'none'}}>
        <defs>
          <linearGradient id="mcGrad" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%"   stopColor="#ffffff" stopOpacity=".12"/>
            <stop offset="58%"  stopColor="#ffffff" stopOpacity=".035"/>
            <stop offset="100%" stopColor="#ffffff" stopOpacity="0"/>
          </linearGradient>
          <linearGradient id="mcLineGrad" x1={pL} y1="0" x2={W-pR} y2="0" gradientUnits="userSpaceOnUse">
            {lineStops.map((stop, i) => (
              <stop key={`${stop.offset}-${i}`} offset={stop.offset} stopColor={LINE_STOP_COLORS[light ? 'light' : 'dark'][stop.color]}/>
            ))}
          </linearGradient>
          <radialGradient id="mcPlotGlow" cx="86%" cy="18%" r="72%">
            <stop offset="0%" stopColor="#ffb300" stopOpacity=".12"/>
            <stop offset="55%" stopColor="#e53935" stopOpacity=".035"/>
            <stop offset="100%" stopColor="#e53935" stopOpacity="0"/>
          </radialGradient>
          <filter id="mcGlow" x="-20%" y="-20%" width="140%" height="140%">
            <feGaussianBlur stdDeviation="2" result="blur"/>
            <feMerge><feMergeNode in="blur"/><feMergeNode in="SourceGraphic"/></feMerge>
          </filter>
          {peakCallout?.leaderMaskRects.length > 0 && (
            <mask id="mcPeakLeaderMask" maskUnits="userSpaceOnUse" x="0" y="0" width={W} height={H+pB+xLabelExtraBottom}>
              <rect x="0" y="0" width={W} height={H+pB+xLabelExtraBottom} fill="#fff"/>
              {peakCallout.leaderMaskRects.map((r, i) => (
                <rect key={i} className="mc-peak-leader-cut" x={r.left - 1.5} y={r.top - 1.5}
                  width={r.right - r.left + 3} height={r.bottom - r.top + 3} rx={isMobile ? 9 : 7} fill="#000"/>
              ))}
            </mask>
          )}
        </defs>
        <rect x={pL} y={pT} width={W-pL-pR} height={plotBottom-pT} rx="10" className="mc-plot-bg"/>
        <rect x={pL} y={pT} width={W-pL-pR} height={plotBottom-pT} rx="10" fill="url(#mcPlotGlow)" className="mc-plot-glow"/>
        {yTicks.map(({v,y},i) => (
          <g key={i} className="mc-y-tick">
            <line x1={pL} y1={y} x2={W-pR} y2={y} className="mc-grid"/>
            <line x1={pL-6} y1={y} x2={pL} y2={y} className="mc-y-tickmark"/>
            <text x={pL-12} y={y+3.5} className="mc-yaxis-label">{fmtMoneyTick(v)}</text>
          </g>
        ))}
        {startBR >= minV && startBR <= maxV && <line x1={pL} y1={yOf(startBR)} x2={W-pR} y2={yOf(startBR)} className="mc-zero"/>}
        <line x1={pL} y1={plotBottom} x2={W-pR} y2={plotBottom} className="mc-axis-line"/>
        <line x1={pL} y1={pT} x2={pL} y2={plotBottom} className="mc-axis-line mc-axis-line-y"/>
        <path d={areaPath} fill="url(#mcGrad)" className="mc-area"/>
        <path d={linePath} fill="none" stroke="var(--chart-line-rail)" className="mc-line-aura" strokeWidth="7"
          vectorEffect="non-scaling-stroke"/>
        <path ref={pathRef} d={linePath} fill="none" stroke="url(#mcLineGrad)" className="mc-line-main" strokeWidth="3.2"
          strokeLinecap="round" strokeLinejoin="round" vectorEffect="non-scaling-stroke"
          style={pathLen!=null ? {
            strokeDasharray: pathLen,
            strokeDashoffset: 0,
            animation: 'drawLine 1.4s cubic-bezier(.4,0,.2,1) forwards',
          } : {}}
        />
        {coords.slice(1).map((point, segmentIndex) => {
          const previous = coords[segmentIndex]
          const p = points[segmentIndex + 1]
          const profit = sessionProfits[segmentIndex + 1] ?? 0
          return (
            <line key={`line-segment-${p.id || segmentIndex + 1}`}
              className={`mc-line-segment ${profit >= 0 ? 'positive' : 'negative'}`}
              data-source-id={p.id || `point-${segmentIndex + 1}`}
              data-source-index={segmentIndex + 1}
              x1={previous.x} y1={previous.y} x2={point.x} y2={point.y}/>
          )
        })}
        <path d={linePath} fill="none" className="mc-line-highlight" strokeWidth={isMobile ? .9 : .7}/>
        {/* Mouse: the whole plot is hoverable — the tooltip follows the nearest
            session group, so the sparse visible markers no longer limit where
            you can point (reader/channel feedback). */}
        {!touchSheet && markerGroups.length > 0 && (
          <rect x={pL} y={pT} width={Math.max(0, W - pL - pR)} height={Math.max(0, plotBottom - pT)}
            fill="transparent" className="mc-hover-capture" data-testid="mc-hover-capture"
            onClick={e => {
              e.stopPropagation()
              const { nearest } = nearestMarker(e)
              // The first click keeps what is on screen, even where the nearest point is already the next one.
              if (tip && !tip.pinned && tipVisible) openTipState({ ...tip, pinned:true })
              else if (nearest) pinTip(tipOfGroup(nearest))
            }}
            onMouseMove={e => {
              if (tip?.pinned) return
              const { nearest, minD, mx } = nearestMarker(e)
              if (!nearest) return
              if (tip?.p === nearest.p) {
                if (!tipVisible) setTipVisible(true) // re-entered during the close fade
                return
              }
              // Hysteresis: switch anchors only once the cursor is clearly past
              // the midpoint, otherwise the tooltip chatters on the boundary.
              const switchBuffer = tip ? Math.min(7, Math.abs(tip.x - nearest.x) * .3) : 0
              if (tip && Number.isFinite(tip.x) && minD >= Math.abs(tip.x - mx) - switchBuffer) return
              if (!tip) announceHoverPopupOpen()
              openTipState(tipOfGroup(nearest))
            }}/>
        )}
        {markerVisuals.map(({ p, start, end, x, y, profit, count, sessions, parts, compacted, mixedTone, isCrowded, hitRadius, nearestDistance, significant, dotHidden }) => {
          const i=end
          const isLast = i===points.length-1
          const cx=x, cy=y
          const isHovered = tip?.p === p
          const isGrouped = count > 1
          const clusterParts = compacted && Array.isArray(parts) && parts.length >= 4 ? parts : null
          const renderClusterParts = !!clusterParts && count >= 8
          const loudDotR = isMobile
            ? (isHovered ? (isLast ? 8 : 6) : (isLast ? 6 : isGrouped ? 4.5 : 3.4))
            : (isHovered ? (isLast ? 8 : 6) : (isLast ? 6 : isGrouped ? 4.6 : 3.8))
          // Minor dots are beads on the line, not events: a little wider than the 3.2px line, no more.
          const baseDotR = significant || isHovered ? loudDotR : (isMobile ? 2.4 : 2.5)
          const dotR = isCrowded
            ? Math.min(baseDotR, isMobile ? 2.7 : 2.8, Math.max(1.2, (nearestDistance - 2.4) / 2))
            : baseDotR
          const clusterPartR = partCount => {
            const base = isMobile ? 2.2 : 2.05
            const groupedBoost = partCount > 1 ? .45 : 0
            const hoverBoost = isHovered ? .35 : 0
            return base + groupedBoost + hoverBoost
          }
          const markerTip = {p,profit,x:cx,y:cy,groupCount:count,sessions,totalMTT:cumMTT[end] || null}
          const openTip = () => {
            if (tip?.pinned) return
            announceHoverPopupOpen()
            openTipState(markerTip)
          }
          return (
            <g key={`marker-${start}-${end}`} className={isHovered ? 'is-hovered' : ''} onMouseEnter={!touchSheet ? openTip : undefined}
              onClick={!touchSheet ? e => { e.stopPropagation(); pinTip(markerTip) } : undefined}
              data-start={start} data-end={end} data-count={count}>
              {!touchSheet && <circle cx={cx} cy={cy} r={renderClusterParts ? 18 : hitRadius} fill="transparent"
                className={renderClusterParts ? 'mc-dot-cluster-hit' : undefined}
                />}
              {renderClusterParts ? (
                <g className="mc-dot-cluster-parts" data-part-count={clusterParts.length}>
                  {clusterParts
                    // parts fan out around the group anchor — keep them out of
                    // the latest point's quiet zone too
                    .filter(part => isLast || Math.abs(part.x - latestMarkerX) >= (isMobile ? 18 : 14))
                    .map((part, partIdx) => {
                    const partCount = part.count || 1
                    return (
                      <circle key={`part-${part.start}-${part.end}-${partIdx}`}
                        cx={part.x} cy={part.y} r={clusterPartR(partCount)}
                        className={`mc-dot mc-dot-cluster-part ${partCount > 1 ? 'mc-dot-cluster-part-grouped' : ''} ${(part.profit || 0) >= 0 ? 'mc-pos' : 'mc-neg'}`}
                        fill={(part.profit || 0) >= 0 ? '#4caf50' : '#e53935'}/>
                    )
                  })}
                </g>
              ) : (
                <>
                  {isGrouped && <circle cx={cx} cy={cy} r={dotR + (compacted ? 3.2 : 2.6)}
                    className={`mc-dot-grouped-ring ${mixedTone ? 'mc-dot-mixed-ring' : ''} ${profit>=0?'mc-ring-pos':'mc-ring-neg'}`}
                    stroke={profit>=0?'#4caf50':'#e53935'}/>}
                  <circle cx={cx} cy={cy} r={dotR}
                    className={`mc-dot ${isLast && !isCrowded ? 'mc-dot-last' : ''} ${isGrouped?'mc-dot-grouped':''} ${compacted?'mc-dot-compacted':''} ${mixedTone?'mc-dot-mixed':''} ${isCrowded?'mc-dot-crowded':''} ${!significant && !isHovered ? 'mc-dot-minor' : ''} ${dotHidden && !isHovered ? 'mc-dot-hidden' : ''} ${p.synthetic ? 'mc-dot-baseline' : profit>=0 ? 'mc-pos' : 'mc-neg'}`}
                    fill={profit>=0?'#4caf50':'#e53935'}
                    style={{transition:'r .12s', ...(isCrowded ? {strokeWidth:isHovered ? 1.4 : .9} : {}), ...(isLast?{color:profit>=0?'var(--chart-pos)':'var(--chart-neg)'}:{})}}/>
                </>
              )}
            </g>
          )
        })}
        {allTimeMilestones.map(milestone => (
          <MarathonMilestoneCallout key={milestone.type}
            milestone={milestone} type={milestone.type} isMobile={isMobile}
            W={W} pL={pL} pR={pR} pT={pT} plotBottom={plotBottom}/>
        ))}
        {peakCallout && (
          <g className="mc-peak-callout" data-idx={peakCallout.idx} data-source-id={points[peakCallout.idx]?.id}
            data-docked={peakCallout.docked ? 'true' : undefined}>
            <g mask={peakCallout.leaderMaskRects.length ? 'url(#mcPeakLeaderMask)' : undefined}>
              <line x1={peakCallout.leaderFrom.x} y1={peakCallout.leaderFrom.y}
                x2={peakCallout.anchor.x} y2={peakCallout.anchor.y}
                className="mc-peak-callout-line"/>
            </g>
            <rect x={peakCallout.cx - peakCallout.badgeW / 2} y={peakCallout.cy - peakCallout.badgeH / 2}
              width={peakCallout.badgeW} height={peakCallout.badgeH} rx="7"
              className="mc-peak-callout-bg"/>
            <text x={peakCallout.cx} y={peakCallout.cy + 4} textAnchor="middle" className="mc-peak-callout-text">
              <tspan className="mc-peak-callout-kicker">{peakCallout.label}</tspan>
              <tspan dx="5" className="mc-peak-callout-value">{peakCallout.value}</tspan>
            </text>
            {(() => {
              // The peak is often the second-to-last report: its big ring used
              // to sit on top of the live (latest) dot. Keep the two markers
              // distinct: shrink the peak ring to the room left beside the
              // latest dot; with no separate ring when the peak IS the latest.
              const lastPoint = coords[coords.length - 1]
              const fullR = isMobile ? 6.5 : 5.2
              const room = peakCallout.idx === points.length - 1 || !lastPoint
                ? Infinity
                : Math.hypot(peakCallout.point.x - lastPoint.x, peakCallout.point.y - lastPoint.y) - 6
              if (room === Infinity && peakCallout.idx === points.length - 1) return null
              // No room for a ring beside the latest dot (phones): keep a tiny
              // gold dot exactly on the peak vertex so the leader still points
              // at the right report, never at "the latest one".
              const r = room < 4 ? 2.2 : Math.min(fullR, room - 2.4)
              return <circle className={`mc-peak-anchor ${r < fullR ? 'mc-peak-anchor-small' : ''}`}
                cx={peakCallout.point.x} cy={peakCallout.point.y} r={r}/>
            })()}
          </g>
        )}
        <g className={`mc-axis-event-layer ${period === 'all' ? 'is-hidden' : ''}`}>
        {xLabelItems.map(({ i, x, y, main, sub, kind, alignStart, noDate }) => {
          const isLast = i===points.length-1
          const lx = Math.min(Math.max(x,pL),W-pR)
          const mainWidth = String(main || '').length * (isMobile ? 7.4 : 7.1)
          const subWidth = String(sub || '').length * (isMobile ? 5.5 : 5.3)
          const textWidth = Math.min(isMobile ? 150 : 196, Math.max(48, mainWidth, subWidth))
          const leftBound = pL + xLabelEdgePad
          const rightBound = W - pR - xLabelEdgePad
          const anchor = alignStart || lx - textWidth / 2 < leftBound
            ? 'start'
            : lx + textWidth / 2 > rightBound
              ? 'end'
              : 'middle'
          // alignStart (the first report beside START on a phone) begins at its own tick.
          const tx = alignStart ? lx - 3 : anchor === 'start' ? leftBound : anchor === 'end' ? rightBound : lx
          const mainY = xMainLabelY
          const subY = xSubLabelY
          const currentLine = anchor === 'end'
            ? { x1: tx - 44, x2: tx }
            : anchor === 'start'
              ? { x1: tx, x2: tx + 44 }
              : { x1: tx - 22, x2: tx + 22 }
          return (
            <g key={`xlabel-${kind}-${i}`} className={`mc-x-tick ${kind} ${isLast?'last':''}`}>
              <line x1={lx} y1={y + (isLast?6:4) + 3} x2={lx} y2={xAxisY - 9} className="mc-guide"/>
              <line x1={lx} y1={plotBottom} x2={lx} y2={xAxisY} className="mc-x-tickmark"/>
              <text x={tx} y={mainY} textAnchor={anchor} className="mc-xaxis-label-main">
                {main}
              </text>
              <text x={tx} y={subY} textAnchor={anchor} className={`mc-xaxis-label-sub${noDate && kind.includes('range-start') ? ' mc-xaxis-label-money' : ''}`}>
                {sub}
              </text>
              {(isLast || kind.includes('milestone') || kind.includes('recovery')) && <line x1={currentLine.x1} y1={subY + 6} x2={currentLine.x2} y2={subY + 6} className="mc-x-current-line"/>}
            </g>
          )
        })}
        </g>
        {period === 'all' && monthTicks.map((tick, index) => {
          const isLast = index === monthTicks.length - 1
          return (
            <g key={`month-${tick.year}-${tick.label}`} className={`mc-month-tick ${isLast ? 'latest' : ''}`}
              data-source-id={tick.p.id || `point-${tick.i}`} data-source-index={tick.i}>
              <line x1={tick.x} y1={plotBottom} x2={tick.x} y2={xAxisY} className="mc-month-tickmark"/>
              <text x={tick.labelX} y={xMainLabelY} textAnchor="middle" className="mc-month-label-main">
                {tick.label}
              </text>
            </g>
          )
        })}
        <g className="mc-distance-axis" aria-label={t('chart_distance_axis')}>
          {distanceTicks.map((tick, index) => <g key={tick.idx}>
            <line x1={tick.x} x2={tick.x} y1={distanceAxisY - 14} y2={distanceAxisY - 9} className="mc-distance-tick"/>
            <text x={tick.x} y={distanceAxisY} textAnchor={index === 0 ? 'start' : index === distanceTicks.length - 1 ? 'end' : 'middle'} className="mc-distance-label">
              <title>{fmtInt(tick.value)} {mttUnit}</title>{compactDistance(tick.value)}
            </text>
          </g>)}
          {distanceTicks.length > 0 && <text x={W - pR} y={distanceAxisY + 17} textAnchor="end" className="mc-distance-caption">{t('chart_distance_axis')} · {mttUnit}</text>}
        </g>
        {tip && (() => {
          const positive = (tip.profit ?? 0) >= 0
          const dotFill = positive ? 'var(--chart-pos)' : 'var(--chart-neg)'
          const tagText = fmtDateShortLang(tip.p.timestamp, lang, hasMultipleYears)
          const tagW = tagText.length * 6.1 + 12
          const tagX = clampNumber(tip.x, pL + tagW / 2, W - pR - tagW / 2)
          return <>
            <line className="mc-hover-guide" x1={tip.x} y1={pT} x2={tip.x} y2={tip.y - 10}/>
            <line className="mc-hover-guide" x1={tip.x} y1={tip.y + 10} x2={tip.x} y2={plotBottom}/>
            <circle className="mc-hover-halo" cx={tip.x} cy={tip.y} r="9.5" style={{ color:dotFill }}/>
            <circle className="mc-hover-dot" cx={tip.x} cy={tip.y} r="4.7" style={{ fill:dotFill }}/>
            <g className="mc-hover-tag">
              <rect x={tagX - tagW / 2} y={plotBottom + 2} width={tagW} height="14" rx="4"/>
              <text x={tagX} y={plotBottom + 12}>{tagText}</text>
            </g>
          </>
        })()}
      </svg>
      <div className="mc-distance-summary" data-testid="marathon-distance">
        <span data-testid="marathon-period-distance">{t('chart_period_distance')}: <b>{fmtInt(visibleDistance)} {mttUnit}</b></span>
        {period !== 'all' && <span data-testid="marathon-total-distance">{t('chart_total_distance')}: <b>{fmtInt(totalDistance)} {mttUnit}</b></span>}
      </div>
      {tip && (() => {
        const pct=tip.x/W*100, right=pct>60
        // A merged dot sums its reports everywhere: room deltas are summed
        // report by report (a report without room data adds nothing), and the
        // MTT line adds the per-report counts like the breakdown rows do.
        const tipReports = tip.sessions?.length ? tip.sessions.map(s => s.p) : [tip.p]
        const roomDeltas = tipReports.some(r => r?.rooms)
          ? CHART_ROOMS.map(r => ({ ...r, v:tipReports.reduce((sum, rp) => rp?.rooms
              ? sum + ((rp.rooms.after?.[r.key] || 0) - (rp.rooms.before?.[r.key] || 0))
              : sum, 0) })).filter(r => r.v !== 0)
          : []
        const tipGrouped = tip.groupCount > 1
        const tipMTTSince = tipGrouped
          ? (tip.sessions || []).reduce((sum, s) => sum + (s.tournaments || 0), 0)
          : (tip.p.tournaments || 0)
        const mobileStyle = touchSheet ? {
          position:'fixed',
          // before the first measurement: the legacy above-the-finger anchor
          ...(sheetPos
            ? { top:sheetPos.top+'px', bottom:'auto', maxHeight:sheetPos.maxHeight+'px' }
            : { bottom:Math.max(90, window.innerHeight - (tip.screenY||0) + 16)+'px', maxHeight:'calc(100vh - 16px)' }),
          overflowY:'auto', overscrollBehavior:'contain',
          left:'12px', right:'12px', maxWidth:'none', width:'auto',
          '--mc-tooltip-x':'0px',
        } : tipPos ? {
          position:'absolute',
          left:tipPos.left+'px',
          top:tipPos.top+'px',
          bottom:'auto',
          right:'auto',
          '--mc-tooltip-x':'0px',
          transformOrigin:tipPos.side === 'left' ? 'right bottom' : 'left bottom',
        } : {
          // before the first measurement (and without a layout engine): the legacy percent anchor
          position:'absolute',
          bottom:(H-tip.y+24)+'px',
          left:`${pct}%`,
          right:'auto',
          '--mc-tooltip-x':right?'calc(-100% + 8px)':'8px',
          transformOrigin:right?'right bottom':'left bottom',
        }
        return (
          <div ref={sheetRef} className={`mc-tooltip ${tipVisible ? 'is-visible' : ''}`} style={{...mobileStyle, position: touchSheet ? 'fixed' : 'absolute', pointerEvents: touchSheet || tip.pinned ? 'auto' : 'none'}}
            data-pinned={tip.pinned ? 'true' : undefined}
            onClick={e => e.stopPropagation()}>
            {/* Pill — всегда в правом верхнем углу тултипа (не для начала периода: это не отчёт) */}
            {!tip.p.synthetic && <div className={`mc-pill ${tip.profit >= 0 ? 'pos' : 'neg'}`} style={{
              position:'absolute', top:12, right:12,
              transform:'none',
            }}>
              {fk(tip.profit)}
            </div>}
            {tip.p.synthetic && <div className="mc-tip-range-start" style={{fontWeight:700,color:'var(--white)',fontSize:13,marginBottom:2}}>{t('tip_range_start')}</div>}
            <div style={{fontWeight:700,color:'var(--white)',fontSize:13,marginBottom:5,paddingRight:tip.p.synthetic ? 0 : 64}}>{fmtDateTimeLang(tip.p.timestamp, lang, hasMultipleYears)}</div>
            {tip.p.synthetic && <div style={{fontSize:10,color:'var(--dim)',marginBottom:6}}>{t('tip_range_start_note')}</div>}
            {/* Compact stat row (hstat-style): BR and the cumulative MTT total —
                the counter readers use to measure streak length in tournaments. */}
            <div style={{display:'flex',gap:14,margin:'1px 0',marginBottom:tipMTTSince?5:roomDeltas.length?8:5}}>
              <div>
                <div style={{fontSize:9,color:'var(--dim)',textTransform:'uppercase',letterSpacing:'.07em',marginBottom:2}}>{t('tip_br')}</div>
                <b style={{fontSize:13,color:'var(--white)',fontFamily:"'Roboto Mono',monospace",fontVariantNumeric:'tabular-nums'}}>{fkAbs(tip.p.br)}</b>
              </div>
              {tip.totalMTT != null && (
                <div style={{borderLeft:'1px solid var(--border)',paddingLeft:14}}>
                  <div style={{fontSize:9,color:'var(--dim)',textTransform:'uppercase',letterSpacing:'.07em',marginBottom:2}}>{t('tip_mtt_total')}</div>
                  <b style={{fontSize:13,color:'var(--white)',fontFamily:"'Roboto Mono',monospace",fontVariantNumeric:'tabular-nums'}}>{fmtInt(tip.totalMTT)}</b>
                </div>
              )}
            </div>
            {!!tipMTTSince && (
              <div style={{fontSize:11,color:'var(--dim)',marginBottom:roomDeltas.length?8:4}}>
                {t(tipGrouped ? 'tip_mtt_in_point' : 'tip_mtt_since')}: <b style={{color:'var(--dim2)'}}>{fmtInt(tipMTTSince)}</b>
              </div>
            )}
            {tip.groupCount > 1 && (
              <div style={{fontSize:10,color:'var(--dim)',marginBottom:6}}>
                {lang === 'ru' ? 'точка объединяет' : lang === 'es' ? 'punto agrupado' : 'merged point'}: <b style={{color:'var(--dim2)'}}>{plBrUpdates(tip.groupCount, lang)}</b>
              </div>
            )}
            {tip.groupCount > 1 && tip.sessions?.length > 0 && (
              <div className="mc-session-breakdown">
                {tip.sessions.map((s, idx) => (
                  <div key={`${s.p.timestamp || idx}-${idx}`} className="mc-session-row">
                    <span className="mc-session-date">{fmtDateShortLang(s.p.timestamp, lang, hasMultipleYears)}</span>
                    <span className={s.profit >= 0 ? 'mc-session-profit pos' : 'mc-session-profit neg'}>{fk(s.profit)}</span>
                    <span className="mc-session-mtt">{s.tournaments ? `${fmtInt(s.tournaments)} ${mttUnit}` : '—'}</span>
                  </div>
                ))}
              </div>
            )}
            {roomDeltas.length>0 && (
              <div style={{display:'flex',flexWrap:'wrap',gap:'4px 12px',marginBottom:8}}>
                {roomDeltas.map(r=>(
                  <span key={r.key} style={{fontSize:11,display:'flex',alignItems:'center',gap:4}}>
                    {r.logo && <img src={r.logo} alt={r.label} loading="lazy" decoding="async" width={16} height={16} style={{width:16,height:16,objectFit:'contain',borderRadius:2}} onError={e=>e.target.style.display='none'}/>}
                    <span style={{color:'var(--dim)'}}>{r.label}:</span>
                    <span className={`tip-stat ${r.v>=0?'pos':'neg'}`}>{fk(r.v)}</span>
                  </span>
                ))}
              </div>
            )}
            {tip.p.text && <div style={{fontSize:11,color:'var(--dim2)',lineHeight:1.6,display:'-webkit-box',WebkitLineClamp:3,WebkitBoxOrient:'vertical',overflow:'hidden'}}>{tip.p.text.substring(0,180)}</div>}
            {/* The only clickable part of the desktop tooltip. Entering it leaves the svg, which closes the tooltip
                130 ms later, so the forum link could never be clicked; the tooltip now stays while the pointer is here. */}
            <div style={{fontSize:10,color:'var(--dim)',marginTop:5,display:'flex',justifyContent:'space-between',alignItems:'center',pointerEvents:'auto'}}
              className="mc-tooltip-actions"
              onMouseEnter={!touchSheet ? () => { clearTimeout(tipCloseTimer.current); setTipVisible(true) } : undefined}
              onMouseLeave={!touchSheet && !tip.pinned ? closeTip : undefined}>
              {touchSheet || tip.pinned
                ? <span style={{cursor:'pointer'}} onClick={closeTip}>{t('close')}</span>
                : <span>{t('tip_pin_hint')}</span>}
              {safeHttpUrl(tip.p.url) && <a href={safeHttpUrl(tip.p.url)} target="_blank" rel="noopener noreferrer"
                onClick={e=>e.stopPropagation()}
                style={{color:'var(--red2)',fontSize:11}}>→ {FORUM_WORD[lang] || 'форум'}</a>}
            </div>
          </div>
        )
      })()}
    </div>
  )
})


// ─── ROOM WIDGET ─────────────────────────────────────────────────────────────
// ─── ACTIVITY CHART ───────────────────────────────────────────────────────────

// A reply can carry a quote with neither an author nor a body ("[QUOTE]|\n[/QUOTE]"): it is no quote to show.
function dropEmptyQuotes(t) {
  return (t||'').replace(/\[QUOTE\]\s*\|?\s*\[\/QUOTE\]/gi, '').trim()
}

function cleanText(t) {
  return (t||'').replace(/\[QUOTE\][\s\S]*?\[\/QUOTE\]/gi,'').replace(/\[.*?\]/g,'').trim()
}

function trimWord(s, n) {
  if (s.length <= n) return s
  const cut = s.slice(0, n)
  const sp = cut.lastIndexOf(' ')
  return (sp > n * 0.6 ? cut.slice(0, sp) : cut).replace(/[.,;:!?—\-–\s]+$/, '') + '…'
}

function makeDayEvents(ps, ignored) {
  const events = []
  // Ignored authors never surface in the day summary (no name, likes or quoted text).
  const sorted = ps.filter(p => !isIgnoredAuthor(ignored, p.author)).sort((a,b) => (a.timestamp||0) - (b.timestamp||0))
  const romeoPosts = sorted.filter(p => ROMEO_RE.test(p.author))
  if (romeoPosts.length) {
    const brPost = romeoPosts.find(p => p.sessionResult != null)
    if (brPost) {
      events.push({ kind:'session', result: brPost.sessionResult, brAfter: brPost.brAfter, post: brPost, image: brPost.images?.[0] })
    } else {
      const rp = romeoPosts[0]
      const s = cleanText(rp.text)
      if (s) events.push({ kind:'romeo', text: trimWord(s, 160), post: rp, image: rp.images?.[0] })
      else events.push({ kind:'romeo-empty', count: romeoPosts.length, post: rp, image: rp.images?.[0] })
    }
  }
  const topOthers = sorted
    .filter(p => !ROMEO_RE.test(p.author) && (p.likes||0) >= 3)
    .sort((a,b) => (b.likes||0) - (a.likes||0))
    .slice(0, 3)
  for (const p of topOthers) {
    const s = cleanText(p.text)
    if (!s && !p.images?.[0]) continue
    events.push({ kind:'reply', author: p.author, likes: p.likes||0, text: s ? trimWord(s, 160) : '', post: p, image: p.images?.[0] })
  }
  return events
}

function DayEventsList({ events, compact, onPostClick, setLightbox, lang = _lang }) {
  if (!events.length) return null
  const romeo = _t('day_romeo')
  const brLbl = _t('day_br_label')
  const handleClick = (e, ev) => {
    if (e.target.closest('.day-event-thumb')) return
    onPostClick?.(ev.post)
  }
  const thumb = (src) => (
    <img src={src} alt="" className="day-event-thumb" loading="lazy" decoding="async"
      role="button" tabIndex={0} aria-label={_t('lightbox_label')}
      onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); e.stopPropagation(); setLightbox?.(src) } }}
      onClick={e => { e.stopPropagation(); setLightbox?.(src) }}/>
  )
  return (
    <div className={compact ? 'day-events day-events-compact' : 'day-events'}>
      {events.map((ev, i) => {
        const clickable = !!ev.post
        const cls = (kind) => `day-event day-event-${kind}${clickable ? ' day-event-clickable' : ''}`
        const onClick = clickable ? (e) => handleClick(e, ev) : undefined
        if (ev.kind === 'session') {
          const positive = ev.result >= 0
          return (
            <div key={i} className={cls('session')} onClick={onClick}>
              <span className="day-event-icon">🎯</span>
              <div className="day-event-body">
                <span className="day-event-author">{romeo}</span>
                <span className="day-event-meta"> {_t('day_reports_session')}</span>
                <span className={'day-event-pill ' + (positive ? 'pos' : 'neg')}>{fmtBR(ev.result)}</span>
                {ev.brAfter != null && <span className="day-event-br">{brLbl} {fmtNum(ev.brAfter)}</span>}
                {ev.image && thumb(ev.image)}
              </div>
            </div>
          )
        }
        if (ev.kind === 'romeo') {
          return (
            <div key={i} className={cls('romeo')} onClick={onClick}>
              <span className="day-event-icon">💬</span>
              <div className="day-event-body">
                <span className="day-event-author">{romeo}</span>
                <span className="day-event-quote">«{ev.text}»</span>
                {ev.image && thumb(ev.image)}
              </div>
            </div>
          )
        }
        if (ev.kind === 'romeo-empty') {
          return (
            <div key={i} className={cls('romeo')} onClick={onClick}>
              <span className="day-event-icon">💬</span>
              <div className="day-event-body">
                <span className="day-event-author">{romeo}</span>
                <span className="day-event-meta"> {_t('day_romeo_write_verb')} {plPosts(ev.count, lang)}</span>
                {ev.image && thumb(ev.image)}
              </div>
            </div>
          )
        }
        return (
          <div key={i} className={cls('reply')} onClick={onClick}>
            <span className="day-event-icon">↳</span>
            <div className="day-event-body">
              <span className="day-event-author">{ev.author}</span>
              <span className="day-event-likes">+{ev.likes} 👍</span>
              {ev.text && <span className="day-event-quote">«{ev.text}»</span>}
              {ev.image && thumb(ev.image)}
            </div>
          </div>
        )
      })}
    </div>
  )
}

function smartSortPosts(ps) {
  if (ps.length < 2) return ps
  const sorted = [...ps].sort((a,b) => (a.timestamp||0) - (b.timestamp||0))
  // "Spark" = earliest post with decent engagement, or the most liked if none
  let sparkIdx = sorted.findIndex(p => (p.likes||0) >= 8)
  if (sparkIdx < 0) {
    let maxL = 0
    sorted.forEach((p,i) => { if ((p.likes||0) > maxL) { maxL = p.likes||0; sparkIdx = i } })
  }
  if (sparkIdx < 0) sparkIdx = 0
  const spark = sorted[sparkIdx]
  const after = sorted.slice(sparkIdx + 1).sort((a,b) => (b.likes||0) - (a.likes||0))
  const before = sorted.slice(0, sparkIdx).sort((a,b) => (b.likes||0) - (a.likes||0))
  return [spark, ...after, ...before]
}

const ActivityChart = memo(function ActivityChart({ posts, favorites, ignored, onFav, onIgnore, onUnignore, setLightbox,
                         minLikes, minRating, search, onPostClick, lang, t }) {
  const [tip,          setTip]          = useState(null)
  const [tipStyle,     setTipStyle]     = useState(null)
  const [selectedDate, setSelectedDate] = useState(null)
  const [period,       setPeriod]       = useState('month')
  const isMobile = useIsMobile()
  const tipHideTimer = useRef(null)
  const tipShowTimer = useRef(null)
  const tipLocked    = useRef(false)
  const tipRef       = useRef(null)
  const closeTip = useCallback(() => {
    clearTimeout(tipHideTimer.current)
    clearTimeout(tipShowTimer.current)
    setTip(null)
    setTipStyle(null)
    tipLocked.current = false
  }, [])
  const { announceOpen: announceHoverPopupOpen } = useExclusiveHoverPopup(closeTip)
  const scheduleTipHide = () => {
    clearTimeout(tipHideTimer.current)
    tipHideTimer.current = setTimeout(closeTip, 200)
  }
  const cancelTipHide = () => clearTimeout(tipHideTimer.current)
  const requestTip = (t) => {
    if (tipLocked.current) return
    cancelTipHide()
    clearTimeout(tipShowTimer.current)
    tipShowTimer.current = setTimeout(() => {
      announceHoverPopupOpen()
      setTip(t)
    }, 90)
  }
  useEffect(() => () => {
    clearTimeout(tipHideTimer.current)
    clearTimeout(tipShowTimer.current)
  }, [])

  const PERIOD_DAYS = { week: 7, month: 30, all: null }
  const PERIOD_LABELS = { week: t('period_week'), month: t('period_month'), all: t('period_all_marathon') }

  const globalAuthorCounts = useMemo(() => buildGlobalAuthorCounts(posts), [posts])
  const byDate = useMemo(() => {
    const out = {}
    posts.forEach(p => {
      if (!p.timestamp) return
      const k = warsawDayKey(p.timestamp)
      if (!k) return
      if (!out[k]) out[k] = { count:0, posts:[] }
      out[k].count++
      out[k].posts.push(p)
    })
    return out
  }, [posts])

  const selected = useMemo(
    () => (selectedDate && byDate[selectedDate] ? { date: selectedDate, posts: byDate[selectedDate].posts } : null),
    [selectedDate, byDate]
  )
  const searchNeedle = useMemo(() => (search || '').trim().toLowerCase(), [search])

  // Warsaw calendar days ending today: a day without posts stays on the axis as
  // an empty bar instead of vanishing (the window used to be "last N days with posts").
  const data = useMemo(
    () => buildActivityWindow(byDate, period, Date.now() / 1000),
    [byDate, period])
  const showYear = data.length > 0 && data[0][0].slice(0, 4) !== data.at(-1)[0].slice(0, 4)
  const fmtDay = (key) => fmtDateShortLang(dayKeyTimestamp(key), lang, showYear)

  // Lazy tooltip payload cache per date — computed only when a bar is hovered
  // on desktop (0 work on initial mount and mobile), cached per data/ignored key.
  const dayMetaCache = useMemo(() => new Map(), [data, globalAuthorCounts, ignored])
  const getDayMeta = (date, dp) => {
    let cached = dayMetaCache.get(date)
    if (!cached) {
      let romeoCount = 0
      for (let i = 0; i < dp.length; i++) {
        if (ROMEO_RE.test(dp[i].author)) romeoCount++
      }
      cached = {
        events: makeDayEvents(dp, ignored),
        topAuthors: pickTopAuthors(dp, globalAuthorCounts, ignored).slice(0, 3),
        romeoCount,
      }
      dayMetaCache.set(date, cached)
    }
    return cached
  }

  useLayoutEffect(() => {
    if (!tip || selected || !tip.anchorRect || !tipRef.current) {
      setTipStyle(null)
      return undefined
    }

    const place = () => {
      if (!tipRef.current) return
      setTipStyle(computeFixedPopupLayout({
        anchorRect: tip.anchorRect,
        panelRect: tipRef.current.getBoundingClientRect(),
        preferredWidth: 380,
        minWidth: 280,
        gap: 12,
        edge: 8,
        vertical: 'center',
      }))
    }
    place()
    // The first pass measures a card whose lazy thumbnails are still 0px tall
    // (and at the provisional width); place again once they load.
    return watchPopupContentLoad(tipRef.current, place)
  }, [tip, selected, tipStyle?.width])

  useEffect(() => {
    if (!tip || selected) return undefined

    const closeOnViewportChange = (e) => {
      if (e?.type === 'scroll' && tipRef.current?.contains(e.target)) return
      closeTip()
    }
    window.addEventListener('resize', closeOnViewportChange)
    window.addEventListener('scroll', closeOnViewportChange, true)
    return () => {
      window.removeEventListener('resize', closeOnViewportChange)
      window.removeEventListener('scroll', closeOnViewportChange, true)
    }
  }, [tip, selected, closeTip])

  const scrollRef = useRef(null)
  useEffect(() => {
    if (isMobile && scrollRef.current) {
      scrollRef.current.scrollLeft = scrollRef.current.scrollWidth
    }
  }, [isMobile, data.length])

  const svgRef = useRef(null)
  if (!data.length) return null
  const max = Math.max(...data.map(d=>d[1].count), 1)
  const noPostsLabel = t('activity_no_posts')

  // ── MOBILE: горизонтальный скролл, последние 7 дней видны сразу ─────────────
  if (isMobile) {
    const BAR_W = 36
    const BAR_MAX_H = 80

    return (
      <div className="chart-wrap">
        <div className="section-head" style={{marginBottom:8,flexWrap:'wrap',gap:8}}>
          <h2 className="section-title">{t('chart_activity')}</h2>
          <span className="section-count">{plDays(data.length, lang)}</span>
          <div style={{display:'flex',gap:4,marginLeft:'auto'}}>
            {Object.keys(PERIOD_DAYS).map(k => (
              <button type="button" key={k} onClick={()=>setPeriod(k)} aria-pressed={period===k}
                className={'ac-period ac-period-mobile'+(period===k?' active':'')}>
                {PERIOD_LABELS[k]}
              </button>
            ))}
          </div>
          {selected && (
            <button onClick={()=>setSelectedDate(null)}
              style={{background:'none',border:'none',color:'var(--dim)',fontSize:13,cursor:'pointer',fontFamily:'inherit'}}>
              ✕ {t('close')}
            </button>
          )}
        </div>

        {/* Горизонтальный скролл — скроллится к правому краю (последние дни) */}
        <div ref={scrollRef} style={{overflowX:'auto',WebkitOverflowScrolling:'touch',paddingBottom:4}}>
          <div style={{display:'flex',gap:6,alignItems:'flex-end',minWidth:'max-content',padding:'4px 8px 0'}}>
            {data.map(([date, {count, posts:dp}]) => {
              const isEmpty = count === 0
              const bh = isEmpty ? 0 : Math.max(6, Math.round((count/max)*BAR_MAX_H))
              const isSelected = selected?.date === date
              if (isEmpty) {
                return (
                  <div key={date} className="activity-mobile-gap" style={{display:'flex',flexDirection:'column',alignItems:'center',gap:4,minWidth:BAR_W}}
                    role="img" aria-label={`${date}: ${noPostsLabel}`} title={`${fmtDay(date)}: ${noPostsLabel}`}>
                    <span style={{fontSize:10,color:'var(--dim)',fontFamily:"'Roboto Mono',monospace"}}>0</span>
                    <div className="activity-mobile-bar empty" style={{width:BAR_W-6, height:0}}/>
                    <span className="activity-mobile-date" style={{color:'var(--dim)'}}>{fmtDay(date)}</span>
                  </div>
                )
              }
              return (
                <div key={date} style={{display:'flex',flexDirection:'column',alignItems:'center',gap:4,cursor:'pointer',minWidth:BAR_W}}
                  role="button" tabIndex={0} aria-pressed={isSelected} aria-label={`${date}: ${count}`}
                  onKeyDown={e=>{
                    if (e.key !== 'Enter' && e.key !== ' ') return
                    e.preventDefault()
                    setSelectedDate(prev => prev === date ? null : date)
                  }}
                  onClick={()=>setSelectedDate(prev => prev === date ? null : date)}>
                  {/* Число постов над баром */}
                  <span style={{fontSize:10,color:isSelected?'var(--white)':'var(--dim)',fontFamily:"'Roboto Mono',monospace",fontWeight:isSelected?700:400}}>
                    {count}
                  </span>
                  <div className={'activity-mobile-bar'+(isSelected?' active':'')}
                    style={{width:BAR_W-6, height:bh}}/>
                  {/* Дата под баром */}
                  <span className="activity-mobile-date" style={{color:isSelected?'var(--text)':'var(--dim)'}}>
                    {fmtDay(date)}
                  </span>
                </div>
              )
            })}
          </div>
        </div>
        <div style={{fontSize:11,color:'var(--dim)',textAlign:'center',padding:'4px 0 6px'}}>{t('mobile_scroll_hint')}</div>

        {/* Selected day posts */}
        {selected && (() => {
          const events = makeDayEvents(selected.posts, ignored)
          let dayPosts = smartSortPosts([...selected.posts]
            .filter(p => !minLikes  || (p.likes||0)  >= minLikes)
            .filter(p => !minRating || (p.rating||0) >= minRating)
            .filter(p => !searchNeedle || p.text?.toLowerCase().includes(searchNeedle)))
          return (
            <div style={{marginTop:8}}>
              <div style={{fontSize:11,fontWeight:700,color:'var(--dim2)',textTransform:'uppercase',letterSpacing:'.1em',marginBottom:6}}>
                📅 {fmtDay(selected.date)} — {plPosts(selected.posts.length, lang)}
              </div>
              {events.length > 0 && <div style={{marginBottom:10}}><DayEventsList events={events} setLightbox={setLightbox} onPostClick={onPostClick} lang={lang}/></div>}
              {dayPosts.length === 0
                ? <div className="empty-state">{t('empty_no_posts_day')}</div>
                : dayPosts.map(p => (
                  <PostCard key={p.id||p.url} p={p} lang={lang}
                    favorites={favorites||new Set()} ignored={ignored||new Set()}
                    onFav={onFav||(() =>{})} onIgnore={onIgnore||(() =>{})} onUnignore={onUnignore||(() =>{})}
                    setLightbox={setLightbox||(() =>{})}/>
                ))
              }
            </div>
          )
        })()}
      </div>
    )
  }

  // ── DESKTOP: SVG bar chart ─────────────────────────────────────────────────
  const W=600, H=70
  // Keep gaps proportional on long timelines so every bar retains positive width.
  const pad = Math.min(3, (W / data.length) * .3)
  const bw   = (W - pad * (data.length - 1)) / data.length
  const labelEdge = 40
  // "30 окт" ~ 29 user units at 9px; with a short year ("30 окт 27") ~ 41
  const labelWidth = showYear ? 44 : 32
  const labelGap = 8
  const maxLabels = 9
  const pitch = bw + pad
  const densityStep = data.length > 1
    ? Math.max(1, Math.ceil((data.length - 1) / (maxLabels - 1)))
    : 1
  const widthStep = Math.max(1, Math.ceil((labelWidth + labelGap) / pitch))
  const step = Math.max(densityStep, widthStep)
  const labelCandidates = []
  for (let i = 0; i < data.length; i += step) labelCandidates.push(i)
  const lastIndex = data.length - 1
  if (labelCandidates.at(-1) !== lastIndex) labelCandidates.push(lastIndex)

  const labelBounds = i => {
    const x = i * pitch + bw / 2
    const anchor = x < labelEdge ? 'start' : x > W - labelEdge ? 'end' : 'middle'
    const left = anchor === 'start' ? x : anchor === 'end' ? x - labelWidth : x - labelWidth / 2
    const right = anchor === 'start' ? x + labelWidth : anchor === 'end' ? x : x + labelWidth / 2
    return { i, left, right }
  }
  const packedLabels = []
  for (const i of labelCandidates) {
    const next = labelBounds(i)
    if (i === lastIndex) {
      while (packedLabels.length && next.left < packedLabels.at(-1).right + labelGap) packedLabels.pop()
      packedLabels.push(next)
      continue
    }
    const previous = packedLabels.at(-1)
    if (!previous || next.left >= previous.right + labelGap) packedLabels.push(next)
  }
  const labelSet = new Set(packedLabels.map(label => label.i))

  return (
    <div className="chart-wrap">
      <div className="section-head" style={{marginBottom:8,gap:10}}>
        <h2 className="section-title">{t('chart_activity')}</h2>
        <span className="section-count">{period==='all' ? `${t('chart_whole_marathon')} · ${plDays(data.length, lang)}` : `${t('chart_last_period')} ${plDays(data.length, lang)}`}</span>
        <div style={{display:'flex',gap:4,marginLeft:'auto'}}>
          {Object.keys(PERIOD_DAYS).map(k => (
            <button type="button" key={k} onClick={()=>setPeriod(k)} aria-pressed={period===k}
              className={'ac-period'+(period===k?' active':'')}>
              {PERIOD_LABELS[k]}
            </button>
          ))}
          {selected && (
            <button onClick={()=>setSelectedDate(null)}
              style={{background:'none',border:'none',color:'var(--dim)',fontSize:11,cursor:'pointer',fontFamily:'inherit',marginLeft:4}}>
              ✕ {t('close')}
            </button>
          )}
        </div>
      </div>
      <svg ref={svgRef} className="chart-svg" viewBox={`0 0 ${W} ${H+22}`} onMouseLeave={scheduleTipHide}>
        <line className="activity-baseline" x1={0} x2={W} y1={H} y2={H}/>
        {data.map(([date, {count, posts:dp}], i) => {
          const x  = i * (bw + pad)
          const isEmpty = count === 0
          const bh = isEmpty ? 0 : Math.max(3, (count / max) * H)
          const isSelected = selected?.date === date
          const labelX = x + bw / 2
          const labelAnchor = labelX < labelEdge ? 'start' : labelX > W - labelEdge ? 'end' : 'middle'
          if (isEmpty) {
            // quiet day: stays on the axis as an empty bar, no tooltip, not selectable
            return (
              <g key={date} className="activity-gap" role="img" aria-label={`${date}: ${noPostsLabel}`}>
                <title>{`${fmtDay(date)}: ${noPostsLabel}`}</title>
                <rect x={x} y={H} width={bw} height={0} className="activity-bar-rect empty"/>
                {labelSet.has(i) && (
                  <text x={labelX} y={H+16} textAnchor={labelAnchor} style={{textAnchor:labelAnchor}} className="chart-label">
                    {fmtDay(date)}
                  </text>
                )}
              </g>
            )
          }
          return (
            <g key={date} className="activity-bar" style={{cursor:'pointer'}}
              role="button" tabIndex={0} aria-pressed={isSelected}
              aria-label={`${date}: ${count}`}
              onKeyDown={(e)=>{
                if (e.key !== 'Enter' && e.key !== ' ') return
                e.preventDefault()
                closeTip()
                setSelectedDate(prev => prev === date ? null : date)
              }}
              onMouseEnter={(e)=>{
                const rect = e.currentTarget.getBoundingClientRect()
                requestTip({
                  date,
                  count,
                  posts: dp,
                  x: x + bw / 2,
                  anchorRect: {
                    left: rect.left,
                    right: rect.right,
                    top: rect.top,
                    bottom: rect.bottom,
                    width: rect.width,
                    height: rect.height,
                  },
                })
              }}
              onClick={()=>{
                closeTip()
                setSelectedDate(prev => prev === date ? null : date)
              }}>
              <rect x={x} y={H-bh} width={bw} height={bh} rx={2}
                className={isSelected ? 'activity-bar-rect active' : 'activity-bar-rect'}/>
              {labelSet.has(i) && (
                <text x={labelX} y={H+16}
                  textAnchor={labelAnchor}
                  style={{textAnchor:labelAnchor}}
                  className="chart-label">
                  {fmtDay(date)}
                </text>
              )}
            </g>
          )
        })}
      </svg>

      {/* HOVER TOOLTIP */}
      {tip && !selected && (() => {
        const m = getDayMeta(tip.date, tip.posts || [])
        const topAuthors = m.topAuthors
        const romeoCount = m.romeoCount
        return (
          <div ref={tipRef} className="chart-tooltip"
            onMouseEnter={()=>{ cancelTipHide(); tipLocked.current = true }}
            onMouseLeave={()=>{ tipLocked.current = false; scheduleTipHide() }}
            style={{
              position:'fixed',
              left: tipStyle?.left ?? 0,
              top: tipStyle?.top ?? 0,
              pointerEvents:'auto',
              width: tipStyle?.width ?? 380,
              // unconstrained until placed: `vh` is scaled by the #root zoom, so a
              // vh-based first pass would measure a differently capped card
              maxHeight: tipStyle?.maxHeight ?? 'none',
              maxWidth:'calc(100vw - 16px)',
              minWidth:280,
              overflowY:'auto',
              visibility: tipStyle ? 'visible' : 'hidden',
              transformOrigin: tipStyle?.transformOrigin ?? 'left top',
            }}>
            <div style={{fontWeight:700,color:'var(--white)',fontSize:12,marginBottom:4}}>📅 {fmtDay(tip.date)}</div>
            <div style={{fontSize:11,color:'var(--dim)',marginBottom:8}}>
              {plPosts(tip.count, lang)}
              {romeoCount ? ` · ${t('day_romeo')}: ${romeoCount}` : ''}
            </div>
            {topAuthors.length > 0 && (
              <div style={{marginBottom:8}}>
                <div style={{fontSize:9,color:'var(--dim)',textTransform:'uppercase',letterSpacing:'.08em',marginBottom:4}}>{t('ac_auth_label')}</div>
                {topAuthors.map(a => (
                  <div key={a.name} style={{fontSize:11,color:'var(--dim2)',display:'flex',justifyContent:'space-between',gap:8,lineHeight:1.6}}>
                    <span style={{color:'var(--text)'}}>{a.name}</span>
                    <span style={{fontSize:10,fontFamily:"'Roboto Mono',monospace",display:'inline-flex',alignItems:'center',gap:6}}>
                      {a.bestLikes > 0 && <span className="ac-likes">+{a.bestLikes} 👍</span>}
                      <span className="ac-rating" style={{display:'inline-flex',alignItems:'center',gap:2}}>
                        <svg viewBox="0 0 12 10" style={{width:9,height:8,fill:'currentColor',flexShrink:0}}>
                          <rect x="0" y="6" width="2.5" height="4"/>
                          <rect x="3.2" y="3" width="2.5" height="7"/>
                          <rect x="6.4" y="1" width="2.5" height="9"/>
                          <rect x="9.6" y="0" width="2.5" height="10"/>
                        </svg>
                        {fmtInt(a.rating)}
                      </span>
                    </span>
                  </div>
                ))}
              </div>
            )}
            <div style={{borderTop:'1px solid var(--border)',paddingTop:6,marginTop:2}}>
              <DayEventsList events={m.events} compact lang={lang}
                setLightbox={(src)=>{ setLightbox?.(src); closeTip() }}
                onPostClick={(p)=>{ closeTip(); onPostClick?.(p) }}/>
            </div>
          </div>
        )
      })()}

      {/* EXPANDED DAY VIEW */}
      {selected && (() => {
        const events = makeDayEvents(selected.posts, ignored)
        let dayPosts = [...selected.posts]
          .filter(p => !minLikes  || (p.likes||0)  >= minLikes)
          .filter(p => !minRating || (p.rating||0) >= minRating)
          .filter(p => !searchNeedle || p.text?.toLowerCase().includes(searchNeedle))
        dayPosts = smartSortPosts(dayPosts)
        return (
          <div style={{marginTop:12}}>
            <div style={{fontSize:11,fontWeight:700,color:'var(--dim2)',textTransform:'uppercase',letterSpacing:'.1em',marginBottom:8}}>
              📅 {fmtDay(selected.date)} — {plPosts(selected.posts.length, lang)}
            </div>
            {events.length > 0 && <div style={{marginBottom:12}}><DayEventsList events={events} setLightbox={setLightbox} onPostClick={onPostClick} lang={lang}/></div>}
            <div style={{marginTop:4}}>
              {dayPosts.length === 0
                ? <div className="empty-state">{t('empty_no_posts_topic')}</div>
                : dayPosts.map((p,i) => (
                  <PostCard key={p.id||p.url} p={p} lang={lang}
                    favorites={favorites||new Set()} ignored={ignored||new Set()}
                    onFav={onFav||(() =>{})} onIgnore={onIgnore||(() =>{})} onUnignore={onUnignore||(() =>{})}
                    setLightbox={setLightbox||(() =>{})}/>
                ))
              }
            </div>
          </div>
        )
      })()}
    </div>
  )
})


// ─── FILTER BAR ──────────────────────────────────────────────────────────────
const ROMEO_AVATAR = '/favicon.png'
const EMPTY_POSTS = []
const GT_DEFAULT_AVATAR = 'https://forum.gipsyteam.com/img/imguser.png'
const avatarError = e => {
  const img = e.currentTarget
  if (img.dataset.fallbackApplied !== '1') {
    img.dataset.fallbackApplied = '1'
    img.src = GT_DEFAULT_AVATAR
    return
  }
  img.closest('[data-avatar-initial]')?.classList.add('avatar-failed')
  img.style.display = 'none'
}

// Smooth scrolling honors prefers-reduced-motion (rAF-driven scrolls can't be
// caught by the CSS media query alone).
const scrollBehavior = () =>
  (typeof window !== 'undefined' && typeof window.matchMedia === 'function'
    && window.matchMedia('(prefers-reduced-motion: reduce)').matches) ? 'auto' : 'smooth'

// Every in-page jump (to a feed post, to the first new post, to the filter bar
// on a page change) ends the same way: target's top edge just under the pinned
// header stack. The offset is not computed here: .jump-target / .filter-bar carry
// a scroll-margin-top built from --sticky-stack-h in app.css, so it is the real
// stack at every width, #root zoom and orientation, and the browser does the math.
function scrollToJumpTarget(el) {
  el.scrollIntoView({ behavior: scrollBehavior(), block: 'start' })
  settleOnJumpTarget(el)
}

// A smooth scroll is only a request. WebKit drops one that is in flight when the
// page height changes under it, and a jump that swaps the feed page does that on
// its own: the new cards' lazy images and avatars load while it runs, so it could
// stop hundreds of px short with the post left above the viewport (Playwright
// WebKit, about 1 jump in 12, on the same page too). So once the page has held
// still, ask for the same place again, instantly: a no-op when the jump landed, the
// missing stretch when it did not. It repeats a few times because that snap can
// bring more lazy images into range. The reader's own wheel / touch / key / pointer
// input, a newer jump, or the target leaving the DOM ends it at once.
const SETTLE_QUIET_FRAMES = 6
const SETTLE_MIN_MS = 250
const SETTLE_MAX_MS = 5000
const SETTLE_MAX_SNAPS = 4
const SETTLE_CANCEL_EVENTS = ['wheel', 'touchstart', 'pointerdown', 'keydown']
let cancelSettle = null

function snapToJumpTarget(el) {
  try { el.scrollIntoView({ behavior: 'instant', block: 'start' }) }
  catch { el.scrollIntoView({ block: 'start' }) } // engines that predate 'instant'
}

function settleOnJumpTarget(el) {
  if (typeof window === 'undefined' || typeof window.requestAnimationFrame !== 'function') return
  cancelSettle?.()
  let done = false
  let still = 0
  let snaps = 0
  let seen = ''
  const t0 = performance.now()
  const finish = () => {
    if (done) return
    done = true
    SETTLE_CANCEL_EVENTS.forEach(ev => window.removeEventListener(ev, finish))
    if (cancelSettle === finish) cancelSettle = null
  }
  cancelSettle = finish
  SETTLE_CANCEL_EVENTS.forEach(ev => window.addEventListener(ev, finish, { passive: true }))
  const tick = () => {
    if (done) return
    if (!el.isConnected || performance.now() - t0 > SETTLE_MAX_MS) return finish()
    // "holding still" = neither the scroll offset nor the page height moved
    const now = `${window.scrollY}|${document.documentElement.scrollHeight}`
    still = now === seen ? still + 1 : 0
    seen = now
    if (still < SETTLE_QUIET_FRAMES || performance.now() - t0 < SETTLE_MIN_MS) {
      requestAnimationFrame(tick)
      return
    }
    const before = window.scrollY
    snapToJumpTarget(el)
    if (Math.abs(window.scrollY - before) <= 1 || ++snaps >= SETTLE_MAX_SNAPS) return finish()
    still = 0
    seen = ''
    requestAnimationFrame(tick)
  }
  requestAnimationFrame(tick)
}

// WebKit's select() can cancel even an already-started native smooth focus
// scroll. Select first; then, only if the input is not fully visible below the
// pinned stack, bring it into view. A visible input is never moved (a mouse click
// on a field 0-12px under the stack used to nudge the page by up to 12px). Keyboard
// focus keeps its default margin from app.css (suppressed only during a pointer press).
function pinnedStackBottom() {
  let bottom = 0
  for (const sel of ['.topbar', '.marathon-progress']) {
    const el = document.querySelector(sel)
    if (!el) continue
    const pos = getComputedStyle(el).position
    if (pos === 'sticky' || pos === 'fixed') bottom = Math.max(bottom, el.getBoundingClientRect().bottom)
  }
  return bottom
}
function selectFilterOnFocus(event) {
  const input = event.currentTarget
  requestAnimationFrame(() => {
    if (document.activeElement !== input) return
    input.select()
    const r = input.getBoundingClientRect()
    const stackBottom = pinnedStackBottom()
    if (r.top < stackBottom - 1) window.scrollBy({ top: r.top - stackBottom - 12, behavior: 'instant' })
    else if (r.bottom > window.innerHeight) input.scrollIntoView({ behavior: 'instant', block: 'nearest' })
  })
}

function FilterBar({ sortBy, setSortBy, search, setSearch, showSearch, setShowSearch,
                     romeoOnly, setRomeoOnly, minLikes, setMinLikes,
                     minRating, setMinRating, count, countPending=false, showSort=true, t, lang }) {
  const tr = t || (k => k)
  const ruControls = !lang || lang === 'ru'
  const hasFilters = (ruControls && (romeoOnly || minLikes !== 3 || minRating !== 0)) || search
  return (
    <div className="filter-bar" role="search" aria-label={tr('filter_bar_label')}>
      {showSort && (
        <label className="filter-field filter-sort" htmlFor="feed-sort">
          <span>{tr('filter_sort_label')}</span>
          <select id="feed-sort" className="feed-select" value={sortBy} onChange={e=>setSortBy(e.target.value)}>
            <option value="date_asc">{tr('sort_date_asc')}</option>
            <option value="date_desc">{tr('sort_date_desc')}</option>
            <option value="likes">{tr('sort_likes')}</option>
          </select>
        </label>
      )}
      {ruControls && (
      <button type="button" className={`filter-pill filter-romeo ${romeoOnly?'on':'off'}`}
        onClick={()=>setRomeoOnly(s=>!s)} title={tr('filter_romeo_title')} aria-pressed={romeoOnly}>
        <img src={ROMEO_AVATAR} alt="" decoding="async" width={18} height={18} onError={e=>e.target.style.display='none'} />
        {tr('day_romeo')}
      </button>
      )}
      {ruControls && (
      <label className="filter-field" htmlFor="filter-min-likes" title={tr('filter_min_likes')}>
        <span>{tr('filter_likes_from')}</span>
        <input id="filter-min-likes" className="filter-num" type="number" min="0" value={minLikes}
          title={tr('filter_min_likes')}
          onChange={e=>setMinLikes(+e.target.value||0)} onFocus={selectFilterOnFocus}/>
      </label>
      )}
      {ruControls && (
      <label className="filter-field" htmlFor="filter-min-reputation" title={tr('filter_min_rep')}>
        <span>{tr('filter_reputation_from')}</span>
        <input id="filter-min-reputation" className="filter-num" type="number" min="0" step="100" value={minRating}
          title={tr('filter_min_rep')}
          onChange={e=>setMinRating(+e.target.value||0)} onFocus={selectFilterOnFocus}/>
      </label>
      )}
      <button type="button" className={`filter-pill filter-search-toggle ${showSearch?'on':'off'}`}
        onClick={()=>setShowSearch(s=>!s)} title={tr('filter_search_title')}
        aria-expanded={showSearch} aria-controls={showSearch ? 'feed-search' : undefined}>
        <span aria-hidden="true">🔍</span>
        <span>{tr('filter_search_action')}</span>
      </button>
      {showSearch && (
        <input id="feed-search" className="feed-search" placeholder={tr('filter_search_placeholder')}
          aria-label={tr('filter_search_title')} value={search} onChange={e=>setSearch(e.target.value)} autoFocus/>
      )}
      {hasFilters && (
        <button type="button" className="filter-pill filter-reset off" title={tr('filter_reset')} onClick={()=>{
          setRomeoOnly(false); setMinLikes(3); setMinRating(0); setSearch(''); setShowSearch(false);
        }}>{tr('filter_reset_short')}</button>
      )}
      <output className="filter-active-count" aria-live="polite">{countPending ? tr('archive_loading') : plFeedPosts(count, lang || 'ru')}</output>
    </div>
  )
}

function SettingsPanel({ theme, setTheme, lang, setLang, sortBy, setSortBy,
                         ignored, removeIgnore, ignoreInput, setIgnoreInput, addIgnore, t }) {
  return (
    <section className="settings-page" aria-labelledby="settings-heading">
      <div className="settings-heading">
        <h2 id="settings-heading">{t('tab_settings')}</h2>
        <p>{t('settings_intro')}</p>
      </div>

      <div className="settings-grid">
        <section className="sblock settings-card" aria-labelledby="settings-appearance-heading">
          <h3 className="sblock-title" id="settings-appearance-heading">◐ {t('settings_appearance')}</h3>
          <div className="settings-card-body">
            <div className="settings-row">
              <span className="settings-label">{t('settings_theme')}</span>
              <div className="settings-choice-group" role="group" aria-label={t('settings_theme')}>
                <button type="button" className={theme==='dark'?'active':''}
                  aria-pressed={theme==='dark'} onClick={()=>setTheme('dark')}>{t('theme_dark')}</button>
                <button type="button" className={theme==='light'?'active':''}
                  aria-pressed={theme==='light'} onClick={()=>setTheme('light')}>{t('theme_light')}</button>
              </div>
            </div>
            <div className="settings-row">
              <span className="settings-label">{t('settings_language')}</span>
              <div className="settings-choice-group" role="group" aria-label={t('settings_language')}>
                {['ru','en','es'].map(code => (
                  <button type="button" key={code} className={lang===code?'active':''}
                    aria-pressed={lang===code} onClick={()=>setLang(code)}>{code.toUpperCase()}</button>
                ))}
              </div>
            </div>
          </div>
        </section>

        <section className="sblock settings-card" aria-labelledby="settings-feed-heading">
          <h3 className="sblock-title" id="settings-feed-heading">☷ {t('settings_feed')}</h3>
          <div className="settings-card-body">
            <label className="settings-row" htmlFor="settings-feed-sort">
              <span className="settings-label">{t('settings_sort')}</span>
              <select id="settings-feed-sort" className="settings-select" value={sortBy}
                onChange={e=>setSortBy(e.target.value)}>
                <option value="date_desc">{t('sort_date_desc')}</option>
                <option value="date_asc">{t('sort_date_asc')}</option>
                <option value="likes">{t('sort_likes')}</option>
              </select>
            </label>
          </div>
        </section>

        <section className="sblock settings-card settings-ignored" aria-labelledby="settings-ignored-heading">
          <h3 className="sblock-title" id="settings-ignored-heading">🚫 {t('settings_ignored_authors')}</h3>
          {ignored.size===0
            ? <div className="ignore-empty">{t('settings_ignored_empty')}</div>
            : <div className="ignore-list">
                {[...ignored].map(name=>(
                  <div key={name} className="ignore-item">
                    <span>{name}</span>
                    <button type="button" className="ignore-remove" onClick={()=>removeIgnore(name)}
                      aria-label={`${t('settings_remove_author')}: ${name}`}>✕</button>
                  </div>
                ))}
              </div>
          }
          <div className="ignore-add">
            <label className="sr-only" htmlFor="ignore-author-input">{t('settings_add_author_label')}</label>
            <input id="ignore-author-input" className="ignore-input" placeholder={t('settings_add_author')}
              value={ignoreInput} onChange={e=>setIgnoreInput(e.target.value)}
              onKeyDown={e=>e.key==='Enter'&&addIgnore(ignoreInput)}/>
            <button type="button" className="btn-sm" disabled={!ignoreInput.trim()}
              onClick={()=>addIgnore(ignoreInput)}>{t('settings_add_btn')}</button>
          </div>
        </section>

        <section className="sblock settings-card settings-links" aria-labelledby="settings-links-heading">
          <h3 className="sblock-title" id="settings-links-heading">↗ {t('settings_links')}</h3>
          <div className="settings-links-list">
            <a href="https://forum.gipsyteam.ru/index.php?viewtopic=181676" target="_blank" rel="noreferrer">{t('settings_forum_thread')}</a>
            <a href="https://github.com/loremcdmx/romeoprotracker" target="_blank" rel="noreferrer">{t('settings_source')}</a>
          </div>
        </section>
      </div>
    </section>
  )
}

// ─── POST TEXT RENDERER ──────────────────────────────────────────────────────
function CollapsibleQuote({ author, date, body }) {
  const [open, setOpen] = useState(false)
  return (
    <div style={{borderLeft:'3px solid var(--border-quote)',background:'var(--bg-quote)',borderRadius:'0 4px 4px 0',padding:'6px 10px',margin:'2px 0 8px'}}>
      <div style={{fontSize:10,color:'var(--dim)',fontWeight:600,marginBottom:open?4:0,letterSpacing:'.04em',display:'flex',alignItems:'center',gap:6,cursor:'pointer'}}
        onClick={()=>setOpen(o=>!o)}>
        <span>↩ {author}{date ? ' · ' + date : ''}</span>
        <span style={{color:'var(--dim)',fontSize:9,opacity:.6}}>{open ? '▲' : `▼ ${_t('filter_show')}`}</span>
      </div>
      {open && (
        <div style={{color:'var(--text-quote)',fontSize:12,lineHeight:1.6,marginTop:4}}>
          {body
            ? body.replace(/\n{2,}/g,'\n').split('\n').filter(p=>/[^\s\u00a0]/.test(p)).map((p,j,arr)=>(
                <span key={j} style={{display:'block',marginBottom:j<arr.length-1?4:0}}>{p}</span>
              ))
            : <span style={{fontStyle:'italic',color:'var(--dim)'}}>↩ {_t('media_fallback')}</span>
          }
        </div>
      )}
    </div>
  )
}

function renderPostText(text, collapseQuotes=false) {
  if (!text) return null

  const parts = []
  // [VIDEO] markers are rendered as actual iframes by PostCard separately; strip
  // them from the body text so they don't appear as literal `[VIDEO]` strings.
  let remaining = autoCloseQuotes(text.trim()).replace(/\[VIDEO\]/g, '').replace(/\n{3,}/g, '\n\n').trim()
  if (!remaining) return null

  while (remaining.length > 0) {
    // Формат из нового скрапера: [QUOTE]Автор|Автор @ дата\nтело цитаты[/QUOTE]ответ
    const qs = remaining.indexOf('[QUOTE]')
    const qe = qs !== -1 ? remaining.indexOf('[/QUOTE]', qs + 7) : -1

    if (qs !== -1 && qe > qs) {
      // Текст до цитаты
      if (qs > 0) {
        const before = remaining.slice(0, qs).trim()
        if (before) parts.push({ type:'text', text: before })
      }

      const inner = remaining.slice(qs + 7, qe)
      const nlIdx = inner.indexOf('\n')
      const header = nlIdx !== -1 ? inner.slice(0, nlIdx).trim() : ''
      const body   = nlIdx !== -1 ? inner.slice(nlIdx + 1).trim() : inner.trim()

      // header: "chup|chup @ 05.04.26" — берём часть до | как имя, после — дата
      const pipeIdx = header.indexOf('|')
      const author = pipeIdx !== -1 ? header.slice(0, pipeIdx).trim() : header.split('@')[0].trim()
      const dateStr = pipeIdx !== -1
        ? header.slice(pipeIdx + 1).replace(new RegExp('^' + author.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\s*@\\s*'), '').trim()
        : (header.split('@')[1] || '').trim()

      // Пропускаем мусорные пустые цитаты (пустое тело + нет реального автора)
      const hasRealAuthor = author && author !== '|' && author.length > 1
      if (body || hasRealAuthor) {
        parts.push({ type:'quote', author, date: dateStr, body })
      }
      remaining = remaining.slice(qe + 8).trim()
      continue
    }

    if (remaining.trim()) parts.push({ type:'text', text: remaining })
    break
  }

  // nothing but quotes without an author or a body: no markup on screen, the post's image speaks for itself
  if (!parts.length) return null

  return parts.map((part, i) => {
    if (part.type === 'quote') {
      if (collapseQuotes) return <CollapsibleQuote key={i} author={part.author} date={part.date} body={part.body}/>
      return (
        <div key={i} style={{
          borderLeft:'3px solid var(--border-quote)', background:'var(--bg-quote)',
          borderRadius:'0 4px 4px 0', padding:'8px 12px', margin:'2px 0 8px',
        }}>
          {(part.author || part.date) && (
            <div style={{fontSize:10,color:'var(--dim)',fontWeight:600,marginBottom:4,letterSpacing:'.04em'}}>
              ↩ {part.author}{part.date ? ' · ' + part.date : ''}
            </div>
          )}
          <div style={{color:'var(--text-quote)',fontSize:12,lineHeight:1.6}}>
            {part.body
              ? part.body.replace(/\n{2,}/g,'\n').split('\n').filter(p=>/[^\s\u00a0]/.test(p)).map((p,j,arr)=>(
                  <span key={j} style={{display:'block',marginBottom:j<arr.length-1?4:0}}>{p}</span>
                ))
              : <span style={{fontStyle:'italic',color:'var(--dim)'}}>↩ {_t('media_fallback')}</span>
            }
          </div>
        </div>
      )
    }
    // Рендерим как абзацы с 6px отступом вместо пустых строк
    const rawText = collapseQuotes ? part.text.replace(/\n{2,}/g, '\n').trim() : part.text
    const paras = rawText.split('\n').filter(p => p.trim() !== '')
    if (paras.length === 0) return null
    if (paras.length === 1) return <span key={i} style={{display:'block'}}>{paras[0]}</span>
    return (
      <span key={i}>
        {paras.map((p, j) => (
          <span key={j} style={{display:'block', marginBottom: j < paras.length-1 ? 6 : 0}}>{p}</span>
        ))}
      </span>
    )
  })
}


// ─── POST CARD ────────────────────────────────────────────────────────────────
const S_MENU = {position:'absolute',top:44,left:12,background:'var(--bg-popup)',border:'1px solid var(--border-popup)',borderRadius:8,padding:'6px 0',zIndex:200,minWidth:160,boxShadow:'0 4px 20px rgba(0,0,0,.8)'}
const S_MENU_ITEM = {display:'flex',alignItems:'center',gap:8,padding:'8px 14px',color:'var(--dim2)',fontSize:12,textDecoration:'none'}
const S_FLEX1 = {flex:1,minWidth:0}
const S_EXPAND = {background:'none',border:'1px solid var(--border2)',borderRadius:20,color:'var(--dim2)',cursor:'pointer',fontFamily:'inherit',fontWeight:600,fontSize:11,padding:'3px 10px',display:'inline-flex',alignItems:'center',gap:4,marginLeft:4,transition:'all .15s'}
const S_ARROW = {fontSize:9,opacity:.7}
const S_TAGS_WRAP = {display:'inline-flex',gap:4,marginLeft:4}
const S_TAG = {fontSize:9,color:'var(--dim)',background:'var(--bg3)',borderRadius:10,padding:'2px 6px'}
const S_MONO = {fontFamily:"'Roboto Mono',monospace",fontWeight:700}
const menuHover = e => e.currentTarget.style.background = 'var(--bg3)'
const menuLeave = e => e.currentTarget.style.background = ''
// «16 лет на сайте» comes pre-formatted in Russian from the forum; translate
// number+unit for en/es, falling back to the raw string when unparseable.
function formatRegData(raw, lang) {
  if (!raw || lang === 'ru') return raw
  const m = String(raw).match(/(\d+)\s*(лет|год|мес|дн|час)/i)
  if (!m) return raw
  const n = +m[1]
  const u = m[2].toLowerCase()
  const unit = (u === 'лет' || u === 'год') ? ['years', 'años']
    : u === 'мес' ? ['months', 'meses']
    : u === 'дн' ? ['days', 'días'] : ['hours', 'horas']
  const label = lang === 'es' ? unit[1] : unit[0]
  return lang === 'es' ? `${n} ${label} en el foro` : `${n} ${label} on the site`
}

const PostCard = memo(function PostCard({ p, favorites, ignored, onFav, onIgnore, onUnignore, setLightbox, noClamp=false, tags=null, lang=_lang }) {
  const [exp, setExp]     = useState(false)
  const [menu, setMenu]   = useState(false)
  const [revealIgnored, setRevealIgnored] = useState(false)
  const [overflows, setOverflows] = useState(false)
  const menuRef           = useRef(null)
  const bodyRef           = useRef(null)
  const isFav  = favorites?.has(p.author)
  const isIgnored = isIgnoredAuthor(ignored, p.author)

  useEffect(() => {
    if (!menu) return
    const handler = e => {
      if (menuRef.current && !menuRef.current.contains(e.target)) setMenu(false)
    }
    const onKey = e => { if (e.key === 'Escape') setMenu(false) }
    document.addEventListener('mousedown', handler)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('mousedown', handler)
      document.removeEventListener('keydown', onKey)
    }
  }, [menu])
  const likes  = p.likes || 0
  const initial = (p.author||'?')[0].toUpperCase()
  const displayText = (lang !== 'ru' && p.translations?.[lang]) || p.text
  const isLong  = !noClamp && (displayText?.replace(/\[QUOTE\][\s\S]*?\[\/QUOTE\]/gi, '').length || 0) > 720
  const [shouldClamp, setShouldClamp] = useState(isLong)
  useEffect(() => {
    if (!isIgnored) setRevealIgnored(false)
  }, [isIgnored])
  useLayoutEffect(() => {
    if (!isLong || exp) { setShouldClamp(false); return }
    const el = bodyRef.current
    if (!el) return
    el.classList.add('clamped')
    const clampedH = el.clientHeight
    el.classList.remove('clamped')
    const fullH = el.scrollHeight
    const lineH = parseFloat(getComputedStyle(el).lineHeight) || 21
    const hiddenLines = (fullH - clampedH) / lineH
    if (hiddenLines > 2) {
      el.classList.add('clamped')
      setShouldClamp(true)
      setOverflows(true)
    } else {
      setShouldClamp(false)
      setOverflows(false)
    }
  }, [isLong, exp, displayText, isIgnored, revealIgnored])

  // URL профиля на GT (по нику)
  const profileUrl = `https://www.gipsyteam.ru/profile/${encodeURIComponent(p.author)}`
  const ratingUrl  = `https://www.gipsyteam.ru/profile/${encodeURIComponent(p.author)}?tab=reputation`
  // Блог есть только у пользователей с blogId — определяем по наличию /blogs/ в известных ссылках
  // У Romeopro блог точно есть, у остальных определяем по msgCount > 100 как приближение
  // (точно не знаем без запроса к API форума)

  const isRomeo = ROMEO_RE.test(p.author)

  // Rendered AFTER every hook above: an early return here used to change the
  // hook order when the stub was revealed and crash the whole app.
  if (isIgnored && !revealIgnored) {
    return (
      <div className="post-card" style={{opacity:.55,cursor:'pointer',padding:'10px 14px',display:'flex',alignItems:'center',gap:10,fontSize:12,color:'var(--dim2)'}}
        onClick={()=>setRevealIgnored(true)}
        title={_t('pc_ignored_click_expand')}>
        <span style={{fontSize:16}}>🚫</span>
        <span style={S_FLEX1}>
          {_t('pc_ignored_prefix')} <b>{p.author}</b> · +{p.likes||0} 👍 · {_t('pc_ignored_body')}
        </span>
        {onUnignore && (
          <button className="btn-sm" onClick={e=>{e.stopPropagation();onUnignore(p.author)}}>{_t('pc_unignore')}</button>
        )}
      </div>
    )
  }

  return (
    <div className={`post-card ${isFav?'faved':''} ${isRomeo?'romeo-post':''}`} onClick={()=>menu&&setMenu(false)}>
      <div className="pc-head">
        <button type="button" className="pc-avatar" data-avatar-initial={initial}
          aria-expanded={menu} aria-label={p.author}
          onClick={e=>{e.stopPropagation();setMenu(m=>!m)}}>
          <img src={p.avatar || GT_DEFAULT_AVATAR} alt="" loading="lazy" decoding="async" referrerPolicy="no-referrer" onError={avatarError}/>
        </button>
        {/* Dropdown меню профиля */}
        {menu && (
          <div ref={menuRef} style={S_MENU}
            onClick={e=>e.stopPropagation()}>
            {ROMEO_RE.test(p.author) && (
              <a href="https://forum.gipsyteam.ru/bitva-blogov" target="_blank" rel="noreferrer"
                style={S_MENU_ITEM}
                onMouseEnter={menuHover}
                onMouseLeave={menuLeave}>
                📝 {_t('profile_blog')}
              </a>
            )}
            <a href={profileUrl} target="_blank" rel="noreferrer"
              style={{display:'flex',alignItems:'center',gap:8,padding:'8px 14px',color:'var(--dim2)',fontSize:12,textDecoration:'none'}}
              onMouseEnter={e=>e.currentTarget.style.background='var(--bg3)'}
              onMouseLeave={e=>e.currentTarget.style.background=''}>
              👤 {_t('profile_profile')}
            </a>
            <a href={`https://forum.gipsyteam.ru/index.php?act=Msg&CODE=4&MID=${encodeURIComponent(p.author)}`}
              target="_blank" rel="noreferrer"
              style={{display:'flex',alignItems:'center',gap:8,padding:'8px 14px',color:'var(--dim2)',fontSize:12,textDecoration:'none'}}
              onMouseEnter={e=>e.currentTarget.style.background='var(--bg3)'}
              onMouseLeave={e=>e.currentTarget.style.background=''}>
              ✉️ {_t('profile_pm')}
            </a>
          </div>
        )}
        <div style={S_FLEX1}>
          <button type="button" className="pc-author"
            aria-expanded={menu}
            onClick={e=>{e.stopPropagation();setMenu(m=>!m)}}>
            {p.author}
          </button>
          <div className="pc-author-meta">
            {!!p.msgCount && <span>{lang==='ru' ? `${fmtInt(p.msgCount)} ${plural(p.msgCount, ['пост','поста','постов'])}` : `${fmtInt(p.msgCount)} ${_t('posts_word')}`}</span>}
            {p.regData  && <span>· {formatRegData(p.regData, lang)}</span>}
            {p.rating != null && (
              <><span>·</span><a href={ratingUrl} target="_blank" rel="noreferrer" className={`pc-rating ${p.rating>=0?'pos':'neg'}`}
                style={{display:'inline-flex',alignItems:'center',gap:2,textDecoration:'none'}}
                onClick={e=>e.stopPropagation()}>
                <svg viewBox="0 0 12 10" style={{width:11,height:10,fill:'currentColor',flexShrink:0,marginLeft:3}}>
                  <rect x="0" y="6" width="2.5" height="4"/>
                  <rect x="3.2" y="3" width="2.5" height="7"/>
                  <rect x="6.4" y="1" width="2.5" height="9"/>
                  <rect x="9.6" y="0" width="2.5" height="10"/>
                </svg>
                <span style={S_MONO}>{fmtInt(p.rating)}</span>
              </a></>
            )}
          </div>
        </div>
            <div className="pc-date" title={fmtDateTimeLang(p.timestamp, lang, isOtherYear(p.timestamp))}>{timeAgo(p.timestamp, lang) || fmtDateTimeLang(p.timestamp, lang, isOtherYear(p.timestamp))}</div>
        <div className="pc-actions">
          <button type="button" className={`pc-action ${isFav?'on':''}`} onClick={()=>onFav(p.author)}
            title={isFav?_t('pc_fav_remove'):_t('pc_fav_add')}
            aria-label={isFav?_t('pc_fav_remove'):_t('pc_fav_add')} aria-pressed={isFav}>⭐</button>
          {lang === 'ru' && (
            <button type="button" className="pc-action" onClick={()=>onIgnore(p.author)}
              title={_t('pc_ignore')} aria-label={_t('pc_ignore')}>🚫</button>
          )}
        </div>
      </div>
      <div ref={bodyRef} className={`pc-body ${!exp && shouldClamp ? 'clamped' : ''}`}>{renderPostText(displayText)}</div>
      {p.images?.length>0 && (
        <div className="pc-images">
          {p.images.map((src,j)=>(
            <img key={j} className="pc-img" src={src} alt="" loading="lazy" decoding="async"
              role="button" tabIndex={0} aria-label={_t('lightbox_label')}
              onKeyDown={e=>{ if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setLightbox(src) } }}
              onClick={()=>setLightbox(src)} onError={e=>e.target.style.display='none'}/>
          ))}
        </div>
      )}
      {safeEmbedUrls(p.videos).length>0 && (
        <div className="pc-videos">
          {safeEmbedUrls(p.videos).map((src,j)=>(
            <div key={j} className="pc-video">
              <iframe src={src} title={_t('video_iframe_title')} loading="lazy" referrerPolicy="no-referrer" allowFullScreen
                style={{width:'100%',aspectRatio:'16/9',border:0,borderRadius:8,background:'#000'}}/>
            </div>
          ))}
        </div>
      )}
      {(() => {
        const stripped = stripQuoteTags(p.text || '').replace(/\[VIDEO\]/g, '').trim()
        const safeUrl = safeHttpUrl(p.url)
        if (stripped.length === 0 && !p.images?.length && !safeEmbedUrls(p.videos).length && safeUrl) {
          return (
            <a href={safeUrl} target="_blank" rel="noopener noreferrer" className="pc-broken-link"
              onClick={e=>e.stopPropagation()}>
              ⚠ {_t('pc_media_fail')} →
            </a>
          )
        }
        return null
      })()}
      <div className="pc-foot">
        <span className={`pc-likes ${likes>0?'pos':likes<0?'neg':'zero'}`}>{likes>0?'👍 +':likes<0?'👎 ':''}{likes}</span>
        {p.brAfter != null && <span className="pc-br">{_t('day_br_label')}: {fmtNum(p.brAfter)}</span>}
        {((shouldClamp && overflows) || (isLong && exp)) && (
          <button onClick={()=>setExp(s=>!s)} style={S_EXPAND}>
            <span style={S_ARROW}>{exp?'▲':'▼'}</span>
            {exp ? _t('pc_collapse') : _t('pc_expand')}
          </button>
        )}
        {tags && tags.length > 0 && (
          <span style={S_TAGS_WRAP}>
            {tags.map(tag=>(
              <span key={tag.id} style={S_TAG}>
                {tag.icon} {tag.label}
              </span>
            ))}
          </span>
        )}
        {safeHttpUrl(p.url)&&<a className="pc-link" href={safeHttpUrl(p.url)} target="_blank" rel="noopener noreferrer">→ {FORUM_WORD[lang] || 'forum'}</a>}
      </div>
    </div>
  )
})

// ─── TEMPO VALUE (animated, used in progress bar) ────────────────────────────
// Smoothly tweens `target` when it changes (e.g. user toggles chart period).
// Briefly pulses with a subtle highlight to draw the eye.
function TempoValue({ target, title, animate = true, suffix = '' }) {
  const v = useTweenValue(target, animate ? 700 : 0)
  const [pulse, setPulse] = useState(false)
  const prev = useRef(target)
  useEffect(() => {
    if (animate && prev.current !== target) {
      prev.current = target
      setPulse(true)
      const t = setTimeout(() => setPulse(false), 700)
      return () => clearTimeout(t)
    }
    prev.current = target
  }, [animate, target])
  const shown = Math.round(v)
  const tail = typeof suffix === 'function' ? suffix(shown) : suffix
  return (
    <span className={`mps-value tempo-val ${pulse?'pulse':''}`} title={title}>
      ~{fmtInt(shown)}{tail && <span className="tempo-unit">{tail}</span>}
    </span>
  )
}

// ─── PAGINATOR ────────────────────────────────────────────────────────────────
// `partial`: only the newest posts have arrived so far, so the total and the last page are not known yet.
function Paginator({ page, totalPages, onPage, perPage, onPerPage, total, partial=false, lang }) {
  const isMob = useIsMobile()
  const tr = createTranslator(lang || DEFAULT_LANG)
  const pages = []
  const delta = isMob ? 1 : 2
  for (let i = 1; i <= totalPages; i++) {
    if (i === 1 || (i === totalPages && !partial) || (i >= page - delta && i <= page + delta)) {
      pages.push(i)
    } else if (pages[pages.length-1] !== '…') {
      pages.push('…')
    }
  }
  if (partial && pages[pages.length-1] !== '…') pages.push('…')
  return (
    <nav className="pagination" aria-label={`${tr('tab_feed')}: ${tr('page_number')}`}>
      <button type="button" className="page-btn" disabled={page===1} onClick={()=>onPage(page-1)}
        aria-label={tr('page_previous')}>‹</button>
      {pages.map((p,i) => p === '…'
        ? <span key={`e${i}`} className="page-info">…</span>
        : <button type="button" key={p} className={`page-btn ${p===page?'active':''}`} onClick={()=>onPage(p)}
            aria-label={`${tr('page_number')} ${p}`} aria-current={p===page?'page':undefined}>{p}</button>
      )}
      <button type="button" className="page-btn" disabled={page===totalPages} onClick={()=>onPage(page+1)}
        aria-label={tr('page_next')}>›</button>
      {!isMob && <span className="page-info">{fmtInt((page-1)*perPage+1)}–{fmtInt(Math.min(page*perPage,total))} {lang==='ru'?'из':'/'} {partial ? '…' : fmtInt(total)}</span>}
      <select className="perpage-select" aria-label={tr('per_page_label')} value={perPage}
        onChange={e=>{onPerPage(+e.target.value);onPage(1)}}>
        {[10,20,50,100].map(n=><option key={n} value={n}>{n} {lang==='ru'?'на стр.':lang==='es'?'/ pág.':'/ page'}</option>)}
      </select>
    </nav>
  )
}

// ─── SIDEBAR TOP LIST ─────────────────────────────────────────────────────────
export const SidebarTopList = memo(function SidebarTopList({ posts, setLightbox, lang = _lang, t = _t }) {
  const [hovered, setHovered] = useState(null)
  const [anchor, setAnchor] = useState(null)
  const [popupStyle, setPopupStyle] = useState(null)
  const hideTimerRef = useRef(null)
  const moveRafRef = useRef(0)
  const lastMovePosRef = useRef(null)
  const popupRef = useRef(null)
  const itemRefs = useRef(new Map())
  const closePopup = useCallback(() => {
    clearTimeout(hideTimerRef.current)
    cancelAnimationFrame(moveRafRef.current)
    moveRafRef.current = 0
    setHovered(null)
    setAnchor(null)
    setPopupStyle(null)
  }, [])
  const { announceOpen: announceHoverPopupOpen } = useExclusiveHoverPopup(closePopup)
  const scheduleHide = () => {
    clearTimeout(hideTimerRef.current)
    hideTimerRef.current = setTimeout(closePopup, 180)
  }
  const cancelHide = () => clearTimeout(hideTimerRef.current)
  useEffect(() => () => {
    clearTimeout(hideTimerRef.current)
    cancelAnimationFrame(moveRafRef.current)
  }, [])
  useEffect(() => closePopup(), [posts, closePopup])

  const setAnchorFromNode = useCallback((node) => {
    if (!node) return
    const rect = node.getBoundingClientRect()
    setAnchor({
      left: rect.left,
      right: rect.right,
      top: rect.top,
      bottom: rect.bottom,
      width: rect.width,
      height: rect.height,
    })
  }, [])

  const openItem = useCallback((index, node) => {
    if (index == null) return
    const nextNode = node ?? itemRefs.current.get(index)
    if (!nextNode) return
    cancelHide()
    announceHoverPopupOpen()
    setHovered(index)
    setAnchorFromNode(nextNode)
  }, [announceHoverPopupOpen, setAnchorFromNode])

  const syncHoverFromPoint = useCallback((clientX, clientY) => {
    const items = []
    itemRefs.current.forEach((node, index) => {
      if (!node) return
      const rect = node.getBoundingClientRect()
      items.push({
        index,
        rect: {
          left: rect.left,
          right: rect.right,
          top: rect.top,
          bottom: rect.bottom,
        },
      })
    })

    const nextIndex = findHoverListIndexAtPoint({
      items,
      point: { x: clientX, y: clientY },
      popupRect: popupRef.current
        ? popupRef.current.getBoundingClientRect()
        : null,
      edge: 6,
    })

    if (nextIndex === null || nextIndex === hovered) return
    openItem(nextIndex)
  }, [hovered, openItem])

  const syncHoverRef = useRef(syncHoverFromPoint)
  syncHoverRef.current = syncHoverFromPoint
  const scheduleSyncHover = useCallback((clientX, clientY) => {
    lastMovePosRef.current = { x: clientX, y: clientY }
    if (moveRafRef.current) return
    moveRafRef.current = requestAnimationFrame(() => {
      moveRafRef.current = 0
      const pos = lastMovePosRef.current
      if (pos) syncHoverRef.current(pos.x, pos.y)
    })
  }, [])

  useLayoutEffect(() => {
    if (hovered === null || !anchor || !popupRef.current) {
      setPopupStyle(null)
      return undefined
    }

    const place = () => {
      if (!popupRef.current) return
      setPopupStyle(computeFixedPopupLayout({
        anchorRect: anchor,
        panelRect: popupRef.current.getBoundingClientRect(),
        preferredWidth: 340,
        minWidth: 260,
        gap: 6,
        edge: 8,
        vertical: 'smart',
      }))
    }
    place()
    // Placed again once the width is applied (text re-wraps) and when the
    // post image finishes loading: both change the height it was placed for.
    return watchPopupContentLoad(popupRef.current, place)
  }, [hovered, anchor, popupStyle?.width])

  useEffect(() => {
    if (hovered === null) return undefined

    const closeOnViewportChange = (e) => {
      if (e?.type === 'scroll' && popupRef.current?.contains(e.target)) return
      closePopup()
    }
    const onKey = (e) => {
      if (e.key === 'Escape') closePopup()
    }
    window.addEventListener('resize', closeOnViewportChange)
    window.addEventListener('scroll', closeOnViewportChange, true)
    document.addEventListener('keydown', onKey)
    return () => {
      window.removeEventListener('resize', closeOnViewportChange)
      window.removeEventListener('scroll', closeOnViewportChange, true)
      document.removeEventListener('keydown', onKey)
    }
  }, [hovered, closePopup])

  const stripQuotes = stripQuoteTags

  return (
    <div style={{padding:'6px 14px'}}
      onMouseLeave={scheduleHide}
      onBlur={e => { if (!e.currentTarget.contains(e.relatedTarget)) closePopup() }}
      onMouseMove={e => scheduleSyncHover(e.clientX, e.clientY)}>

      {hovered !== null && anchor && (() => {
        const p = posts[hovered]
        if (!p) return null
        const safePopupUrl = safeHttpUrl(p.url)
        return (
          <div ref={popupRef} data-testid="sidebar-top-popup" className="sidebar-popup"
            onMouseEnter={cancelHide}
            onMouseMove={e => {
              e.stopPropagation()
              cancelHide()
              scheduleSyncHover(e.clientX, e.clientY)
            }}
            onMouseLeave={scheduleHide} style={{
            position:'fixed',
            left: popupStyle?.left ?? 0,
            top: popupStyle?.top ?? 0,
            width: popupStyle?.width ?? 340,
            background:'var(--bg-popup)', border:'1px solid var(--border-popup)', borderRight:'3px solid var(--red)',
            borderRadius:8, padding:14, zIndex:9999,
            boxShadow:'var(--shadow-popup)',
            pointerEvents:'auto',
            // unconstrained until placed: `vh` is scaled by the #root zoom, so a
            // vh-based first pass would measure a card capped lower than its final cap
            maxHeight: popupStyle?.maxHeight ?? 'none',
            display:'flex', flexDirection:'column',
            visibility: popupStyle ? 'visible' : 'hidden',
            transformOrigin: popupStyle?.transformOrigin ?? 'left top',
          }}>
            <div style={{fontWeight:700,color:'var(--white)',fontSize:13,marginBottom:4}}>{p.author}</div>
            <div style={{fontSize:11,color:'var(--dim)',marginBottom:8,fontFamily:"'Roboto Mono',monospace"}}>
              <span style={{color:'var(--green)'}}>+{p.likes} 👍</span> · {fmtDateTimeLang(p.timestamp, lang, isOtherYear(p.timestamp))}
            </div>
            <div style={{fontSize:12,color:'var(--text)',lineHeight:1.6,overflowY:'auto',flex:1,paddingRight:4}}>
              {!dropEmptyQuotes(p.text).includes('[QUOTE]') && p.images?.[0] && (
                <img src={p.images[0]} alt="" loading="lazy" decoding="async"
                  style={{maxWidth:'100%',maxHeight:260,width:'auto',height:'auto',objectFit:'contain',borderRadius:4,marginBottom:10,display:'block',cursor:'zoom-in'}}
                  onClick={e=>{e.stopPropagation();closePopup();setLightbox(p.images[0])}}
                  onError={e=>e.target.style.display='none'}/>
              )}
              {renderPostText(p.text, true)}
              {!stripQuotes(p.text) && dropEmptyQuotes(p.text).includes('[QUOTE]') && (
                <div style={{fontSize:11,color:'var(--dim)',fontStyle:'italic',marginTop:6}}>
                  ↩ {p.text.match(/\[QUOTE\]([^|\n]*)/)?.[1]?.trim() ? `${t('quote_answer_to')} ${p.text.match(/\[QUOTE\]([^|\n]*)/)[1].trim()}` : t('quote_generic')} — {t('quote_full_on_forum')} ↗
                </div>
              )}
            </div>
            {safePopupUrl && (
              <div style={{marginTop:8,paddingTop:8,borderTop:'1px solid var(--border)'}}>
                <a href={safePopupUrl} target="_blank" rel="noopener noreferrer"
                  style={{fontSize:11,color:'var(--red2)'}}>→ {t('open_on_forum')}</a>
              </div>
            )}
          </div>
        )
      })()}

      {posts.map((p, i) => {
        const clean = stripQuotes(p.text)
        const hasQuote = dropEmptyQuotes(p.text).includes('[QUOTE]')
        const isQuoteOnly = !clean && hasQuote
        const quoteAuthor = hasQuote ? (p.text.match(/\[QUOTE\]([^|\n]*)/)?.[1]?.trim() || '') : ''
        const quoteBody = hasQuote ? extractQuoteBody(p.text) : ''
        const isShortQuote = hasQuote && quoteBody.length <= 150
        const preview = topPostPreview(p, t('image_caption'))
        const initial = (p.author||'?')[0].toUpperCase()
        // Don't show images in sidebar for posts with quotes (image may be from the quote)
        const showImage = !hasQuote && p.images?.[0]
        const safeUrl = safeHttpUrl(p.url)
        return (
          <div key={p.id || i}
            ref={node => {
              if (node) itemRefs.current.set(i, node)
              else itemRefs.current.delete(i)
            }}
            data-testid={`sidebar-top-item-${i}`}
            style={{display:'flex',gap:10,padding:'9px 0',borderBottom:'1px solid var(--border)',
              alignItems:'flex-start',cursor:'pointer'}}
            role="link" tabIndex={0} aria-label={preview ? `${p.author}: ${preview.slice(0, 80)}` : (hasQuote && quoteAuthor ? `${p.author} → ${quoteAuthor}` : p.author)}
            onKeyDown={e=>{
              if (e.key !== 'Enter') return
              e.preventDefault()
              if (safeUrl) window.open(safeUrl, '_blank', 'noopener,noreferrer')
            }}
            onClick={()=>safeUrl&&window.open(safeUrl,'_blank','noopener,noreferrer')}
            onMouseEnter={e => openItem(i, e.currentTarget)}
            onFocus={e => openItem(i, e.currentTarget)}>
            <span style={{color:'var(--gold)',fontWeight:700,fontSize:11,minWidth:16,flexShrink:0,paddingTop:10}}>{i+1}</span>
            <div data-avatar-initial={initial} style={{width:28,height:28,borderRadius:'50%',background:'var(--red)',flexShrink:0,
              overflow:'hidden',display:'flex',alignItems:'center',justifyContent:'center',
              fontSize:11,fontWeight:700,color:'#fff',marginTop:2}}>
              <img src={p.avatar || GT_DEFAULT_AVATAR} alt="" loading="lazy" decoding="async" referrerPolicy="no-referrer" style={{width:'100%',height:'100%',objectFit:'cover'}} onError={avatarError}/>
            </div>
            <div style={S_FLEX1}>
              <div style={{fontSize:10,color:'var(--dim2)',fontWeight:600,marginBottom:2}}>{p.author}</div>
              {showImage && (
                <img src={p.images[0]} alt="" loading="lazy" decoding="async"
                  style={{width:'100%',height:'auto',borderRadius:4,marginBottom:6,display:'block',cursor:'zoom-in'}}
                  onClick={e=>{e.stopPropagation();closePopup();setLightbox(p.images[0])}}
                  onError={e=>e.target.style.display='none'}/>
              )}
              {isShortQuote ? (
                <div style={{fontSize:11,color:'var(--text)',lineHeight:1.5}}>
                  {renderPostText(p.text, false)}
                </div>
              ) : isQuoteOnly ? (
                <div style={{fontSize:11,color:'var(--dim)',lineHeight:1.5,fontStyle:'italic'}}>
                  ↩ {quoteAuthor ? `${t('quote_answer_to')} ${quoteAuthor}` : t('quote_generic')} — <span style={{color:'var(--red2)',fontStyle:'normal',textDecoration:'underline'}}>{t('open_on_forum')}</span>
                </div>
              ) : (
                <div style={{fontSize:11,color:'var(--text)',overflow:'hidden',lineHeight:1.5,
                  display:'-webkit-box',WebkitLineClamp:10,WebkitBoxOrient:'vertical'}}>
                  {quoteAuthor && <span style={{color:'var(--dim)',fontSize:10}}>↩ {quoteAuthor}: </span>}
                  {preview.substring(0,500)}
                </div>
              )}
            </div>
            <span style={{color:'var(--green)',fontSize:10,fontWeight:700,flexShrink:0,paddingTop:10}}>+{p.likes}</span>
          </div>
        )
      })}
    </div>
  )
})


const FF_URL = 'https://firstfund.pro/?utm_source=romeofish&utm_medium=referral&utm_campaign=romeofish'
const FF_CHIP_EDGES = 30 // cylindrical rim segments for the 3D coin

function FfLogo() {
  return (
    <svg className="ff-chip-logo" viewBox="0 0 443 240" aria-hidden="true">
      <path d="M210 0H0V239.999H82.4998V164.154H194.08V90.2182H82.4998V74.9998H210V0Z"/>
      <path d="M442.498 0.000513315H232.499V240H314.999V164.154H425.13V90.2187H314.999V75.0004H442.498V0.000513315Z"/>
    </svg>
  )
}

function FirstFundChip() {
  const chipRef = useRef(null)
  const rafRef = useRef(0)
  const pointerRef = useRef(null)

  // The chip leans toward the cursor anywhere on the page; the idle tumble
  // keeps running underneath (tilt is on .ff-chip, spin on .ff-chip-spin).
  // Coalesce pointermove into 1 rAF per frame and skip layout reads when
  // reduced motion is active, on touch, or when the chip is scrolled off-screen.
  useEffect(() => {
    if (typeof window !== 'undefined' && typeof window.matchMedia === 'function'
      && window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      return undefined
    }
    const clamp = (v, m) => Math.max(-m, Math.min(m, v))
    const onMove = (e) => {
      if (e.pointerType === 'touch') return
      pointerRef.current = { x: e.clientX, y: e.clientY }
      if (rafRef.current) return
      rafRef.current = requestAnimationFrame(() => {
        rafRef.current = 0
        const node = chipRef.current
        const pt = pointerRef.current
        if (!node || !pt) return
        const rect = node.getBoundingClientRect()
        if (rect.width === 0 || rect.bottom < 0 || rect.top > window.innerHeight) return
        const cx = rect.left + rect.width / 2
        const cy = rect.top + rect.height / 2
        const ry = clamp((pt.x - cx) / 300 * 26, 26)
        const rx = clamp(-(pt.y - cy) / 300 * 26, 26)
        node.style.setProperty('--rx', `${rx.toFixed(2)}deg`)
        node.style.setProperty('--ry', `${ry.toFixed(2)}deg`)
      })
    }
    window.addEventListener('pointermove', onMove, { passive: true })
    return () => {
      window.removeEventListener('pointermove', onMove)
      cancelAnimationFrame(rafRef.current)
      rafRef.current = 0
    }
  }, [])

  const edges = useMemo(() => Array.from({ length: FF_CHIP_EDGES }, (_, i) => (
    <span key={i} className={'ff-chip-edge' + (i % 5 < 2 ? ' ff-chip-edge--spot' : '')} style={{ '--i': i }} aria-hidden="true"/>
  )), [])

  return (
    <div className="ff-chip-stage" aria-hidden="true">
      <div className="ff-chip" ref={chipRef}>
        <div className="ff-chip-spin">
          <div className="ff-chip-face ff-chip-front">
            <span className="ff-chip-mono"><FfLogo/></span>
          </div>
          <div className="ff-chip-face ff-chip-back">
            <span className="ff-chip-mono"><FfLogo/></span>
          </div>
          <div className="ff-chip-rim">{edges}</div>
        </div>
      </div>
    </div>
  )
}

const FirstFundBanner = memo(function FirstFundBanner({ t }) {
  const stats = [
    ['$100M', t('ff_stat_income')],
    ['1500+', t('ff_stat_players')],
    ['13', t('ff_stat_years')],
  ]
  return (
    <a className="ff-banner" href={FF_URL} target="_blank" rel="noopener noreferrer">
      <span className="ff-banner-glow" aria-hidden="true"/>
      <span className="ff-banner-shine" aria-hidden="true"/>
      <FirstFundChip/>
      <span className="ff-banner-partner">{t('partner_label')}</span>
      <span className="ff-banner-kicker">FirstFund</span>
      <span className="ff-banner-headline">{t('ff_headline')}</span>
      <span className="ff-banner-sub">{t('ff_sub')}</span>
      <span className="ff-banner-stats">
        {stats.map(([v, l]) => (
          <span key={l} className="ff-banner-stat">
            <b className="ff-banner-stat-val">{v}</b>
            <span className="ff-banner-stat-label">{l}</span>
          </span>
        ))}
      </span>
      <span className="ff-banner-cta">{t('join_ff')} →</span>
    </a>
  )
})

// Isolated footer freshness strip: ticks once per minute so the dot turns
// yellow/red if the scraper stalls and "today at HH:MM" rolls over past
// Warsaw midnight without re-rendering the entire App tree.
const FooterFreshness = memo(function FooterFreshness({ meta, newestPostTs, lang, t }) {
  const [, setTick] = useState(0)
  useEffect(() => {
    const id = setInterval(() => setTick(n => n + 1), 60_000)
    return () => clearInterval(id)
  }, [])
  const rawScrapeTs = meta?.lastScrapeRun
    ? Date.parse(meta.lastScrapeRun)
    : meta?.lastUpdated ? Date.parse(meta.lastUpdated) : 0
  const scrapeTs = Number.isFinite(rawScrapeTs) ? rawScrapeTs : 0
  if (!scrapeTs && !newestPostTs) return null
  const fmt = (ts) => {
    const w = warsawParts(Math.floor(ts / 1000))
    if (!w) return ''
    const now = warsawParts(Math.floor(Date.now() / 1000))
    const sameDay = now && w.day === now.day && w.month === now.month && w.year === now.year
    const time = `${w.hour}:${w.minute}`
    const pad2 = n => String(n).padStart(2, '0')
    return sameDay
      ? `${t('footer_today_at')} ${time}`
      : `${pad2(w.day)}.${pad2(w.month)} ${t('footer_at')} ${time}`
  }
  const mins = scrapeTs ? Math.round((Date.now() - scrapeTs) / 60000) : Infinity
  const fresh = mins < 35
  const stale = mins > 120
  const freshClass = fresh ? 'ok' : stale ? 'stale' : 'warn'
  return (
    <>
      {scrapeTs > 0 && (
        <div className={`footer-fresh ${freshClass}`} style={{fontSize:10,marginTop:3,fontFamily:"'Roboto Mono',monospace"}}
          title={fmtDateTimeLang(Math.floor(scrapeTs / 1000), lang)}>
          <span className="footer-fresh-dot"/>
          {t('footer_scraper_ran')}: {fmt(scrapeTs)}
        </div>
      )}
      {newestPostTs > 0 && (
        <div style={{fontSize:10,color:'var(--dim)',marginTop:2,fontFamily:"'Roboto Mono',monospace",paddingLeft:11}}
          title={fmtDateTimeLang(Math.floor(newestPostTs / 1000), lang)}>
          {t('footer_freshest_post')}: {fmt(newestPostTs)}
        </div>
      )}
    </>
  )
})

// ─── SESSION MTT WIDGET ──────────────────────────────────────────────────────
// Hover tooltip of the session-MTT chart. The svg is drawn in viewBox units but
// scaled (and, on phones, letterboxed by its min-height) to whatever size the
// column gives it, so the anchor is measured from the rendered svg and placed
// in real pixels: 10px above the hovered bar, clamped by its own pixel width
// so it never sticks out of the card sideways, and moved beside the bar when
// there is no room above it inside the card (the tallest bars sit right under
// the card's top edge, which clips with overflow:hidden). Without a layout
// (jsdom) it falls back to percentages of the box.
function SmttTooltip({ svgRef, W, H, point, fallbackLeftPct, contentKey, children }) {
  const tipRef = useRef(null)
  const [pos, setPos] = useState(null)
  useLayoutEffect(() => {
    const place = () => {
      const svg = svgRef.current
      const tip = tipRef.current
      if (!svg || !tip) return
      const { zoom } = getZoomedViewportMetrics()
      const tipRect = tip.getBoundingClientRect()
      setPos(computeSvgTooltipLayout({
        svgRect: svg.getBoundingClientRect(),
        viewBox: { width: W, height: H },
        point,
        tipWidth: tipRect.width / zoom,
        tipHeight: tipRect.height / zoom,
        boundsRect: svg.closest('.pace-widget')?.getBoundingClientRect() || null,
        zoom,
      }))
    }
    place()
    window.addEventListener('resize', place)
    return () => window.removeEventListener('resize', place)
    // point is rebuilt every render; its coordinates are the real inputs
  }, [svgRef, W, H, point.x, point.y, point.halfWidth, contentKey])
  return (
    <div ref={tipRef} className="smtt-tooltip" data-placement={pos?.placement}
      style={pos ? { left:`${pos.left}px`, top:`${pos.top}px`, transform:'none' } : { left:`${fallbackLeftPct}%`, top:`${point.y / H * 100}%` }}>
      {children}
    </div>
  )
}

// Bars of tournaments played per session (channel request). Follows the shared
// week/month/all chart period; average as a dashed guide, last session in gold.
const SessionMttChart = memo(function SessionMttChart({ meta, period, lang, t }) {
  const isMobile = useIsMobile()
  const [hoverIdx, setHoverIdx] = useState(null)
  const svgRef = useRef(null)
  const rows = useMemo(() => {
    const hist = [...(meta?.brHistory || [])].sort((a, b) => (a.timestamp || 0) - (b.timestamp || 0))
    // same rows and window as the sidebar average (cumulative-first, positive deltas)
    return pickSessionMttWindow(buildSessionMttRows(hist), period)
  }, [meta, period])
  const hasMultipleYears = useMemo(() => spansMultipleYears(rows.map(r => r.timestamp)), [rows])

  if (rows.length < 2) return null

  const W = isMobile ? 340 : 640
  const H = 156
  const pad = { left:34, right:10, top:16, bottom:26 }
  const plotW = W - pad.left - pad.right
  const plotH = H - pad.top - pad.bottom
  const maxMtt = Math.max(...rows.map(r => r.mtt))
  const avg = averageSessionMtt(rows)
  const yOf = v => pad.top + (1 - v / maxMtt) * plotH
  const gap = rows.length > 60 ? .6 : 1.4
  const step = plotW / rows.length
  const barW = Math.max(1.2, step - gap)
  const xOf = i => pad.left + (i + .08) * step
  const avgY = yOf(avg)
  const maxIdx = rows.reduce((best, r, i) => r.mtt > rows[best].mtt ? i : best, 0)
  const lastIdx = rows.length - 1

  // Sparse date ticks along the X axis (the per-day detail lives in the tooltip)
  const tickCount = Math.min(rows.length, isMobile ? 3 : 5)
  const tickIdx = [...new Set(Array.from({ length: tickCount }, (_, k) =>
    Math.round(k * (rows.length - 1) / Math.max(1, tickCount - 1))))]

  const hover = hoverIdx != null && rows[hoverIdx] ? { i:hoverIdx, r:rows[hoverIdx] } : null
  const hoverPct = hover ? (xOf(hover.i) + barW / 2) / W * 100 : 0

  return (
    <section className="pace-widget session-mtt-widget" data-testid="session-mtt-widget">
      <div className="pace-head">
        <h2 className="section-title">{t('smtt_title')}</h2>
        <div style={{display:'flex',gap:6,flexShrink:0}}>
          <span className="section-count smtt-avg-chip">{`${t('smtt_avg')}: ${fmtInt(Math.round(avg))}`}</span>
          <span className="section-count smtt-last-chip">{`${t('smtt_last')}: ${fmtInt(rows[lastIdx].mtt)}`}</span>
        </div>
      </div>
      <div className="pace-chart-wrap" onMouseLeave={() => setHoverIdx(null)}>
        <svg ref={svgRef} className="pace-chart smtt-chart" viewBox={`0 0 ${W} ${H}`} role="img" aria-label={t('smtt_title')}>
          <rect x={pad.left} y={pad.top} width={plotW} height={plotH} rx="10" className="pace-plot-bg"/>
          {[maxMtt, Math.round(maxMtt / 2)]
            .filter(v => Math.abs(yOf(v) - avgY) >= 12)
            .map(v => (
            <g key={v}>
              <line className="pace-grid-line" x1={pad.left} x2={W - pad.right} y1={yOf(v)} y2={yOf(v)}/>
              <text className="pace-y-label" x={pad.left - 6} y={yOf(v) + 3}>{fmtInt(v)}</text>
            </g>
          ))}
          {rows.map((r, i) => (
            <rect key={`${r.timestamp}-${i}`}
              className={`smtt-bar ${i === lastIdx ? 'last' : ''} ${i === maxIdx ? 'max' : ''} ${hover && hover.i === i ? 'hover' : ''}`}
              x={xOf(i)} y={yOf(r.mtt)} width={barW} height={Math.max(1, pad.top + plotH - yOf(r.mtt))} rx={barW > 3 ? 1.2 : 0}/>
          ))}
          <line className="smtt-avg-line" x1={pad.left} x2={W - pad.right} y1={avgY} y2={avgY}/>
          {/* the average value lives in the axis gutter like the other Y ticks —
              in-plot text kept landing on bars whatever the anchor */}
          <text className="pace-y-label smtt-avg-tick" x={pad.left - 6} y={avgY + 3}>{fmtInt(Math.round(avg))}</text>
          {tickIdx.map(i => {
            const cx = xOf(i) + barW / 2
            const anchor = i === 0 ? 'start' : i === rows.length - 1 ? 'end' : 'middle'
            const tx = anchor === 'start' ? Math.max(cx - 4, pad.left) : anchor === 'end' ? Math.min(cx + 4, W - pad.right) : cx
            return (
              <text key={`tick-${i}`} className="smtt-x-label" x={tx} y={H - 7} textAnchor={anchor}>
                {fmtDateShortLang(rows[i].timestamp, lang, hasMultipleYears)}
              </text>
            )
          })}
          {hover && (
            <line className="mc-hover-guide" x1={xOf(hover.i) + barW / 2} x2={xOf(hover.i) + barW / 2}
              y1={pad.top} y2={pad.top + plotH}/>
          )}
          {/* hover capture over the whole plot: nearest bar by X */}
          <rect x={pad.left} y={pad.top} width={plotW} height={plotH} fill="transparent"
            className="mc-hover-capture" data-testid="smtt-hover-capture"
            onMouseMove={e => {
              const svgRect = e.currentTarget.ownerSVGElement?.getBoundingClientRect?.()
              const scale = svgRect && svgRect.width ? W / svgRect.width : 1
              const mx = (e.clientX - (svgRect?.left || 0)) * scale
              const i = Math.min(rows.length - 1, Math.max(0, Math.floor((mx - pad.left) / step)))
              if (i !== hoverIdx) setHoverIdx(i)
            }}/>
        </svg>
        {hover && (() => {
          const diff = Math.round(hover.r.mtt - avg)
          const clampedPct = Math.min(88, Math.max(12, hoverPct))
          return (
            <SmttTooltip svgRef={svgRef} W={W} H={H} point={{ x:xOf(hover.i) + barW / 2, y:yOf(hover.r.mtt), halfWidth:barW / 2 }}
              fallbackLeftPct={clampedPct} contentKey={hover.i}>
              <div className="smtt-tooltip-date">{fmtDateShortLang(hover.r.timestamp, lang, hasMultipleYears)}</div>
              <div className="smtt-tooltip-mtt">{fmtInt(hover.r.mtt)} {t('sr_mtt_short')}
                <span className={`smtt-tooltip-diff ${diff >= 0 ? 'pos' : 'neg'}`}>
                  {` ${diff >= 0 ? '+' : ''}${fmtInt(diff)} ${t('smtt_vs_avg')}`}
                </span>
              </div>
              {hover.r.profit != null && (
                <div className={`smtt-tooltip-profit ${hover.r.profit >= 0 ? 'pos' : 'neg'}`}>{fk(hover.r.profit)}</div>
              )}
              {hover.r.reports > 1 && (
                <div className="smtt-tooltip-reports">{hover.r.reports} {lang === 'ru' ? plural(hover.r.reports, [t('smtt_reports_one'), t('smtt_reports_few'), t('smtt_reports_many')]) : t('smtt_reports_many')}</div>
              )}
            </SmttTooltip>
          )
        })()}
      </div>
    </section>
  )
})

// ─── APP ─────────────────────────────────────────────────────────────────────
export default function App() {
  const { posts, topPosts, meta: rawMeta, loading, isPartial, totalAuthors, error, newPostIds, refresh, dismissError, clearNewPosts } = usePostsData()
  // A failed refresh over a dashboard that is already loaded is an inline strip,
  // not the full error screen (that one is only for "nothing to show yet").
  const hasData = rawMeta != null && posts.length > 0
  const [retrying, setRetrying] = useState(false)
  const retryRefresh = useCallback(() => {
    setRetrying(true)
    refresh().catch(() => {}).finally(() => setRetrying(false))
  }, [refresh])
  // One bad report (no finite bankroll) must not poison the hero, the progress
  // bar and the charts; the guard keeps the same object when nothing is dropped.
  const meta = useMemo(() => sanitizeMeta(rawMeta), [rawMeta])
  // Below 980px the sidebar is hidden and the FF banner moves into the feed.
  // Render only the visible one so the hidden copy doesn't mount a second chip.
  const isNarrow = useIsMobile(980)
  const [activeTab, setActiveTab] = useState('feed')
  const [lightbox,  setLightbox]  = useState(null)
  const mobileMenuRef = useRef(null)
  const lightboxCloseRef = useRef(null)
  const [theme, setTheme] = usePersistentState('rpt_theme', 'dark', {
    serialize: String,
    deserialize: (raw) => (raw === 'light' ? 'light' : 'dark'),
  })
  const [lang, setLang] = usePersistentState('rpt_lang', DEFAULT_LANG, {
    serialize: String,
    // Enum-like stored values are checked against the supported set: an unknown
    // tag would reach Intl.DateTimeFormat as a locale and throw during render.
    deserialize: (raw) => (Object.prototype.hasOwnProperty.call(LANG_DICT, raw) ? raw : DEFAULT_LANG),
  })
  const t = useMemo(() => createTranslator(lang), [lang])
  const appVersionLabel = `v${String(__APP_VERSION__).replace(/\.0$/, '')}`
  // Version the preference so existing visitors move off the former
  // "oldest first" default once, while future choices remain persistent.
  const [sortBy, setSortBy] = usePersistentState('rpt_sortby_v2', 'date_desc', {
    serialize: String,
    deserialize: (raw) => (['date_desc', 'date_asc', 'likes'].includes(raw) ? raw : 'date_desc'),
  })
  const [search,  setSearch]  = useState('')
  const [showSearch, setShowSearch] = useState(false)
  const [romeoOnly, setRomeoOnly] = useState(false)
  const [page,    setPage]    = useState(1)
  const [perPage, setPerPage] = useState(20)
  const [minLikes, setMinLikes] = usePersistentState('rpt_minlikes', 3, {
    serialize: (value) => String(value),
    deserialize: (raw) => {
      const parsed = parseInt(raw ?? '3', 10)
      return Number.isFinite(parsed) ? parsed : 3
    },
  })
  const [minRating, setMinRating] = usePersistentState('rpt_minrating', 0, {
    serialize: (value) => String(value),
    deserialize: (raw) => {
      const parsed = parseInt(raw ?? '0', 10)
      return Number.isFinite(parsed) ? parsed : 0
    },
  })

  // Позиция чтения — запоминаем последний прочитанный пост на каждой вкладке
  const [readPos, setReadPos] = usePersistentState('rpt_readpos', {}, {
    deserialize: (raw) => {
      const parsed = JSON.parse(raw)
      return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {}
    },
  })
  const [ignored, setIgnored] = usePersistentState('rpt_ignored', new Set(), {
    serialize: (value) => JSON.stringify([...value]),
    deserialize: (raw) => new Set(JSON.parse(raw || '[]')),
  })
  // favorites = per-author (Set of author names). Favorited authors' posts bypass like/rating filters.
  const [favorites, setFavorites] = usePersistentState('rpt_fav_authors', new Set(), {
    serialize: (value) => JSON.stringify([...value]),
    deserialize: (raw) => new Set(JSON.parse(raw || '[]')),
  })
  const [ignoreInput, setIgnoreInput] = useState('')

  // Apply theme class to root
  useEffect(() => {
    document.documentElement.classList.toggle('light', theme === 'light')
  }, [theme])
  // Keep <html lang> in sync so screen readers / auto-translate pick the right voice
  useEffect(() => {
    document.documentElement.lang = lang
  }, [lang])
  // Esc closes the image lightbox
  useEffect(() => {
    if (!lightbox) return
    const onKey = (e) => { if (e.key === 'Escape') setLightbox(null) }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [lightbox])
  // The page behind the lightbox must not scroll. The lock sits on <html>: on <body> it would not reach the
  // viewport, because <html> has an overflow of its own (app.css). A classic scrollbar keeps its room.
  const lightboxOpen = !!lightbox
  useEffect(() => {
    if (!lightboxOpen) return
    const root = document.documentElement
    const { overflow, paddingRight } = root.style
    const scrollbar = window.innerWidth - root.clientWidth
    root.style.overflow = 'hidden'
    if (root.clientWidth > 0 && scrollbar > 0) root.style.paddingRight = `${scrollbar}px`
    return () => {
      root.style.overflow = overflow
      root.style.paddingRight = paddingRight
    }
  }, [lightboxOpen])
  // Lightbox is a modal dialog: focus moves to its close button, Tab stays inside
  // (the button is its only control), and focus returns to the opener on close.
  useEffect(() => {
    if (!lightbox) return
    const opener = document.activeElement
    lightboxCloseRef.current?.focus({ preventScroll: true })
    const pullBack = (e) => {
      if (!e.target.closest?.('.lightbox')) lightboxCloseRef.current?.focus({ preventScroll: true })
    }
    document.addEventListener('focusin', pullBack)
    return () => {
      document.removeEventListener('focusin', pullBack)
      if (opener && opener !== document.body && opener.isConnected) opener.focus({ preventScroll: true })
    }
  }, [lightbox])
  // Phone menu (<details>): Esc closes it and returns focus to the summary; so do a
  // press outside and focus leaving it.
  useEffect(() => {
    const menu = mobileMenuRef.current
    if (!menu) return
    const close = () => menu.removeAttribute('open')
    const onKey = (e) => {
      if (e.key !== 'Escape' || !menu.open) return
      close()
      menu.querySelector('summary')?.focus()
    }
    const onDown = (e) => { if (menu.open && !menu.contains(e.target)) close() }
    const onFocusOut = (e) => {
      if (!menu.open) return
      if (e.relatedTarget) { if (!menu.contains(e.relatedTarget)) close(); return }
      // focus went nowhere (browser chrome, another window, a non-focusable spot):
      // close once it has settled, unless a press inside the menu is what moved it
      requestAnimationFrame(() => {
        if (menu.open && !document.documentElement.classList.contains('ptr-press') && !menu.contains(document.activeElement)) close()
      })
    }
    const onWinBlur = () => close()
    document.addEventListener('keydown', onKey)
    document.addEventListener('pointerdown', onDown)
    menu.addEventListener('focusout', onFocusOut)
    window.addEventListener('blur', onWinBlur)
    return () => {
      window.removeEventListener('blur', onWinBlur)
      document.removeEventListener('keydown', onKey)
      document.removeEventListener('pointerdown', onDown)
      menu.removeEventListener('focusout', onFocusOut)
    }
  }, [])
  // Focus keeps its scroll-margin under the pinned header by default (app.css), so
  // every focus, from the keyboard, a script or assistive tech, lands clear of it.
  // Only a pointer press drops it (.ptr-press on <html>): the reader already sees what
  // they click and a click must not nudge the page. The class ends 400ms after the
  // press (a touch tap focuses after pointerup), at once on a keydown, and on cancel,
  // window blur, a hidden tab or a hard 8s cap, so it can never stick.
  useEffect(() => {
    const root = document.documentElement
    let tail = null
    let cap = null
    const clear = () => {
      clearTimeout(tail); clearTimeout(cap); tail = cap = null
      root.classList.remove('ptr-press')
    }
    const onDown = () => {
      clearTimeout(tail); clearTimeout(cap)
      root.classList.add('ptr-press')
      cap = setTimeout(clear, 8000)
    }
    const onUp = () => { clearTimeout(tail); tail = setTimeout(clear, 400) }
    const onHide = () => { if (document.visibilityState === 'hidden') clear() }
    const opts = true
    document.addEventListener('pointerdown', onDown, opts)
    document.addEventListener('pointerup', onUp, opts)
    document.addEventListener('pointercancel', onUp, opts)
    document.addEventListener('dragend', onUp, opts)
    document.addEventListener('keydown', clear, opts)
    document.addEventListener('visibilitychange', onHide)
    window.addEventListener('blur', clear)
    return () => {
      document.removeEventListener('pointerdown', onDown, opts)
      document.removeEventListener('pointerup', onUp, opts)
      document.removeEventListener('pointercancel', onUp, opts)
      document.removeEventListener('dragend', onUp, opts)
      document.removeEventListener('keydown', clear, opts)
      document.removeEventListener('visibilitychange', onHide)
      window.removeEventListener('blur', clear)
      clear()
    }
  }, [])
  _lang = lang
  _translate = t

  // Auto-fit to screen: scale root so 1500px design fits user's desktop viewport.
  // Clamped so big monitors don't over-inflate and small ones don't shrink past readable.
  // Skipped on mobile — the ≤720px media query handles narrow layout separately.
  // rAF-throttled and only writes when the value actually changes, so live resize is smooth.
  useEffect(() => {
    let raf = 0
    let lastZ = ''
    // Apply zoom to #root rather than <html>: Chromium has paint bugs when
    // zoom toggles on documentElement during resize (content disappears until
    // F5). Keeping it on a regular element avoids the root-layer wedge.
    const root = document.getElementById('root')
    const fit = () => {
      raf = 0
      const vw = window.innerWidth
      const next = vw < 900
        ? ''
        : Math.min(1.25, Math.max(0.85, vw / 1500)).toFixed(2)
      if (next === lastZ) return
      lastZ = next
      if (root) root.style.zoom = next
    }
    const onResize = () => {
      if (raf) return
      raf = requestAnimationFrame(fit)
    }
    fit()
    window.addEventListener('resize', onResize, { passive: true })
    return () => {
      window.removeEventListener('resize', onResize)
      if (raf) cancelAnimationFrame(raf)
    }
  }, [])

  // Stats из постов Ромео
  const stats = useMemo(() => {
    const startBR = meta?.startBankroll || 10000

    // Точный БР из brHistory (приоритет)
    const brHistory = meta?.brHistory
    if (brHistory?.length) {
      const sortedHistory = [...brHistory].sort((a,b)=>(a.timestamp||0)-(b.timestamp||0))
      const last = sortedHistory[sortedHistory.length - 1]
      const br = last.brAfter
      const profit = br - startBR
      const totalTourneys = meta?.totalTournaments || null

      // Session-level stats
      const sessionsCount = sortedHistory.length
      const positiveSessions = sortedHistory.filter((h, idx) => historySessionProfit(h, sortedHistory, idx, startBR) > 0).length
      const winRate = sessionsCount ? positiveSessions / sessionsCount : null
      // same definition as the session chart and the week/month stats
      const sessionMttAvg = averageSessionMtt(buildSessionMttRows(sortedHistory))
      const avgMTT = sessionMttAvg != null ? Math.round(sessionMttAvg) : null

      // День из текста постов Ромео (как он сам нумерует), fallback на кол-во сессий.
      // Single pass without allocating/sorting all 9k+ posts on every mount/hydration.
      let day = null
      let bestDayTs = -Infinity
      for (let i = 0; i < posts.length; i++) {
        const p = posts[i]
        if (!ROMEO_RE.test(p.author)) continue
        const ts = p.timestamp || 0
        if (ts < bestDayTs) continue
        const found = extractDay(p.text)
        if (found) {
          day = found
          bestDayTs = ts
        }
      }
      if (!day) day = (isPartial && meta?.day) ? meta.day : brHistory.length

      return { br, profit, startBR, day, lastTs: last.timestamp, totalTourneys, sessionsCount, winRate, avgMTT }
    }

    if (!posts.length) return { startBR }
    const romeoByDate = posts
      .filter(p => ROMEO_RE.test(p.author))
      .sort((a,b) => (b.timestamp||0)-(a.timestamp||0))

    let day = null, br = null
    for (const p of romeoByDate) {
      if (!day) day = extractDay(p.text)
      if (br == null) br = p.brAfter ?? extractBR(p.text)
      if (day && br != null) break
    }
    const profit = br != null ? br - startBR : null
    return { day, br, profit, startBR, lastTs: romeoByDate[0]?.timestamp, totalTourneys: null }
  }, [posts, meta, isPartial])

  const [sidebarTopPeriod, setSidebarTopPeriod] = useState('all')

  // Period for marathon chart & tempo estimates — lifted up so progress bar can react.
  const [chartPeriod, setChartPeriod] = usePersistentState('rpt_chart_period', 'all', {
    serialize: String,
    deserialize: (raw) => (['all', 'week', 'month'].includes(raw) ? raw : 'all'),
  })

  const [paceBinSize, setPaceBinSize] = usePersistentState('rpt_pace_bin_size', PACE_BIN_SIZE, {
    serialize: String,
    deserialize: parsePaceBinSize,
  })
  // Both the progress bar and pace widget use the same calculation. Unrelated
  // feed/search/lightbox renders keep this result and the chart props stable.
  const pace = useMemo(() => computePaceMetrics({ meta, stats, period: chartPeriod, binSize: paceBinSize }), [meta, stats, chartPeriod, paceBinSize])

  // Session stats recomputed against the chart-period filter so МТТ/сессия
  // and % плюсовых react when the user toggles week/month/all.
  const periodStats = useMemo(() => {
    const hist = meta?.brHistory
    if (!hist?.length || chartPeriod === 'all') return null
    const now = Date.now() / 1000
    const cutoff = chartPeriod === 'week' ? now - 7*86400 : now - 30*86400
    const sorted = [...hist].sort((a,b)=>(a.timestamp||0)-(b.timestamp||0))
    const insideIdx = sorted.findIndex(h => (h.timestamp||0) >= cutoff)
    if (insideIdx < 0) return null
    const sub = sorted.slice(insideIdx)
    if (sub.length < 2) return null
    const startBR = meta?.startBankroll || 10000
    const positive = sub.filter((h, k) => historySessionProfit(h, sorted, insideIdx + k, startBR) > 0).length
    // cumulative-first, like every other MTT figure on the page
    let totalMTT = sub.reduce((s, h, k) => s + historySessionTournaments(h, sorted, insideIdx + k), 0)
    // average of the very rows the session chart plots; null while the chart
    // falls back to the whole archive, so the sidebar keeps the all-time value
    const allMttRows = buildSessionMttRows(sorted)
    const windowMttRows = pickSessionMttWindow(allMttRows, chartPeriod)
    const avgMTT = windowMttRows !== allMttRows ? Math.round(averageSessionMtt(windowMttRows)) : null
    const profit = sub.reduce((s, h, k) => s + historySessionProfit(h, sorted, insideIdx + k, startBR), 0)
    return {
      sessionsCount: sub.length,
      positiveSessions: positive,
      winRate: positive / sub.length,
      avgMTT,
      totalMTT: totalMTT || null,
      profit,
    }
  }, [meta, chartPeriod])

  const deferredSearch = useDeferredValue(search)
  const searchNeedle = useMemo(() => deferredSearch.trim().toLowerCase(), [deferredSearch])
  // A case-insensitive regex matches without building a lower-cased copy of
  // every post on every keystroke (about 3 MB of garbage and 10x the time).
  // Chromium throws "Regular expression too large" from 32,767 characters on,
  // so a pasted wall of text is searched the plain way.
  const matchesSearch = useMemo(() => {
    if (searchNeedle.length > 1000) return (text) => text.toLowerCase().includes(searchNeedle)
    const re = new RegExp(searchNeedle.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i')
    return (text) => re.test(text)
  }, [searchNeedle])

  const passesLikeRating = (p) => {
    if (favorites.has(p.author)) return true
    if (minLikes  && (p.likes||0)  < minLikes)  return false
    if (minRating && (p.rating||0) < minRating) return false
    return true
  }
  const passesFeedFilters = (p) => {
    const isRomeoPost = ROMEO_RE.test(p.author)

    if (lang !== 'ru') {
      if (!isRomeoPost) return false
      if (searchNeedle) {
        if (!matchesSearch(p.translations?.[lang] || p.text || '')) return false
      }
      return true
    }
    if (isIgnoredAuthor(ignored, p.author)) return false
    if (romeoOnly && !isRomeoPost) return false
    if (favorites.has(p.author)) return true
    if (searchNeedle && !matchesSearch(p.text || '')) return false
    return passesLikeRating(p)
  }

  // hotPosts — для сайдбара "Больше всего плюсиков"
  // During initial progressive bootstrap (`isPartial`), merge the separate
  // `topPosts` slice here ONLY so the sidebar top list is accurate from frame 1
  // without polluting chronological feeds or ActivityChart.
  const hotPosts = useMemo(() => {
    const minHotLikes = Math.max(minLikes, 1)
    const out = []
    const seen = isPartial && topPosts?.length ? new Set() : null
    const pushIfHot = (p) => {
      if (seen) {
        if (seen.has(p.id)) return
        seen.add(p.id)
      }
      if (isIgnoredAuthor(ignored, p.author)) return // top list never shows ignored
      if (lang === 'ru' && !favorites.has(p.author)) {
        if (minRating && (p.rating || 0) < minRating) return
        if ((p.likes || 0) < minHotLikes) return
      }
      out.push(p)
    }
    for (let i = 0; i < posts.length; i++) pushIfHot(posts[i])
    if (isPartial && topPosts?.length) {
      for (let i = 0; i < topPosts.length; i++) pushIfHot(topPosts[i])
    }
    return out.sort((a, b) => (b.likes || 0) - (a.likes || 0))
  }, [posts, topPosts, isPartial, ignored, favorites, minLikes, minRating, lang])

  const sidebarTopList = useMemo(() => {
    if (lang !== 'ru' || !hotPosts.length) return []
    const now = Date.now() / 1000
    const cutoff = sidebarTopPeriod === 'day' ? now - 86400
      : sidebarTopPeriod === 'week' ? now - 604800
      : sidebarTopPeriod === 'month' ? now - 2592000
      : 0
    const out = []
    for (let i = 0; i < hotPosts.length && out.length < 10; i++) {
      const p = hotPosts[i]
      if ((p.timestamp || 0) >= cutoff) out.push(p)
    }
    return out
  }, [hotPosts, sidebarTopPeriod, lang])

  const mobileTopList = useMemo(() => sidebarTopList.slice(0, 7), [sidebarTopList])

  const newestPostTs = useMemo(() => {
    let maxTs = 0
    for (let i = 0; i < posts.length; i++) {
      const ts = (posts[i].timestamp || 0) * 1000
      if (ts > maxTs) maxTs = ts
    }
    return maxTs
  }, [posts])

  const forumAuthorCount = useMemo(() => {
    if (isPartial && totalAuthors != null) return totalAuthors
    const authors = new Set()
    for (let i = 0; i < posts.length; i++) {
      const author = (posts[i].author || '').trim()
      if (author) authors.add(author.toLowerCase())
    }
    return authors.size
  }, [posts, isPartial, totalAuthors])

  const feedPosts = useMemo(() =>
    posts
      .filter(passesFeedFilters)
      .sort((a,b) => {
        if (sortBy==='date_desc') return (b.timestamp||0)-(a.timestamp||0)
        if (sortBy==='date_asc')  return (a.timestamp||0)-(b.timestamp||0)
        if (sortBy==='likes')     return (b.likes||0)-(a.likes||0)
        return 0
      }),
  [posts, favorites, ignored, lang, minLikes, minRating, romeoOnly, searchNeedle, sortBy])

  const totalPages = Math.max(1, Math.ceil(feedPosts.length / perPage))
  // The page the reader actually sees. `page` goes stale whenever the feed
  // shrinks under it (language switch, poll, ignore, ...), so slicing and the
  // paginator read this clamped value, never the raw state.
  const safePage = Math.min(Math.max(1, page), totalPages)

  // The reading position may be restored once, for the first non-empty feed,
  // and only while the reader has not navigated (changed a filter or tab) yet.
  const readPosRestoredRef = useRef(false)
  const navigatedRef = useRef(false)

  // New search / sort / filters describe a different list, so start at page 1.
  // Favorites, ignores, language and polling only change the list under the
  // reader: the page stays and is clamped to totalPages instead.
  const feedFiltersRef = useRef([searchNeedle, sortBy, romeoOnly, minLikes, minRating])
  useEffect(() => {
    const next = [searchNeedle, sortBy, romeoOnly, minLikes, minRating]
    const changed = next.some((v, i) => v !== feedFiltersRef.current[i])
    feedFiltersRef.current = next
    if (!changed) return
    navigatedRef.current = true
    setPage(1)
  }, [searchNeedle, sortBy, romeoOnly, minLikes, minRating])

  // Keep the stored page valid too, so a stale value cannot resurface later
  // (language switched back, favorites toggled, ...). An empty feed keeps it.
  // Functional update: in the commit where a filter change also queued
  // setPage(1) above, this clamp must apply to that 1, not to the stale page.
  useEffect(() => {
    if (feedPosts.length && page !== safePage) setPage(p => Math.min(Math.max(1, p), totalPages))
  }, [feedPosts.length, page, safePage, totalPages])

  // Восстанавливаем позицию чтения — один раз, когда посты впервые появились.
  // While only the recent bootstrap slice is in memory, only restore under
  // `date_desc` (where tail indices match the full archive); otherwise wait for
  // full archive hydration so `date_asc` / `likes` never lock onto a wrong page.
  useEffect(() => {
    if (readPosRestoredRef.current || !feedPosts.length) return
    if (navigatedRef.current || !readPos.feed) {
      readPosRestoredRef.current = true
      return
    }
    if (isPartial && sortBy !== 'date_desc') return
    const idx = feedPosts.findIndex(p => p.id === readPos.feed)
    if (idx !== -1) {
      readPosRestoredRef.current = true
      setPage(Math.floor(idx / perPage) + 1)
    } else if (!isPartial) {
      readPosRestoredRef.current = true
    }
  }, [feedPosts.length, isPartial, sortBy]) // guarded by readPosRestoredRef: runs until resolved or full archive loaded

  const pagedPosts = useMemo(() =>
    feedPosts.slice((safePage-1)*perPage, safePage*perPage),
  [feedPosts, safePage, perPage])

  const goPage = p => {
    navigatedRef.current = true
    setPage(p)
    // After React commits the new page, like goToPost: a smooth scroll started
    // inside this click handler was cancelled by the commit in WebKit about
    // every other time, leaving the reader at the bottom of the old page.
    requestAnimationFrame(() => requestAnimationFrame(() => {
      const filterBar = document.querySelector('.filter-bar')
      if (filterBar) scrollToJumpTarget(filterBar)
    }))
  }

  // Сохраняем позицию чтения (no-op when unchanged to avoid re-renders & storage writes on hover)
  const saveReadPos = useCallback((tab, postId) => {
    setReadPos(prev => (prev[tab] === postId ? prev : { ...prev, [tab]: postId }))
  }, [setReadPos])

  const goToPost = useCallback((p) => {
    if (!p?.id) return
    const doScroll = () => {
      const el = document.getElementById(`post-${p.id}`)
      if (!el) return
      // Post top just under the sticky header stack, not centered
      scrollToJumpTarget(el)
      el.classList.remove('post-highlight')
      void el.offsetWidth // reflow so animation restarts
      el.classList.add('post-highlight')
      setTimeout(() => el.classList.remove('post-highlight'), 2400)
    }
    if (activeTab !== 'feed') setActiveTab('feed')
    const idx = feedPosts.findIndex(x => x.id === p.id)
    if (idx !== -1) {
      const targetPage = Math.floor(idx / perPage) + 1
      if (targetPage !== safePage) setPage(targetPage)
    } else {
      const safeUrl = safeHttpUrl(p.url)
      if (safeUrl) {
        // Hidden by the current feed filters (min likes/rating, search, Romeo only):
        // nothing in the feed to scroll to, so open the post on the forum instead
        // of leaving a clickable row that does nothing.
        window.open(safeUrl, '_blank', 'noopener,noreferrer')
        return
      }
    }
    // Double rAF lets React commit the page/tab change before we measure
    requestAnimationFrame(() => requestAnimationFrame(doScroll))
  }, [activeTab, feedPosts, perPage, safePage])

  // The hook reports every unseen id, but minLikes / romeoOnly / ignored /
  // search / language can keep a new post out of the feed. Count and jump to
  // only the ones the reader can actually see, in feed order.
  const newInFeed = useMemo(() => {
    if (!newPostIds.length) return { count: 0, firstIdx: -1 }
    const fresh = new Set(newPostIds)
    let count = 0
    let firstIdx = -1
    feedPosts.forEach((p, i) => {
      if (!fresh.has(p.id)) return
      count += 1
      if (firstIdx === -1) firstIdx = i
    })
    return { count, firstIdx }
  }, [newPostIds, feedPosts])

  // Only the bubble calls this, and it renders while newInFeed.count > 0, which
  // means at least one new post is in feedPosts (firstIdx !== -1). Posts the
  // filters hide never reach it: count ignores them, so there is nothing to dismiss.
  const goToNewPosts = useCallback(() => {
    // The first new post in current feedPosts order
    const firstNewIdx = newInFeed.firstIdx
    if (firstNewIdx === -1) return
    const targetPage = Math.floor(firstNewIdx / perPage) + 1
    setPage(targetPage)
    // Mark as seen
    clearNewPosts(posts)
    // Scroll to the post after page renders (double rAF matches goPage/goToPost)
    const postId = feedPosts[firstNewIdx].id
    requestAnimationFrame(() => requestAnimationFrame(() => {
      const el = document.getElementById(`post-${postId}`)
      if (el) scrollToJumpTarget(el)
    }))
  }, [clearNewPosts, newInFeed, feedPosts, perPage, posts])

  // A tab switch resets the feed to page 1. navigatedRef also keeps the one-time
  // reading-position restore from overriding that if the posts load afterwards.
  const switchTab = (tab) => {
    setActiveTab(tab)
    navigatedRef.current = true
    setPage(1)
    mobileMenuRef.current?.removeAttribute('open')
  }

  const toggleFav = useCallback(author => {
    if (!author) return
    setFavorites(prev => {
      const next = new Set(prev)
      next.has(author) ? next.delete(author) : next.add(author)
      return next
    })
  }, [setFavorites])

  const addIgnore = useCallback(name => {
    if (!name?.trim()) return
    setIgnored(prev => addIgnoredAuthor(prev, name))
    setIgnoreInput('')
  }, [setIgnored])

  const removeIgnore = useCallback(name => {
    setIgnored(prev => removeIgnoredAuthor(prev, name))
  }, [setIgnored])

  // ── ANIMATED COUNTER ─────────────────────────────────────────────────────
  // A bankroll of exactly 0 is a real report, not a missing one: `||` would swap
  // it for meta.bankroll and show that beside the profit computed from the 0.
  const brVal  = stats?.br ?? meta?.bankroll ?? 0
  // Remember the last BR the user saw on their previous visit, so the animation
  // starts from that value (not from marathon start) and highlights only what
  // changed since then. Captured once on mount; persisted after each animation.
  const [lastSeenBR, setLastSeenBR] = usePersistentState('rpt_last_seen_br', null, {
    serialize: (value) => (value == null ? '' : String(value)),
    deserialize: (raw) => {
      const value = parseFloat(raw)
      return Number.isFinite(value) ? value : null
    },
  })
  // Real BR trajectory for the hero counter, sliced to "since last visit".
  // If we have no prior seen value, we replay the full marathon from start.
  const brPath = useMemo(() => {
    const hist = meta?.brHistory
    if (!hist?.length || !brVal) return null
    const sorted = [...hist].sort((a, b) => (a.timestamp || 0) - (b.timestamp || 0))
    const full = [stats?.startBR || 10000, ...sorted.map(h => h.brAfter)]
    if (lastSeenBR == null) return full
    if (lastSeenBR === brVal) return [brVal]
    // Find waypoint closest by value to lastSeenBR and animate from there.
    let closestIdx = 0, best = Infinity
    for (let i = 0; i < full.length; i++) {
      const d = Math.abs(full[i] - lastSeenBR)
      if (d < best) { best = d; closestIdx = i }
    }
    if (closestIdx >= full.length - 1) return [lastSeenBR, brVal]
    return [lastSeenBR, ...full.slice(closestIdx + 1)]
  }, [meta, stats?.startBR, lastSeenBR, brVal])
  // Delta-aware dramatism: tiny change → slow + dramatic, big change → fast scrub.
  const brDuration = useMemo(() => {
    if (lastSeenBR == null || !brVal) return 4200
    const ratio = Math.abs(brVal - lastSeenBR) / brVal
    if (ratio < 0.005) return 5200
    if (ratio < 0.03)  return 4000
    if (ratio < 0.1)   return 3000
    return 2200
  }, [lastSeenBR, brVal])
  useEffect(() => {
    if (!brVal || lastSeenBR === brVal) return
    const t = setTimeout(() => {
      setLastSeenBR(brVal)
    }, brDuration + 250)
    return () => clearTimeout(t)
  }, [brVal, lastSeenBR, brDuration, setLastSeenBR])

  const startBrRefVal = stats.startBR || 10000
  const renderHeroBr = useCallback((v) => {
    const up = v >= startBrRefVal
    const color = up ? 'var(--green-hi)' : 'var(--red2)'
    const glow  = up ? 'rgba(102,187,106,.28)' : 'rgba(239,83,80,.28)'
    return (
      <span style={{
        color,
        fontFamily:"'Roboto Mono',ui-monospace,monospace",
        fontVariantNumeric:'tabular-nums',
        fontWeight:700,
        letterSpacing:'-0.02em',
        textShadow:`0 0 14px ${glow}`,
        transition:'color .2s, text-shadow .2s',
      }}>
        {fmtExact(v)}
      </span>
    )
  }, [startBrRefVal])
  const renderMobileBr = useCallback((v) => {
    const up = v >= startBrRefVal
    const color = up ? 'var(--green-hi)' : 'var(--red2)'
    const glow  = up ? 'rgba(102,187,106,.28)' : 'rgba(239,83,80,.28)'
    return <span style={{color,fontVariantNumeric:'tabular-nums',letterSpacing:'-0.02em',textShadow:`0 0 12px ${glow}`,transition:'color .2s, text-shadow .2s'}}>{fmtExact(v)}</span>
  }, [startBrRefVal])

  return (
    <>
      {lightbox && (
        <div className="lightbox" role="dialog" aria-modal="true" aria-label={t('lightbox_label')}
          onClick={()=>setLightbox(null)}>
          <button type="button" className="lightbox-close" aria-label={t('close')} ref={lightboxCloseRef}
            onKeyDown={e => { if (e.key === 'Tab') e.preventDefault() }}
            onClick={()=>setLightbox(null)}>✕</button>
          <img src={lightbox} alt=""/>
        </div>
      )}


      <header className="topbar">
        <div className="topbar-inner">
          <div className="logo">
            <div className="logo-badge" style={{padding:0,width:32,height:32,overflow:'hidden',borderRadius:6,display:'flex',alignItems:'center',justifyContent:'center'}}>
              <img src="/gt-icon.png" alt="GT"
                width={32} height={32} decoding="async" style={{width:32,height:32,objectFit:'contain',borderRadius:6}}
                onError={e=>{e.target.style.display='none'}}/>
            </div>
            <div>
              <h1 className="logo-text">RomeoPro Marathon</h1>
              <div className="logo-sub">{t('marathon_sub')}</div>
            </div>
          </div>
          <nav className="topbar-tabs" aria-label={t('nav_primary')}>
            {[['feed',t('tab_feed')],['settings',t('tab_settings')]].map(([id,label])=>(
              <button type="button" key={id} className={`topbar-tab ${activeTab===id?'active':''}`}
                aria-current={activeTab===id?'page':undefined} onClick={()=>switchTab(id)}>{label}</button>
            ))}
          </nav>
          <div className="topbar-right">
            <button type="button" className="theme-toggle" onClick={()=>setTheme(tv=>tv==='dark'?'light':'dark')}
              title={theme==='dark'?t('theme_light'):t('theme_dark')}
              aria-label={theme==='dark'?t('theme_light'):t('theme_dark')}>
              {theme==='dark'?'☀️':'🌙'}
            </button>
            <div className="lang-switch" role="group" aria-label={t('lang_title')}>
              {['ru','en','es'].map(code => (
                <button type="button" key={code} aria-pressed={lang===code}
                  className={'lang-switch-btn'+(lang===code?' active':'')}
                  onClick={()=>setLang(code)}>
                  {code.toUpperCase()}
                </button>
              ))}
            </div>
            <details className="mobile-menu" ref={mobileMenuRef}>
              <summary aria-label={t('menu')}>
                <span aria-hidden="true">•••</span>
                <span className="sr-only">{t('menu')}</span>
              </summary>
              <div className="mobile-menu-panel">
                <nav className="mobile-menu-nav" aria-label={t('nav_primary')}>
                  {[['feed',t('tab_feed')],['settings',t('tab_settings')]].map(([id,label])=>(
                    <button type="button" key={id} className={activeTab===id?'active':''}
                      aria-current={activeTab===id?'page':undefined} onClick={()=>switchTab(id)}>{label}</button>
                  ))}
                </nav>
                <button type="button" className="mobile-menu-action" onClick={()=>{
                  setTheme(tv=>tv==='dark'?'light':'dark')
                  mobileMenuRef.current?.removeAttribute('open')
                }}>
                  <span aria-hidden="true">{theme==='dark'?'☀️':'🌙'}</span>
                  {theme==='dark'?t('theme_light'):t('theme_dark')}
                </button>
                <div className="mobile-menu-languages" role="group" aria-label={t('lang_title')}>
                  {['ru','en','es'].map(code => (
                    <button type="button" key={code} className={lang===code?'active':''} aria-pressed={lang===code}
                      onClick={()=>{
                        setLang(code)
                        mobileMenuRef.current?.removeAttribute('open')
                      }}>{code.toUpperCase()}</button>
                  ))}
                </div>
              </div>
            </details>
          </div>
        </div>
      </header>

      {/* PROGRESS BAR */}
      {!loading && !!stats?.br && (() => {
        const target = MARATHON_TARGET
        const raw = stats.br / target * 100
        const pct = Math.max(0, Math.min(100, raw))
        const remaining = Math.max(0, target - stats.br)

        const isLosing = pace?.rate != null && pace.rate < 0
        const mttNeeded = pace?.finishMTT || null
        const mttToBust = pace?.bustMTT || null
        const dollarPerMTT = pace?.rate ?? null
        const tempoLabel = isLosing
          ? (chartPeriod === 'week' ? t('tempo_week_neg')
           : chartPeriod === 'month' ? t('tempo_month_neg')
           : t('tempo_now_neg'))
          : (chartPeriod === 'week' ? t('tempo_week')
           : chartPeriod === 'month' ? t('tempo_month')
           : t('tempo_now'))
        const tempoTitle = isLosing
          ? t('losing_warning')
          : (chartPeriod === 'all'
            ? t('tempo_tooltip_all')
            : t(chartPeriod==='week' ? 'tempo_tooltip_period_week' : 'tempo_tooltip_period_month'))
        return (
          <div className="marathon-progress">
            <div className="marathon-progress-inner">
              <div className="marathon-progress-main">
                <div className="marathon-progress-label">
                  <span>{t('progress_to')}</span><b>{pct.toFixed(2)}%</b>
                </div>
                <div className="marathon-progress-track" role="meter" aria-valuemin="0" aria-valuemax="100" aria-valuenow={Number(pct.toFixed(2))} aria-label={`${t('progress_to')}: ${pct.toFixed(2)}%`}>
                  <div className="marathon-progress-fill" style={{width:`${pct}%`}}/>
                </div>
              </div>
              <div className="marathon-progress-side">
                <div className="mps-item">
                  <span className="mps-label">{t('left')}</span>
                  <span className="mps-value">{fmtInt(remaining)}$</span>
                </div>
                {(mttNeeded || mttToBust || pace?.empty) && <>
                  <div className="mps-divider"/>
                  <div className="mps-item">
                    <span className="mps-label">{tempoLabel}</span>
                    <span className="mps-value-row">
                      {pace?.empty
                        ? <span className="mps-value" title={t(pace.few ? 'pace_empty_few' : 'pace_empty_period')}>—</span>
                        : <TempoValue target={mttNeeded || mttToBust} title={tempoTitle}/>}
                      {dollarPerMTT != null && (
                        <span className="mps-rate-inline" title={isLosing ? t('losing_warning') : t('dollar_per_mtt_title')}>
                          {(() => {
                            return formatDollarPerMTT(dollarPerMTT, t('mtt_unit_singular'))
                          })()}
                        </span>
                      )}
                    </span>
                  </div>
                </>}
              </div>
            </div>
          </div>
        )
      })()}

      {(error || retrying) && !loading && hasData && (
        <div className="load-error-strip" role="alert">
          <span className="load-error-strip-text">{t('refresh_failed')}</span>
          <button type="button" className="btn-sm" disabled={retrying} onClick={retryRefresh}>{t('retry')}</button>
          <button type="button" className="load-error-strip-close" aria-label={t('close')}
            onClick={() => { setRetrying(false); dismissError() }}>×</button>
        </div>
      )}

      {error && !loading && !hasData
        ? (
        <div className="loading" style={{display:'flex',flexDirection:'column',gap:12,alignItems:'center',textAlign:'center'}}>
          <div style={{fontWeight:700,color:'var(--white)'}}>{t('load_failed_title')}</div>
          <div style={{maxWidth:420,color:'var(--dim2)',lineHeight:1.6}}>{t('load_failed_body')}</div>
          <button className="btn-sm" onClick={() => refresh().catch(() => {})}>{t('retry')}</button>
        </div>
        )
        : loading
        ? <div className="loading">{t('loading')}</div>
        : (
        <main className={`page ${activeTab==='settings'?'wide':''}`}>
          <div>
            {/* HERO */}
            {activeTab==='feed' && <div className="hero">
              <div className="hero-top">
                <div className="hero-avatar" data-avatar-initial="R">
                  <img src={ROMEO_AVATAR}
                    alt="Romeopro" width={56} height={56} decoding="async" onError={avatarError}/>
                </div>
                <div style={{flex:1, minWidth:0, overflow:'hidden'}}>
                  <div className="hero-name">Romeopro <span className="hero-badge">{t('hero_badge')}</span></div>
                  <div className="hero-desc">
                    From Hero to Zero · <a href="https://forum.gipsyteam.ru/index.php?viewtopic=181676"
                      target="_blank" rel="noreferrer" style={{color:'var(--dim2)'}}>GipsyTeam</a>
                    {!!stats.lastTs && <span className="hero-lastpost"><span className="hero-sep"> · </span>{t('last_post')}: <span className="hero-lastpost-date">{fmtDateTimeLang(stats.lastTs, lang)}</span></span>}
                  </div>
                </div>
              </div>
              <div className="hero-stats">
                <div className="hstat">
                  <div className="hstat-label">{t('hs_br')}</div>
                  <div className="hstat-value br-anim">
                    <AnimatedValue
                      target={brVal}
                      path={brPath}
                      duration={brDuration}
                      format={fmtExact}
                      render={renderHeroBr}
                    />
                  </div>
                  <div className="hstat-sub">{t('hs_start')}: {fmtExact(stats.startBR)}</div>
                </div>
                <div className="hstat">
                  <div className="hstat-label">{t('hs_profit')}</div>
                  <div className={`hstat-value ${!stats.profit?'':stats.profit>=0?'green':'red'}`}>
                    {fmtExactSigned(stats.profit)}
                  </div>
                </div>
                <div className="hstat">
                  <div className="hstat-label">{t('hs_day')}</div>
                  <div className="hstat-value gold">#{stats.day||meta?.day||'—'}</div>
                  <div className="hstat-sub">{t('hs_since')}</div>
                </div>
                <div className="hstat">
                  <div className="hstat-label">{t('hs_tourneys')}</div>
                  <div className="hstat-value">{fmtInt(meta?.totalTournaments ?? 3565)}</div>
                  <div className="hstat-sub">{t('hs_all_marathon')}</div>
                </div>
              </div>
            </div>}

            {/* ЛЕНТА */}
            {activeTab==='feed' && <>
              {/* Mobile-only stats strip */}
              <div className="mobile-stats">
                {[
                  [t('sr_br'),
                    <AnimatedValue key="br-anim" target={brVal} path={brPath} duration={brDuration}
                      format={fmtExact}
                      render={renderMobileBr}/>,
                    ''],
                  (() => {
                    const pv = periodStats?.profit ?? stats.profit
                    return [t('sr_profit') + (periodStats?.profit != null ? '*' : ''),
                      fmtExactSigned(pv), !pv?'':pv>=0?'green':'red']
                  })(),
                  [t('sr_day'), `#${stats.day||meta?.day||'—'}`, 'gold'],
                  [t('sr_mtt_short') + (periodStats?.totalMTT != null ? '*' : ''),
                    fmtInt(periodStats?.totalMTT ?? meta?.totalTournaments ?? 3565), ''],
                  (periodStats?.avgMTT ?? stats.avgMTT) != null && [
                    t('sr_avg') + (periodStats?.avgMTT != null ? '*' : ''),
                    fmtInt(periodStats?.avgMTT ?? stats.avgMTT),
                    '',
                  ],
                  (periodStats?.winRate ?? stats.winRate) != null && [
                    t('sr_winrate') + (periodStats?.winRate != null ? '*' : ''),
                    `${Math.round((periodStats?.winRate ?? stats.winRate)*100)}%`,
                    '',
                  ],
                ].filter(Boolean).map(([k,v,cls])=>(
                  <div key={k} className="mobile-stat">
                    <div className="mobile-stat-label">{k}</div>
                    <div className={`mobile-stat-value ${cls}`}>{v}</div>
                  </div>
                ))}
              </div>
              {periodStats && (
                <div className="mobile-stats-note">{t('stats_note_filter')} ({t(chartPeriod==='week'?'period_week':'period_month')})</div>
              )}
              <MarathonChart posts={meta?.brHistory?.length ? EMPTY_POSTS : posts} meta={meta} startBR={stats.startBR} setLightbox={setLightbox}
                period={chartPeriod} setPeriod={setChartPeriod} lang={lang} t={t} light={theme === 'light'}/>
              {/* Mobile-only: sidebar is hidden <=980px, so surface the FF banner here in the feed */}
              {isNarrow && <div className="ff-banner-mobile-slot"><FirstFundBanner t={t}/></div>}
              <PaceWidget pace={pace} period={chartPeriod} setPeriod={setChartPeriod} binSize={paceBinSize} setBinSize={setPaceBinSize} lang={lang} t={t} light={theme === 'light'}/>
              <SessionMttChart meta={meta} period={chartPeriod} lang={lang} t={t}/>
              {/* Mobile-only top posts */}
              {lang==='ru' && hotPosts.length > 0 && (() => {
                const periodKeys = ['day', 'week', 'month', 'all']
                const labels = { day:t('filter_day'), week:t('filter_week'), month:t('filter_month'), all:t('filter_all_short') }
                return (
                  <div className="mobile-top-posts">
                    <div className="mobile-top-header">
                      <span>{t('mobile_top_label')}</span>
                      <div className="mobile-top-periods">
                        {periodKeys.map(k => (
                          <button type="button" key={k} onClick={()=>setSidebarTopPeriod(k)}
                            className={`mobile-top-period ${sidebarTopPeriod===k?'active':''}`}
                            aria-pressed={sidebarTopPeriod===k}>
                            {labels[k]}
                          </button>
                        ))}
                      </div>
                    </div>
                    <div className="mobile-top-list">
                      {mobileTopList.length === 0 && <div className="mobile-top-empty">{t('top_period_empty')}</div>}
                      {mobileTopList.map((p, i) => (
                        <a key={p.id||i} href={safeHttpUrl(p.url) || '#'} target="_blank" rel="noopener noreferrer" className="mobile-top-item">
                          <span className="mobile-top-rank">{i+1}</span>
                          <div className="mobile-top-body">
                            <span className="mobile-top-author">{p.author}</span>
                            <span className="mobile-top-text">{topPostPreview(p, t('image_caption')).substring(0,120) || `→ ${FORUM_WORD[lang] || 'forum'}`}</span>
                          </div>
                          <span className="mobile-top-likes">+{p.likes}</span>
                        </a>
                      ))}
                    </div>
                  </div>
                )
              })()}
              <FilterBar
                sortBy={sortBy} setSortBy={setSortBy}
                search={search} setSearch={setSearch}
                showSearch={showSearch} setShowSearch={setShowSearch}
                romeoOnly={romeoOnly} setRomeoOnly={setRomeoOnly}
                minLikes={minLikes} setMinLikes={setMinLikes}
                minRating={minRating} setMinRating={setMinRating}
                count={feedPosts.length} countPending={isPartial} showSort={true} t={t} lang={lang}
              />
              {newInFeed.count > 0 && activeTab === 'feed' && (
                <button className="new-posts-bubble" onClick={goToNewPosts}>
                  {newInFeed.count} {lang==='ru' ? plural(newInFeed.count, [t('new_posts_badge_singular'), t('new_posts_badge_few'), t('new_posts_badge_many')]) : (newInFeed.count === 1 ? t('new_posts_badge_singular') : t('new_posts_badge_many'))}!
                </button>
              )}
              {feedPosts.length===0
                ? <div className="empty-state">{isPartial ? t('archive_loading') : t('empty_no_posts_filters')}</div>
                : <>
                  <Paginator page={safePage} totalPages={totalPages} onPage={goPage}
                    perPage={perPage} onPerPage={setPerPage} total={feedPosts.length} partial={isPartial} lang={lang} />
                  {pagedPosts.map((p,i)=>(
                    <div key={p.id||p.url} id={`post-${p.id}`} className="jump-target"
                      onMouseEnter={()=>{ if(i===pagedPosts.length-1) saveReadPos('feed',p.id) }}>
                      <PostCard p={p}
                        favorites={favorites} onFav={toggleFav}
                        onIgnore={addIgnore} setLightbox={setLightbox} lang={lang}/>
                    </div>
                  ))}
                  <Paginator page={safePage} totalPages={totalPages} onPage={goPage}
                    perPage={perPage} onPerPage={setPerPage} total={feedPosts.length} partial={isPartial} lang={lang} />
                  {/* the older days are not here yet: the chart would show them as days without posts */}
                  {lang==='ru' && !isPartial && <ActivityChart posts={posts}
                    favorites={favorites} ignored={ignored} onFav={toggleFav}
                    onIgnore={addIgnore} onUnignore={removeIgnore} setLightbox={setLightbox}
                    minLikes={minLikes}
                    minRating={minRating}
                    search={search} onPostClick={goToPost} lang={lang} t={t}/>}
                </>
              }
            </>}

            {/* НАСТРОЙКИ */}
            {activeTab==='settings' && (
              <SettingsPanel theme={theme} setTheme={setTheme} lang={lang} setLang={setLang}
                sortBy={sortBy} setSortBy={setSortBy} ignored={ignored} removeIgnore={removeIgnore}
                ignoreInput={ignoreInput} setIgnoreInput={setIgnoreInput} addIgnore={addIgnore} t={t}/>
            )}
          </div>

          {/* SIDEBAR */}
          {activeTab!=='settings' && (
            <aside className="sidebar" aria-label={t('sidebar_label')}>
              <div className="sblock">
                <div className="sblock-title">📊 {t('stats')}</div>
                <div className="sblock-body">
                  {[
                    [t('sr_day'), <span key="d" className="srow-val gold">#{stats.day||meta?.day||'—'}</span>],
                    [t('sr_tourneys') + (periodStats?.totalMTT != null ? '*' : ''),
                      <span key="mtt" className="srow-val"
                        title={periodStats?.totalMTT != null ? t(chartPeriod==='week'?'for_period_week':'for_period_month') : undefined}>
                        {fmtInt(periodStats?.totalMTT ?? meta?.totalTournaments ?? 3565)}
                      </span>],
                    (periodStats?.avgMTT ?? stats.avgMTT) != null && [
                      t('sr_avg') + (periodStats?.avgMTT != null ? '*' : ''),
                      <span key="avg" className="srow-val" title={periodStats?.avgMTT != null ? t(chartPeriod==='week'?'for_period_week':'for_period_month') : undefined}>
                        {fmtInt(periodStats?.avgMTT ?? stats.avgMTT)}
                      </span>,
                    ],
                    (periodStats?.winRate ?? stats.winRate) != null && [
                      t('sr_winrate') + (periodStats?.winRate != null ? '*' : ''),
                      <span key="wr" className="srow-val"
                        title={periodStats
                          ? `${periodStats.positiveSessions} / ${periodStats.sessionsCount}`
                          : `${Math.round(stats.winRate*stats.sessionsCount)} / ${stats.sessionsCount}`}>
                        {Math.round((periodStats?.winRate ?? stats.winRate)*100)}%
                      </span>,
                    ],
                  ].filter(Boolean).map(([k,v])=>(
                    <div key={k} className="srow"><span className="srow-key">{k}</span>{v}</div>
                  ))}
                  {periodStats && (
                    <div className="srow-note">{t('stats_note_filter')} ({t(chartPeriod==='week'?'period_week':'period_month')})</div>
                  )}
                </div>
              </div>

              {!isNarrow && <FirstFundBanner t={t}/>}

              <div className="sblock">
                <div className="sblock-title">🧵 {t('forum_stats')}</div>
                <div className="sblock-body">
                  {[
                    [t('sr_posts'), <span key="p" className="srow-val">{fmtInt(isPartial && meta?.totalPosts ? meta.totalPosts : posts.length)}</span>],
                    [t('sr_authors'), <span key="a" className="srow-val">{fmtInt(forumAuthorCount)}</span>],
                    [t('sr_top'), <span key="l" className="srow-val">{hotPosts[0]?`+${hotPosts[0].likes}`:'—'}</span>],
                  ].map(([k,v])=>(
                    <div key={k} className="srow"><span className="srow-key">{k}</span>{v}</div>
                  ))}
                </div>

                {lang==='ru' && hotPosts.length>0 && (() => {
                  const sideTopPeriod = sidebarTopPeriod
                  const periodKeys = ['day', 'week', 'month', 'all']
                  const labels = { day:t('filter_day'), week:t('filter_week'), month:t('filter_month'), all:t('filter_always') }
                  return (
                    <>
                      <div className="forum-top-head">
                        <span>{t('top_likes_header')}</span>
                        <div className="forum-top-periods">
                          {periodKeys.map(k => (
                            <button type="button" key={k} onClick={()=>setSidebarTopPeriod(k)}
                              aria-pressed={sideTopPeriod===k}
                              style={{background:sideTopPeriod===k?'var(--red)':'var(--bg3)',border:'1px solid '+(sideTopPeriod===k?'var(--red)':'var(--border2)'),borderRadius:4,color:sideTopPeriod===k?'#fff':'var(--dim2)',fontSize:10,padding:'3px 7px',cursor:'pointer',fontFamily:'inherit',fontWeight:600}}>
                              {labels[k]}
                            </button>
                          ))}
                        </div>
                      </div>
                      {sidebarTopList.length === 0
                        ? <div className="forum-top-empty">{t('top_period_empty')}</div>
                        : <SidebarTopList posts={sidebarTopList} setLightbox={setLightbox} lang={lang} t={t}/>}
                    </>
                  )
                })()}
              </div>

              {ignored.size>0 && (
                <div className="sblock">
                  <div className="sblock-title">🚫 {t('settings_ignore_short')} ({ignored.size})</div>
                  <div className="sblock-body" style={{display:'flex',flexWrap:'wrap',gap:5}}>
                    {[...ignored].map(n=>(
                      <span key={n} style={{background:'var(--bg3)',border:'1px solid var(--border)',borderRadius:12,padding:'2px 8px',fontSize:11,display:'flex',gap:4,alignItems:'center'}}>
                        {n}
                        <button style={{background:'none',border:'none',cursor:'pointer',color:'var(--dim)',fontSize:11,padding:0}} onClick={()=>removeIgnore(n)} aria-label={`${t('settings_remove_author')}: ${n}`}>✕</button>
                      </span>
                    ))}
                  </div>
                </div>
              )}

              <div className="sblock">
                <div className="sblock-title">🔗 {t('settings_links')}</div>
                <div className="sblock-body" style={{display:'flex',flexDirection:'column',gap:8}}>
                  <a href="https://forum.gipsyteam.ru/index.php?viewtopic=181676" target="_blank" rel="noreferrer" style={{fontSize:12}}>→ {t('settings_forum_thread')}</a>
                  <a href="https://github.com/loremcdmx/romeoprotracker" target="_blank" rel="noreferrer" style={{fontSize:12}}>→ {t('settings_source')}</a>
                </div>
              </div>
            </aside>
          )}
        </main>
      )}

      {/* FOOTER */}
      {!loading && (
        <footer style={{
          maxWidth:1480,margin:'0 auto',padding:'24px 16px 40px',
          borderTop:'1px solid var(--border)',marginTop:8,
        }}>
          <div style={{display:'flex',flexWrap:'wrap',gap:24,alignItems:'flex-start',justifyContent:'space-between'}}>
            {/* Левая часть — версия и автор */}
            <div>
              <div style={{fontSize:11,color:'var(--dim)',fontFamily:"'Roboto Mono',monospace",marginBottom:4}}>
                <span style={{color:'var(--dim2)',fontWeight:600}}>RomeoPro Marathon</span>
                {' '}
                  <span style={{color:'var(--dim)'}}>{appVersionLabel}</span>
              </div>
              <div className="footer-credit">
                <span className="footer-credit-prefix">{t('footer_made')}</span>
                <a className="footer-credit-author" href="https://t.me/loremnopoker" target="_blank" rel="noopener noreferrer">LoremCDMX</a>
              </div>
              <FooterFreshness meta={meta} newestPostTs={newestPostTs} lang={lang} t={t}/>
            </div>

            {/* Правая часть — чейнджлог */}
            {lang==='ru' && <div style={{maxWidth:420}}>
              <div style={{fontSize:10,color:'var(--dim)',textTransform:'uppercase',letterSpacing:'.1em',marginBottom:8,fontWeight:600}}>
                {t('footer_changelog')}
              </div>
              {[
                ['04.10', 'v1.14', 'Марафон по месяцам и дистанция в МТТ; шаг $/МТТ — 1/2/5/10k. Подпись тренда над графиком, среднее и автор выделены. Исправлены активность и плотные точки, ускорена лента. Меньше лишних подписей, удобнее на телефоне. FirstFund: $100M.'],
                ['20.08', 'v1.13', 'МТТ в подсказках, наведение и масштаб недели/месяца. График турниров за сессию. Улучшены светлая тема, клавиатура и переводы.'],
                ['02.07', 'v1.12', 'BR-апдейты отделены от дней; тренд — по полным отрезкам МТТ.'],
                ['23.05', 'v1.11', '$/МТТ: шаг 2k, тренд, неполные отрезки. Исправлены аватарки, favicon и мобильная верстка.'],
                ['09.05', 'v1.9', 'Крупный график на телефоне: точки по сессиям, разбивка в подсказках, рубежи на оси.'],
                ['19.04', 'v1.8', 'Подсказки рядом с точками, без дублей. Иконка МТТ.'],
                ['13.04', 'v1.7', 'Подсказки активности и топ-постов в границах экрана.'],
                ['13.04', 'v1.6', 'Карточки дней: картинки и переход к постам. Стабильные подсказки, посты без обрезки.'],
                ['11.04', 'v1.5', 'Неделя/месяц, избранное, игнор. Авторы в подсказках активности. Адаптивная верстка.'],
                ['09.04', 'v1.4', 'Автообновление и кнопка новых постов. График наверху.'],
                ['08.04', 'v1.3', 'Светлая тема и автообновление постов.'],
                ['07.04', 'v1.2', 'Анимация графика и мобильная версия.'],
                ['06.04', 'v1.1', 'Активность по дням, топ-10, обновление без перезагрузки.'],
                ['05.04', 'v1.0', 'Старт: лента, цитаты, страницы, график и фильтры.'],
              ].map(([date, ver, desc]) => (
                <div key={date+ver} style={{display:'flex',gap:8,marginBottom:6,alignItems:'baseline'}}>
                  <span style={{fontSize:9,color:'var(--dim)',fontFamily:"'Roboto Mono',monospace",minWidth:36,flexShrink:0}}>{date}</span>
                  <span style={{fontSize:9,color:'var(--red)',minWidth:28,flexShrink:0,fontFamily:"'Roboto Mono',monospace"}}>{ver}</span>
                  <span style={{fontSize:10,color:'var(--dim2)',lineHeight:1.5}}>{desc}</span>
                </div>
              ))}
            </div>}
          </div>
        </footer>
      )}
      {/* Vercel Analytics */}
      <Analytics />
    </>
  )
}

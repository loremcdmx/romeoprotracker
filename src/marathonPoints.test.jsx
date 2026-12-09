import { describe, expect, it } from 'vitest'
import { sameMarathonPoints } from './App.jsx'

describe('sameMarathonPoints', () => {
  const pt = (o = {}) => ({ id: 'a', br: 10100, brPrev: 10000, timestamp: 5, text: 't', images: [], rooms: ['x'], sessionResult: { r: 1 }, cumulativeMTT: null, ...o })
  it('is true for equal content in new objects and arrays', () => {
    expect(sameMarathonPoints([pt()], [pt()])).toBe(true)
    expect(sameMarathonPoints([pt({ cumulativeMTT: NaN })], [pt({ cumulativeMTT: NaN })])).toBe(true)
  })
  it('is false when anything a chart can draw changed', () => {
    expect(sameMarathonPoints([pt()], [pt({ br: 10101 })])).toBe(false)
    expect(sameMarathonPoints([pt()], [pt({ rooms: ['y'] })])).toBe(false)
    expect(sameMarathonPoints([pt()], [pt({ sessionResult: { r: 2 } })])).toBe(false)
    expect(sameMarathonPoints([pt()], [pt(), pt()])).toBe(false)
    expect(sameMarathonPoints([pt()], [{ ...pt(), extra: 1 }])).toBe(false)
  })
  it('every field a chart draws counts: changing any single one is a difference', () => {
    const full = () => pt({ date: 'D1', url: 'https://x/1', tournaments: 10, totalTournaments: 100, distanceMTT: 10, cumulativeMTT: 100, images: [{ u: 'a' }] })
    const changes = {
      id: 'b', br: 1, brPrev: 1, date: 'D2', timestamp: 6, text: 'u', url: 'https://x/2', images: [{ u: 'b' }],
      rooms: ['x', 'z'], sessionResult: { r: 3 }, tournaments: 11, totalTournaments: 101, distanceMTT: 11, cumulativeMTT: 101,
    }
    expect(sameMarathonPoints([full()], [full()])).toBe(true)
    for (const [key, value] of Object.entries(changes)) {
      expect(sameMarathonPoints([full()], [{ ...full(), [key]: value }]), key).toBe(false)
    }
    // null vs an object, and a changed point deep in the array
    expect(sameMarathonPoints([pt({ rooms: null })], [pt({ rooms: ['x'] })])).toBe(false)
    expect(sameMarathonPoints([pt(), pt(), pt()], [pt(), pt(), pt({ distanceMTT: 5 })])).toBe(false)
    expect(sameMarathonPoints([], [])).toBe(true)
  })
})

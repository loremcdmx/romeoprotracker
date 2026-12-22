import { useMediaQuery } from './useMediaQuery.js'

export function useIsMobile(maxWidth = 720) {
  return useMediaQuery(`(max-width: ${maxWidth}px)`)
}

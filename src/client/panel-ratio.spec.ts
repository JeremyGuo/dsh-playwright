import { describe, expect, it } from 'vitest'
import { resolvePanelRatio } from './panel-ratio.ts'

describe('Browser Use panel ratio', () => {
  it('allows a narrow ten-percent panel', () => {
    expect(resolvePanelRatio(0.05)).toBe(0.1)
    expect(resolvePanelRatio(0.12)).toBe(0.12)
  })

  it('leaves room for the chat while allowing a wide browser panel', () => {
    expect(resolvePanelRatio(0.75)).toBe(0.75)
    expect(resolvePanelRatio(0.95)).toBe(0.8)
  })
})

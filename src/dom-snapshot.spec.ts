// @vitest-environment jsdom

import { afterEach, describe, expect, it } from 'vitest'
import { collectPageSnapshot } from './browser-service.ts'

function visible(element: HTMLElement): void {
  element.getBoundingClientRect = () => ({
    x: 0, y: 0, width: 100, height: 30, top: 0, right: 100, bottom: 30, left: 0,
    toJSON: () => ({}),
  })
}

afterEach(() => { document.body.replaceChildren() })

describe('semantic snapshot ids', () => {
  it('removes ids from stale hidden nodes before assigning the current visible set', () => {
    const hidden = document.createElement('button')
    hidden.textContent = 'old menu'
    hidden.dataset.dshBrowserUseId = 'e1'
    hidden.style.display = 'none'
    const current = document.createElement('button')
    current.textContent = 'continue game'
    visible(current)
    document.body.append(hidden, current)

    const snapshot = collectPageSnapshot({ maxChars: 1000, maxElements: 10 })

    expect(hidden.hasAttribute('data-dsh-browser-use-id')).toBe(false)
    expect(current.dataset.dshBrowserUseId).toBe('e1')
    expect(snapshot.elements).toEqual(['e1 <button> continue game'])
  })
})

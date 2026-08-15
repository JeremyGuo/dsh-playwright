import { describe, expect, it } from 'vitest'
import { PNG } from 'pngjs'
import { composeClickMarker } from './browser-service.ts'

describe('screenshot marker post-processing', () => {
  it('draws the selected RGB square without changing image dimensions', async () => {
    const source = new PNG({ width: 100, height: 80 })
    source.data.fill(255)
    const original = PNG.sync.write(source)
    const marked = await composeClickMarker(original, {
      x: 50, y: 40, r: 12, g: 34, b: 56, size: 20,
    }, 100, 80)

    expect(Buffer.compare(original, marked)).not.toBe(0)
    const decoded = PNG.sync.read(Buffer.from(marked))
    expect(decoded).toMatchObject({ width: 100, height: 80 })
    const at = (40 * 100 + 40) * 4
    expect([...decoded.data.subarray(at, at + 3)]).toEqual([12, 34, 56])
  })
})

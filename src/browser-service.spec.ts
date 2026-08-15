import { describe, expect, it } from 'vitest'
import { isPrivateAddress, isTargetClosedError, normalizeUrl } from './browser-service.ts'

describe('browser URL policy', () => {
  it('normalizes hostnames and preserves absolute HTTP URLs', () => {
    expect(normalizeUrl('example.com')).toBe('https://example.com/')
    expect(normalizeUrl('http://example.com/a')).toBe('http://example.com/a')
  })

  it('rejects empty and non-HTTP targets', () => {
    expect(() => normalizeUrl('')).toThrow(/non-empty/)
    expect(() => normalizeUrl('file:///etc/passwd')).toThrow(/http\(s\)/)
  })

  it.each([
    '127.0.0.1', '10.0.0.1', '172.16.0.1', '172.31.255.255',
    '192.168.1.1', '169.254.1.1', '100.64.0.1', '::1', 'fd00::1', 'fe80::1',
  ])('classifies %s as private', (address) => {
    expect(isPrivateAddress(address)).toBe(true)
  })

  it.each(['8.8.8.8', '1.1.1.1', '2606:4700:4700::1111'])('classifies %s as public', (address) => {
    expect(isPrivateAddress(address)).toBe(false)
  })

  it('recognizes Playwright target-closed errors without swallowing unrelated failures', () => {
    expect(isTargetClosedError(new Error('browser.newContext: Target page, context or browser has been closed'))).toBe(true)
    expect(isTargetClosedError(new Error('navigation timed out'))).toBe(false)
    expect(isTargetClosedError('closed')).toBe(false)
  })
})

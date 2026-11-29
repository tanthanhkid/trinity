import { describe, expect, it } from 'vitest'
import { safeBlobUrl } from '@/app/(dashboard)/newsfeed/_components/safe-blob-url'

describe('safeBlobUrl', () => {
  it('giữ blob:', () => {
    expect(safeBlobUrl('blob:http://localhost/abc')).toBe('blob:http://localhost/abc')
  })
  it('bỏ javascript:, data:, http:', () => {
    for (const u of ['javascript:alert(1)', 'data:text/html,x', 'https://x.test/a.png', '']) expect(safeBlobUrl(u)).toBe('')
  })
})

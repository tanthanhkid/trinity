import { describe, expect, it } from 'vitest'
import { htmlToPlain, stripTags } from '@/app/(dashboard)/newsfeed/_components/plain-text'

describe('htmlToPlain / stripTags', () => {
  it('bỏ thẻ, br thành xuống dòng', () => {
    expect(htmlToPlain('<p>Xin <b>chào</b><br>bạn<br/>nhé</p>')).toBe('Xin chào\nbạn\nnhé')
  })
  it('không để thẻ ghép lại sau khi bỏ (<<b>script>)', () => {
    expect(stripTags('<<b>script>alert(1)<</b>/script>')).not.toContain('<script')
    expect(stripTags('<scr<b>ipt>x')).not.toContain('<')
  })
  it('thẻ chưa đóng: bỏ phần còn lại', () => {
    expect(stripTags('abc <img src=x onerror=alert(1)')).toBe('abc ')
  })
  it('giải mã entity thành chữ', () => {
    expect(htmlToPlain('&lt;b&gt; &amp; &#65;&#x42; &nbsp;')).toBe('\uFF1Cb\uFF1E & AB')
  })
  it('kết quả không chứa < hay > thật', () => {
    expect(htmlToPlain('&lt;script&gt;&lt;&lt;')).not.toMatch(/[<>]/)
  })
  it('rỗng khi chỉ có thẻ/khoảng trắng', () => {
    expect(htmlToPlain('<p> </p>')).toBe('')
  })
})

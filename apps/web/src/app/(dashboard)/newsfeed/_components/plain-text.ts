// Chữ thuần của nội dung bài (HTML từ RichTextEditor) — dùng chung cho soạn và sửa bài.

const ENTITIES: Record<string, string> = { nbsp: ' ', amp: '&', lt: '\uFF1C', gt: '\uFF1E', quot: '"', apos: "'" }

/**
 * Bỏ thẻ bằng một lượt quét ký tự (không dùng regex lặp): `<br>` thành xuống dòng, mọi `<...>` khác bị bỏ.
 * Một `<` không có `>` đóng thì bỏ phần còn lại. Kết quả không bao giờ chứa `<` do chính lượt quét này nối lại
 * (nên `<<b>script>` không thể thành thẻ).
 */
export function stripTags(html: string): string {
  let out = ''
  let i = 0
  while (i < html.length) {
    const ch = html[i]
    if (ch !== '<') {
      out += ch
      i++
      continue
    }
    const end = html.indexOf('>', i + 1)
    if (end === -1) break
    const name = html.slice(i + 1, end).trim().toLowerCase()
    if (name === 'br' || name === 'br/' || name.startsWith('br ') || name.startsWith('br/')) out += '\n'
    i = end + 1
  }
  return out
}

/**
 * Chữ thuần của HTML bài (bỏ thẻ, giải mã entity) — CHỈ để đếm ký tự và kiểm rỗng, không đưa vào DOM.
 * `&lt;`/`&gt;` đổi thành dấu ＜ ＞ toàn chiều rộng (vẫn 1 ký tự) để kết quả không bao giờ chứa `<` hay `>` thật.
 */
export function htmlToPlain(html: string): string {
  return stripTags(html)
    .replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e: string) => {
      if (e[0] === '#') {
        const n = e[1] === 'x' || e[1] === 'X' ? Number.parseInt(e.slice(2), 16) : Number.parseInt(e.slice(1), 10)
        return Number.isInteger(n) && n >= 0 && n <= 0x10ffff ? String.fromCodePoint(n) : m
      }
      return ENTITIES[e.toLowerCase()] ?? m
    })
    .trim()
}

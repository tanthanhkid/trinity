/**
 * Thay vài regex hay gặp bằng vòng quét tuyến tính — regex kiểu `/\/+$/`,
 * `/^_+|_+$/g`, `/\B(?=(\d{3})+(?!\d))/g` chạy O(n²) trên chuỗi dài lặp ký tự
 * (SonarCloud S8786). Ngữ nghĩa giữ ĐÚNG như regex cũ — xem
 * `src/__tests__/text-scan.test.ts` (so với regex gốc trên mẫu ngẫu nhiên).
 */

/** Bỏ mọi ký tự thuộc `chars` ở cuối chuỗi. `trimEndChars("a//", "/")` = `"a"` (≡ `.replace(/\/+$/, "")`). */
export function trimEndChars(s: string, chars: string): string {
  let end = s.length
  while (end > 0 && chars.includes(s[end - 1])) end--
  return end === s.length ? s : s.slice(0, end)
}

/** Bỏ mọi ký tự thuộc `chars` ở đầu chuỗi. */
export function trimStartChars(s: string, chars: string): string {
  let start = 0
  while (start < s.length && chars.includes(s[start])) start++
  return start === 0 ? s : s.slice(start)
}

/** Bỏ `chars` ở hai đầu. `trimChars("__a_b__", "_")` = `"a_b"` (≡ `.replace(/^_+|_+$/g, "")`). */
export function trimChars(s: string, chars: string): string {
  return trimStartChars(trimEndChars(s, chars), chars)
}

/** Bỏ khoảng trắng và `&nbsp;` (không phân biệt hoa thường) ở cuối (≡ `.replace(/(?:&nbsp;|\s)+$/gi, "")`). */
export function trimEndWsNbsp(s: string): string {
  let out = s
  for (;;) {
    const next = out.trimEnd()
    if (next.length >= 6 && next.slice(-6).toLowerCase() === "&nbsp;") out = next.slice(0, -6)
    else return next
  }
}

const isWordChar = (c: string) => /\w/.test(c)
const isDigit = (c: string) => c >= "0" && c <= "9"

/**
 * Chèn `sep` mỗi 3 chữ số tính từ cuối mỗi cụm số — ≡ `.replace(/\B(?=(\d{3})+(?!\d))/g, sep)`.
 * `groupThousands("1250000", ".")` = `"1.250.000"`.
 */
export function groupThousands(s: string, sep: string): string {
  let out = ""
  let i = 0
  while (i < s.length) {
    if (!isDigit(s[i])) { out += s[i]; i++; continue }
    let end = i
    while (end < s.length && isDigit(s[end])) end++
    for (let p = i; p < end; p++) {
      // Vị trí p: \B (ký tự trước là chữ/số/_ — p ở đầu chuỗi thì không) và số chữ số còn lại chia hết cho 3.
      if ((end - p) % 3 === 0 && p > 0 && isWordChar(s[p - 1])) out += sep
      out += s[p]
    }
    i = end
  }
  return out
}

/** Bỏ khoảng trắng và dấu câu `.,;:!…—-` ở cuối (≡ `.replace(/[\s.,;:!…—-]+$/u, "")`). */
export function trimEndPunct(s: string): string {
  let end = s.length
  while (end > 0 && (/\s/u.test(s[end - 1]) || ".,;:!…—-".includes(s[end - 1]))) end--
  return s.slice(0, end)
}

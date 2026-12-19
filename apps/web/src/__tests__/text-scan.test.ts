import { describe, expect, it } from "vitest"
import { groupThousands, trimChars, trimEndChars, trimEndPunct, trimEndWsNbsp } from "@/lib/text-scan"

// So hàm mới với regex cũ trên mẫu tiêu biểu + chuỗi ngẫu nhiên từ bảng chữ nhỏ (dễ trúng ca biên).
function rand(alphabet: string[], max: number, seed: { v: number }): string {
  const next = () => (seed.v = (seed.v * 1103515245 + 12345) % 2 ** 31)
  const n = next() % (max + 1)
  let s = ""
  for (let i = 0; i < n; i++) s += alphabet[next() % alphabet.length]
  return s
}
function samples(alphabet: string[], fixed: string[]): string[] {
  const seed = { v: 42 }
  return [...fixed, ...Array.from({ length: 3000 }, () => rand(alphabet, 14, seed))]
}

describe("text-scan ≡ regex cũ", () => {
  it("trimEndChars ≡ /\\/+$/", () => {
    for (const s of samples(["/", "a", "b", " "], ["", "/", "///", "/a/b//", "/marketing/"]))
      expect(trimEndChars(s, "/")).toBe(s.replace(/\/+$/, ""))
  })
  it("trimChars ≡ /^_+|_+$/g", () => {
    for (const s of samples(["_", "a", "1"], ["", "_", "___", "__a_b__", "a"]))
      expect(trimChars(s, "_")).toBe(s.replace(/^_+|_+$/g, ""))
  })
  it("trimEndWsNbsp ≡ /(?:&nbsp;|\\s)+$/gi", () => {
    for (const s of samples(["&nbsp;", "&NBSP;", " ", "\n", "a", "&", "nbsp;", "<p>"], ["", "a&nbsp; &nbsp;", "&nbsp"]))
      expect(trimEndWsNbsp(s)).toBe(s.replace(/(?:&nbsp;|\s)+$/gi, ""))
  })
  it("trimEndPunct ≡ /[\\s.,;:!…—-]+$/u", () => {
    for (const s of samples([".", ",", "…", "—", "-", " ", "a", "đ", " "], ["", "Lỗi.", "Không lưu được —  "]))
      expect(trimEndPunct(s)).toBe(s.replace(/[\s.,;:!…—-]+$/u, ""))
  })
  it("groupThousands ≡ /\\B(?=(\\d{3})+(?!\\d))/g", () => {
    for (const sep of [".", ","])
      for (const s of samples(["1", "2", "0", ".", "-", "a", "_", " "], ["", "0", "1250000", "-1234567", "1234.5678", "a1234"]))
        expect(groupThousands(s, sep)).toBe(s.replace(/\B(?=(\d{3})+(?!\d))/g, sep))
  })
})

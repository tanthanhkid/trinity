/** Bỏ dấu tiếng Việt và hạ chữ thường để so khớp không phân biệt dấu (cùng quy tắc `fold_vi` của máy chủ). */
export function foldVi(s: string): string {
  return s.normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/[đĐ]/g, "d").toLowerCase()
}

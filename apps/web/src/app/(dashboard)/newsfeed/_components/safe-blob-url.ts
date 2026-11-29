// URL xem trước cho <img>/<video>: chỉ nhận `blob:` do trình duyệt tạo (URL.createObjectURL); mọi thứ khác bị bỏ.

export function safeBlobUrl(url: string): string {
  return url.startsWith('blob:') ? url : ''
}

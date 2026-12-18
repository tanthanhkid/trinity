import type { OrgFeatureKey, Permission } from "@trinity/rbac"
import type { OnboardingProgress } from "@/hooks/use-onboarding"
import type { useOrgFeatures } from "@/hooks/use-org-features"
import { SETUP_PROMPTS } from "./setup-prompts"

/*
 * Các bước «Bắt đầu» (dữ liệu thuần, không JSX): menu dùng để biết đã xong hết chưa (`useOnboardingDone`, nằm trong vỏ ứng
 * dụng ⇒ JS tải lần đầu của mọi trang), màn Bắt đầu dùng để vẽ (`onboarding-checklist.tsx`).
 */
export type Action =
  | { kind: "link"; href: string; label: string; permission?: Permission; feature?: OrgFeatureKey }
  | { kind: "copy"; prompt: string; label: string }

export interface Step {
  key: string
  title: string
  body: string
  done: (p: OnboardingProgress) => boolean
  /** Bước tính chung cả công ty — có thể đồng nghiệp đã làm, nên nói rõ khi hiện dấu xong. */
  shared?: boolean
  /** Ai làm được bước này — thiếu quyền thì báo nhờ quản trị viên thay vì đưa nút dẫn tới lỗi. */
  permission?: Permission
  feature?: OrgFeatureKey
  actions: readonly Action[]
  /** Bước chỉ có nghĩa khi máy chủ bật AI agent (nối trợ lý, nhờ AI dựng). */
  ai?: boolean
  /** Lời khi AI agent tắt (thiếu ⇒ `body`); nút «Chép câu mẫu» cũng bị bỏ khi tắt. */
  bodyNoAi?: string
}

const promptText = (key: string) => SETUP_PROMPTS.find((p) => p.key === key)?.text ?? ""

const STEPS: readonly Step[] = [
  {
    key: "ai",
    title: "Kết nối Claude với Trinity",
    body: "Nối Claude với Trinity, mất khoảng hai phút. Từ đó bạn ra lệnh cho Trinity ngay trong khung chat quen thuộc.",
    done: (p) => p.ai_connected,
    ai: true,
    actions: [{ kind: "link", href: "#ket-noi-ai", label: "Xem cách kết nối" }],
  },
  {
    key: "build",
    title: "Dựng quy trình đầu tiên",
    body: "Làm sau bước 1. Chép câu mẫu, dán vào khung chat với trợ lý AI. AI hỏi bạn vài câu về cách công ty đang làm rồi dựng danh sách, màn hình và các bước xử lý cho bạn.",
    done: (p) => p.workspace_built,
    shared: true,
    ai: true,
    permission: "custom_objects.manage",
    actions: [{ kind: "copy", prompt: promptText("build"), label: "Chép câu mẫu" }],
  },
  {
    key: "data",
    title: "Đưa dữ liệu đang có vào",
    body: "Đang theo dõi khách bằng Google Sheet hay Excel? Gửi file cho trợ lý AI, AI xếp từng cột vào đúng chỗ rồi nhập giúp bạn. Cũng có thể thêm khách tay. Dữ liệu chỉ người trong công ty bạn xem được.",
    bodyNoAi: "Thêm những khách đang theo dõi vào Trinity. Dữ liệu chỉ người trong công ty bạn xem được.",
    done: (p) => p.has_data,
    shared: true,
    actions: [
      { kind: "copy", prompt: promptText("import"), label: "Chép câu mẫu" },
      { kind: "link", href: "/contacts", label: "Thêm khách tay", permission: "contacts.create", feature: "contacts" },
    ],
  },
  {
    key: "channels",
    title: "Kết nối Fanpage",
    body: "Nối Fanpage Facebook của công ty để đăng bài từ Trinity. Bật nhận tin nhắn Fanpage để người nhắn vào Page tự thành khách hàng.",
    done: (p) => p.channel_linked,
    shared: true,
    actions: [
      { kind: "link", href: "/marketing/noi-dung/kenh", label: "Kết nối kênh đăng bài", permission: "social.manage", feature: "social_posting" },
      { kind: "link", href: "/connections?muc=facebook", label: "Nhận tin nhắn Fanpage", permission: "integrations.webhooks", feature: "facebook_page" },
    ],
  },
  {
    key: "post",
    title: "Đăng bài đầu tiên",
    body: "Soạn một bài, chọn kênh, bấm Đăng ngay. Hoặc nhờ trợ lý AI soạn và đăng giúp, AI cho bạn xem trước rồi mới đăng.",
    bodyNoAi: "Soạn một bài, chọn kênh, bấm Đăng ngay.",
    done: (p) => p.first_post,
    shared: true,
    permission: "social.post",
    feature: "social_posting",
    actions: [{ kind: "link", href: "/marketing/noi-dung/soan", label: "Soạn bài" }],
  },
]

/** Các bước áp dụng cho công ty này: bỏ bước AI khi máy chủ tắt AI agent, bỏ bước/nút của tính năng đang tắt. */
export function visibleOnboardingSteps(features: ReturnType<typeof useOrgFeatures>["features"], ai: boolean): readonly Step[] {
  const source = ai ? STEPS : STEPS.filter((s) => !s.ai).map((s) => ({ ...s, body: s.bodyNoAi ?? s.body, actions: s.actions.filter((a) => a.kind !== "copy") }))
  return source.filter((s) => (!s.feature || features[s.feature] !== false) && s.actions.some((a) => a.kind === "copy" || !a.feature || features[a.feature] !== false))
}


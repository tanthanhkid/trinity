import { ORG_FEATURES, type OrgFeatureKey } from "@trinity/rbac"

/** Lời của phân hệ khi máy chủ tắt AI agent (`INTEGRATIONS_MCP_ENABLED`): bản gốc trong `server/contracts/rbac.json` nhắc trợ lý AI. */
const NO_AI: Partial<Record<OrgFeatureKey, { label?: string; description: string }>> = {
  dashboard: { description: "Trang đầu: kênh đã kết nối, số liệu chính." },
  social_posting: { description: "Soạn một lần, đăng hoặc hẹn giờ ra một hoặc nhiều Fanpage." },
  integrations: { label: "Kết nối", description: "Webhook, trang bán hàng và nhật ký tích hợp." },
  ai_briefing: { description: "Bản tin số liệu sáng và chiều." },
  lead_scoring: { description: "Chấm điểm khách theo quy tắc." },
}

/** Tên + mô tả phân hệ để hiện trên giao diện, theo cờ AI agent của máy chủ. */
export function orgFeatureText(key: OrgFeatureKey, aiOn: boolean): { label: string; description: string } {
  const base = ORG_FEATURES[key]
  const o = aiOn ? undefined : NO_AI[key]
  return { label: o?.label ?? base.label, description: o?.description ?? base.description }
}

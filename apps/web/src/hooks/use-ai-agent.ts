import { useSetupStatus } from "@/hooks/use-setup-status"

/**
 * Tính năng «AI agent» (Kết nối AI / MCP, Hoạt động AI, «Nhờ Agent…», badge/thẻ AI) có bật trên máy chủ không — MỘT cờ máy chủ
 * `INTEGRATIONS_MCP_ENABLED` (+ `INTEGRATIONS_PUBLIC_BASE_URL`), mặc định TẮT. Dấu hiệu phía web: `mcp_url` của `/setup/status`
 * (đã có trong bootstrap, mở cho mọi thành viên). Chưa tải xong / lỗi ⇒ coi như TẮT: ẩn mọi chỗ AI, không gọi API AI.
 */
export function useAiAgentEnabled(): boolean {
  const { data } = useSetupStatus()
  return !!data?.mcp_url
}

"use client"

import { useQuery } from "@tanstack/react-query"
import apiClient from "@/lib/api-client"
import { useOrgFeature } from "@/hooks/use-org-features"

export interface SourcePageOption {
  id: number
  name: string
}

/** Các Page Facebook đã nối, để lọc khách theo Page. Chỉ gọi khi tổ chức bật tính năng Fanpage. */
export function useSourcePages() {
  const enabled = useOrgFeature("facebook_page")
  return useQuery({
    queryKey: ["contact-source-pages"],
    enabled,
    staleTime: 5 * 60 * 1000,
    queryFn: async () => (await apiClient.get<{ data: SourcePageOption[] }>("/facebook/pages")).data.data.map((p) => ({ id: p.id, name: p.name })),
  })
}

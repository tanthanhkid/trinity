"use client"

import type { ReactNode } from "react"
import { MarketingShell } from "./_components/marketing-shell"

/** Trung tâm Marketing: khung chung (tiêu đề, cột nhóm / chip nhóm) cho trang chủ và mọi mục con. */
export default function MarketingLayout({ children }: { children: ReactNode }) {
  return <MarketingShell>{children}</MarketingShell>
}

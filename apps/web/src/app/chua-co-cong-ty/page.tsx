import type { Metadata } from "next"
import { NoOrgScreen } from "./_components/no-org-screen"

export const metadata: Metadata = { title: "Chưa có công ty" }

export default function NoOrgPage() {
  return <NoOrgScreen />
}

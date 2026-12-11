"use client"

import { useOnboarding } from "@/hooks/use-onboarding"
import { useOrgFeatures } from "@/hooks/use-org-features"
import { useAiAgentEnabled } from "@/hooks/use-ai-agent"
import { useOnboardingSkipped } from "@/lib/onboarding-skip"
import { visibleOnboardingSteps } from "@/app/(dashboard)/bat-dau/_components/onboarding-checklist"

/** Hướng dẫn «Bắt đầu» đã xong hết (mỗi bước xong theo dữ liệu thật hoặc đã bỏ qua) ⇒ menu ẩn mục Bắt đầu. */
export function useOnboardingDone(enabled: boolean): boolean {
  const ai = useAiAgentEnabled()
  const { features } = useOrgFeatures()
  const { data } = useOnboarding(enabled)
  const skipped = useOnboardingSkipped()
  if (!enabled || !data) return false
  const steps = visibleOnboardingSteps(features, ai)
  return steps.length > 0 && steps.every((s) => s.done(data) || skipped.includes(s.key))
}

'use client'

import { useEffect, useLayoutEffect } from 'react'
import { Toaster } from 'sonner'
import { markToasterMounted, registerShellToaster } from '@/lib/toaster-host'

/** `<Toaster />` của Trinity. `shell`: bản tĩnh của vỏ ứng dụng (xem `lib/toaster-host.ts`). */
export function AppToaster({ shell = false }: { shell?: boolean }) {
  useLayoutEffect(() => (shell ? registerShellToaster() : undefined), [shell])
  useEffect(() => {
    markToasterMounted()
  }, [])
  return <Toaster richColors position="top-right" />
}

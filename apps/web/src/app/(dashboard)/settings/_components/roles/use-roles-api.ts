import { errorMessage } from "@/lib/error-messages"

/** đọc MESSAGE THẬT từ response BE (string | string[]), không hardcode câu tĩnh. */
export function apiErrorMessage(err: unknown, fallback: string): string {
  return errorMessage(err, fallback)
}

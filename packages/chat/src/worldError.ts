const googleErrorCodes = new Set([
  'INVALID_ARGUMENT', 'FAILED_PRECONDITION', 'PERMISSION_DENIED', 'UNAUTHENTICATED', 'RESOURCE_EXHAUSTED',
  'DEADLINE_EXCEEDED', 'NOT_FOUND', 'UNAVAILABLE', 'INTERNAL', 'ABORTED', 'OUT_OF_RANGE', 'UNIMPLEMENTED',
]);

export function worldErrorCode(value: unknown) {
  if (typeof value === 'number' && Number.isInteger(value) && (value >= 1 && value <= 16 || value >= 400 && value <= 599)) return value;
  if (typeof value === 'string' && value.length <= 32 && googleErrorCodes.has(value.toUpperCase())) return value.toUpperCase();
}

/** Transient display only. Never copy a provider error, its details, or its message to the transcript or logs. */
export function worldErrorMessage(value: unknown, code?: string | number) {
  const message = typeof value === 'string' && value.length <= 8192 ? value
    .replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2060-\u206f\ufeff]/g, ' ')
    .replace(/https?:\/\/[^\s<>"']+/gi, '[redacted URL]')
    .replace(/\b(?:auth_tokens(?:\/|%2f)|AIza)[\w.~+=%-]+/gi, '[redacted]')
    .replace(/\bBearer\s+[^\s,;"']+/gi, '[redacted]')
    .replace(/\b(?:x-goog-api-key|api[_ -]?key|auth[_ -]?token|authorization)["']?\s*[:=]\s*(?:"[^"]*"|'[^']*'|[^\s,;"']+)/gi, '[redacted]')
    .replace(/\s+/g, ' ').trim() : '';
  if (!message) return code === undefined ? undefined : String(code);
  const detail = message.length > 360 ? `${message.slice(0, 360)}…` : message;
  return code === undefined ? detail : `${code}: ${detail}`;
}

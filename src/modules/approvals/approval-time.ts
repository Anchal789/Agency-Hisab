export function formatSubmittedAt(value: unknown, language: string): string {
  if (!value) return '—'
  if (
    typeof value === 'object' &&
    value !== null &&
    'toDate' in value &&
    typeof (value as { toDate: () => Date }).toDate === 'function'
  ) {
    try {
      return (value as { toDate: () => Date }).toDate().toLocaleString(language === 'hi' ? 'hi-IN' : 'en-IN')
    } catch {
      return '—'
    }
  }
  if (typeof value === 'string' || typeof value === 'number') {
    const date = new Date(value)
    if (!Number.isNaN(date.getTime())) {
      return date.toLocaleString(language === 'hi' ? 'hi-IN' : 'en-IN')
    }
  }
  return '—'
}

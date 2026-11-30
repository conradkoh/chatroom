/** Commander `.option()` accumulator for repeatable flags (e.g. --document-id). */
export function collectMultiValueOption(value: string, previous?: string[]): string[] {
  return previous ? [...previous, value] : [value];
}

/**
 * One readable line for a card. A project's outcome comes from a hand-written overview, where it is often a
 * Markdown list; the card shows its first line without the markup, and the panel renders the whole of it.
 */
export function cardLine(text: string): string {
  const first = text.split('\n').find((line) => line.trim()) ?? ''
  return first
    .replace(/^\s*(?:[-*+]|\d+[.)])\s+/, '')
    .replace(/\*\*|__|`/g, '')
    .trim()
}

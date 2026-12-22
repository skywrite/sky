/** A membership is a group name, never a second list of people on the group. */
export function groupKey(name: string): string {
  return name.normalize('NFC').trim().replace(/\s+/g, ' ').toLowerCase()
}

export function groupNames(raw: unknown): string[] {
  const names = new Map<string, string>()
  for (const value of Array.isArray(raw) ? raw : [raw]) {
    if (typeof value !== 'string') continue
    const key = groupKey(value)
    if (key && !names.has(key)) names.set(key, value.trim().replace(/\s+/g, ' '))
  }
  return [...names.values()]
}

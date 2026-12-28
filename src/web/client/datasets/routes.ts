export type DatasetTab = 'records' | 'access' | 'history'
export type DatasetRoute = { kind: 'directory' | 'new' } | { kind: 'detail'; id: string; tab: DatasetTab }
export function datasetHref(id?: string, tab: DatasetTab = 'records') {
  return '/datasets' + (id ? '/' + encodeURIComponent(id) + (tab === 'records' ? '' : '/' + tab) : '')
}
export function datasetRouteOf(path: string): DatasetRoute | null {
  const parts = path.replace(/\/+$/, '').split('/')
  if (parts[0] !== '' || parts[1] !== 'datasets' || parts.length > 4) return null
  if (parts.length === 2) return { kind: 'directory' }
  try {
    const id = decodeURIComponent(parts[2])
    if (id === 'new') return parts.length === 3 ? { kind: 'new' } : null
    if (!/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$/.test(id)) return null
    const tab = parts[3] ?? 'records'
    if (tab !== 'records' && tab !== 'access' && tab !== 'history') return null
    return { kind: 'detail', id, tab }
  } catch {
    return null
  }
}

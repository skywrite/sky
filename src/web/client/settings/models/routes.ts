import { settingsHref } from '../settingsRoutes.ts'

export const assignmentsHref = settingsHref('models')
export const libraryHref = `${assignmentsHref}/presets`
export const tasksHref = `${assignmentsHref}/tasks`
export const taskHref = (task: string) => `${tasksHref}/${encodeURIComponent(task)}`
export const roleHref = (role: string) => `${assignmentsHref}/roles/${encodeURIComponent(role)}`
export const presetHref = (name: string) => `${libraryHref}/edit/${encodeURIComponent(name)}`

type Detail = { kind: 'role' | 'preset' | 'task'; name: string } | { kind: 'decisions' | 'new' }

export function modelsRoute(path: string): { view: 'library' | 'tasks' | 'assignments'; detail: Detail | null } {
  const clean = path.replace(/\/$/, '')
  const library = clean === libraryHref || clean.startsWith(`${libraryHref}/`)
  const view = library ? 'library' : clean === tasksHref || clean.startsWith(`${tasksHref}/`) ? 'tasks' : 'assignments'
  if (
    [
      '/settings/decisions',
      '/settings/ai/decisions',
      `${assignmentsHref}/decisions`,
      `${libraryHref}/decisions`,
    ].includes(clean)
  )
    return { view, detail: { kind: 'decisions' } }
  if (clean === `${libraryHref}/new`) return { view, detail: { kind: 'new' } }
  const prefix = library ? `${libraryHref}/edit/` : view === 'tasks' ? `${tasksHref}/` : `${assignmentsHref}/roles/`
  if (clean.startsWith(prefix)) {
    try {
      return {
        view,
        detail: {
          kind: library ? 'preset' : view === 'tasks' ? 'task' : 'role',
          name: decodeURIComponent(clean.slice(prefix.length)),
        },
      }
    } catch {
      // A malformed bookmark can still open its assignments or library.
    }
  }
  return { view, detail: null }
}

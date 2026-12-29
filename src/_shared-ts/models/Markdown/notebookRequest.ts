import type { NotebookScope } from '#shared/config/notebookRoots.ts'

export const NOTEBOOK_SCOPE_HEADER = 'X-Sky-Notebook-Scope'

export function notebookUrl(endpoint: string, scope: NotebookScope): string {
  if (scope === 'self') return endpoint
  if (scope !== 'owner') throw new Error('Unknown notebook scope')
  const url = new URL(endpoint)
  url.searchParams.set('scope', scope)
  return url.href
}

/** An older service silently ignores ?scope=owner. Never treat its self response as owner data. */
export function notebookResponseError(url: string, response: Response): string | undefined {
  if (
    response.ok &&
    new URL(url).searchParams.get('scope') === 'owner' &&
    response.headers.get(NOTEBOOK_SCOPE_HEADER) !== 'owner'
  ) {
    return 'The service did not confirm the owner notebook. Update or restart the notebook service and try again.'
  }
}

import { createMiddleware } from 'hono/factory'
import { parseNotebookScope } from '#shared/config/notebookRoots.ts'
import { NOTEBOOK_SCOPE_HEADER } from '#shared/models/Markdown/notebookRequest.ts'
import { type OwnerNotebook, type OwnerSnapshot, OwnerUnavailable } from '#shared/models/Markdown/Store/owner.ts'

/** Bind the entire request, including nested resolvers, to a single view of the mount. */
export function notebookScope(owner?: OwnerNotebook) {
  return createMiddleware<{ Variables: { owner: OwnerSnapshot | undefined } }>(async (c, next) => {
    const scopes = c.req.queries('scope') ?? []
    const scope = parseNotebookScope(scopes[0])
    if (scopes.length > 1 || !scope) return c.json({ message: 'Choose a single notebook scope, self or owner.' }, 400)
    if (scope === 'owner') {
      try {
        if (!owner) throw new OwnerUnavailable()
        c.set('owner', await owner.snapshot())
      } catch (err) {
        if (!(err instanceof OwnerUnavailable)) throw err
        return c.json({ message: err.message }, 503)
      }
    }
    await next()
    if (scope === 'owner') c.header(NOTEBOOK_SCOPE_HEADER, scope)
  })
}

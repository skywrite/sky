import { assert, test } from '#test'
import { projectRoutes } from './routes.ts'

test({ name: 'project links use the complete, case-preserved folder name as one path segment' }, () => {
  const id = '2025-03-15_13-30-42_Launch-the-Atlas-pilot'
  const project = 'Atlas API #2'
  const routes = projectRoutes([{ id, project }])
  assert({
    given: 'a notebook name distinct from the creation ID',
    should: 'open the same project from either address and keep activity links intact',
    actual: [routes.href(id, 'review'), routes.idFor(project), routes.idFor(id)],
    expected: ['/projects/Atlas%20API%20%232?activity=review', id, id],
  })
})

test({ name: 'short project links never override other project identities' }, () => {
  const first = '2025-03-15_13-30-42_Atlas'
  const second = '2025-03-16_08-15-00_Atlas'
  const routes = projectRoutes([{ id: first }, { id: second }])
  assert({
    given: 'two standalone projects with the same creation name',
    should: 'keep each address distinct and avoid guessing which project to open',
    actual: [routes.nameFor(first), routes.nameFor(second), routes.idFor('Atlas')],
    expected: [first, second, 'Atlas'],
  })
  const named = projectRoutes([{ id: first }, { id: second, project: 'Atlas' }])
  assert({
    given: 'a folder and a standalone project with the same name',
    should: 'reserve the notebook reference for its folder',
    actual: [named.nameFor(first), named.nameFor(second), named.idFor('Atlas')],
    expected: [first, 'Atlas', second],
  })
  const reserved = projectRoutes([{ id: first, project: 'Pilot' }, { id: 'Pilot' }, { id: second }], [{ id: 'Atlas' }])
  assert({
    given: 'existing IDs including work that can be restored',
    should: 'keep older links from opening a different project',
    actual: [reserved.idFor('Pilot'), reserved.nameFor(first), reserved.idFor('Atlas'), reserved.nameFor(second)],
    expected: ['Pilot', first, 'Atlas', second],
  })
})

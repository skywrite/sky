import { Button, Checkbox, Textarea } from '@mantine/core'
import { useState } from 'react'
import type { Activity } from '#lib/workstreams/types.ts'
import type { Evidence, History, Links } from '../../../service/handler/collections/types.ts'
import { request, errorText } from '../collections/api.ts'
import { DocumentPreview } from '../collections/DocumentPreview.tsx'
import { useWorkstreamDetail } from './WorkstreamDetailContext.ts'

type Basis = NonNullable<Activity['decisionBasis']>

export function DecisionSources({
  value,
  change,
  input,
}: {
  value: Basis
  input?: boolean
  change?: (basis: Basis) => void
}) {
  const { item } = useWorkstreamDetail()
  const [options, set] = useState<Links>()
  const [busy, wait] = useState(false)
  const [error, fail] = useState('')
  const [preview, open] = useState<Evidence>()
  async function load(ref?: Basis['citations'][number]) {
    wait(true)
    fail('')
    try {
      if (!ref) set(await request<Links>('project', { project: item.id }))
      else {
        const history = await request<History>('history', { id: ref.collection })
        const source = history.editions
          .find((e) => e.version === ref.version)
          ?.sources.find((s) => s.sourceId === ref.source && s.revision === ref.revision)
        if (!source)
          throw new Error('The pinned version of “' + ref.title + '” is unavailable. Check its collection history.')
        open(source)
      }
    } catch (e) {
      fail(errorText(e))
    } finally {
      wait(false)
    }
  }
  return (
    <div className="sky-decision-sources">
      {change ? (
        <>
          <Textarea
            label={input ? 'What does this resolve?' : 'Why this choice?'}
            autosize
            minRows={2}
            maxLength={5000}
            value={value.rationale}
            onChange={(e) => change({ ...value, rationale: e.currentTarget.value })}
          />
          <Button onClick={() => void load()} loading={busy && !options}>
            Choose pinned sources
          </Button>
          {options && !options.some((l) => l.approved?.sources.length) && (
            <p>No pinned sources yet. Review and pin a version in Documents to cite it here.</p>
          )}
          {options?.map(
            (link) =>
              link.approved && (
                <div key={link.id}>
                  <strong>
                    {link.name} · {link.approved.created.slice(0, 10)}
                  </strong>
                  {link.approved.sources.map((s) => {
                    const ref = {
                      collection: link.id,
                      version: link.approved!.version,
                      source: s.sourceId,
                      revision: s.revision,
                      title: s.item.title,
                    }
                    const rest = value.citations.filter(
                      (c) => c.collection !== ref.collection || c.source !== ref.source || c.version !== ref.version,
                    )
                    return (
                      <Checkbox
                        key={s.sourceId}
                        label={s.item.title + (s.coverage === 'partial' ? ' · Partial' : '')}
                        description={
                          link.stale ||
                          link.changes?.removed.some((r) => r.sourceId === s.sourceId) ||
                          link.changes?.changed.some((r) => r.before.sourceId === s.sourceId)
                            ? 'Historical version · review changes in Documents'
                            : undefined
                        }
                        checked={rest.length !== value.citations.length}
                        onChange={(e) =>
                          change({ ...value, citations: e.currentTarget.checked ? [...rest, ref] : rest })
                        }
                      />
                    )
                  })}
                </div>
              ),
          )}
        </>
      ) : (
        value.rationale && (
          <p>
            <strong>{input ? 'New information' : 'Why'}</strong> {value.rationale}
          </p>
        )
      )}
      {value.citations.map((c) => (
        <div key={c.collection + c.source + c.version}>
          <button className="skc-link" disabled={busy} onClick={() => void load(c)}>
            {c.title} · {c.revision.slice(0, 12)} ↗
          </button>
          {change && (
            <Button size="xs" onClick={() => change({ ...value, citations: value.citations.filter((s) => s !== c) })}>
              Remove
            </Button>
          )}
        </div>
      ))}
      {error && <p role="alert">{error}</p>}
      {preview && <DocumentPreview item={preview.item} revision={preview.revision} close={() => open(undefined)} />}
    </div>
  )
}

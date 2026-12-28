import { useEffect, useState } from 'react'
import type { AssignmentReport } from '#lib/agents/assignments.ts'
import { request } from '../agents/request.ts'
import type { DialogProps } from './dialog.ts'
import { reviewTarget } from './reviewTarget.ts'
import './ReviewPreview.css'

interface Preview {
  title?: string
  count?: number
  photo?: string
}

// Only count identifiable, titled items. Arbitrary charts and custom views have no implied decisions.
function itemCount(data?: string) {
  if (!data) return
  try {
    const items: unknown = JSON.parse(data)?.items
    if (!Array.isArray(items) || !items.length) return
    const ids = new Set<string>()
    for (const item of items) {
      if (typeof item?.id !== 'string' || !item.id.trim() || typeof item.title !== 'string' || !item.title.trim())
        return
      ids.add(item.id)
    }
    if (ids.size === items.length) return items.length
  } catch {
    // The owner can still open the original request without a count.
  }
}

/** Load details only on the agent's tab. No view code runs until the owner opens the review. */
export function ReviewPreview({ need }: { need: DialogProps<'assignment'>['need'] }) {
  const { agent, work, version, status } = need
  const [preview, setPreview] = useState<Preview>()
  useEffect(() => {
    const controller = new AbortController()
    const path = '/' + encodeURIComponent(agent) + '/assignments'
    void request<AssignmentReport>(path + '?id=' + encodeURIComponent(work), { signal: controller.signal })
      .then(({ selected }) => {
        if (controller.signal.aborted || selected?.id !== work || selected.revision !== version) return
        const target = reviewTarget(selected, status)
        if (!target) return
        const { view, revision } = target
        const query = new URLSearchParams({ id: work, revision, source: 'view', index: '0' })
        setPreview({
          title: view.title,
          count: itemCount(view.data),
          photo:
            view.photos?.length || view.workspacePhotos?.length ? '/agents/_api' + path + '/photo?' + query : undefined,
        })
      })
      .catch(() => {
        // A slow or offline guest must leave the question and its Review button available.
      })
    return () => controller.abort()
  }, [agent, work, version, status])
  const title = preview?.title || need.prompt?.context
  return (
    <>
      {preview?.photo && (
        <img
          className="sky-review-photo"
          loading="lazy"
          src={preview.photo}
          alt=""
          onError={() => setPreview({ ...preview, photo: undefined })}
        />
      )}
      {(title || preview?.count) && (
        <span className="sky-review-title">
          {title}
          {preview?.count && <span>{preview.count === 1 ? '1 item' : preview.count + ' items'}</span>}
        </span>
      )}
    </>
  )
}

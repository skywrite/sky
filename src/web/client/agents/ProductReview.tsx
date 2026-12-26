import { Button } from '@mantine/core'
import { useEffect, useRef, useState } from 'react'
import type { AgentMessage, AssignmentCommand, AssignmentDetails } from '#lib/agents/assignments.ts'
import { productReport, type Product } from '#lib/agents/productReview.ts'
import type { AgentSummary } from '#lib/agents/types.ts'
import { useNarrowLayout } from '../shell/useNarrowLayout.ts'
import { ImagePreview } from './ImagePreview.tsx'
import { agentSettingsHref } from './routes.ts'
import './ProductReview.css'

type Choice = 'research' | 'pass' | undefined
interface Props {
  agent: AgentSummary
  item: AssignmentDetails
  products: Product[]
  busy: boolean
  canChoose: boolean
  webAccess: boolean
  submit: (command: AssignmentCommand | AgentMessage) => Promise<boolean>
  onTitle: (title: string) => void
}

function Photo({ product, src }: { product: Product; src: string }) {
  const [failed, setFailed] = useState(false)
  const title = product.name
  if (!product.photo || failed)
    return (
      <div className="sky-product-missing">
        {product.photo ? (
          <>
            <p>Couldn’t open “{product.photo}”. Check the file and linked folder access in Resources.</p>
            <Button onClick={() => setFailed(false)}>Try again</Button>
          </>
        ) : (
          <p>No matching photo in the report for this product.</p>
        )}
      </div>
    )
  return (
    <ImagePreview className="sky-product-photo" label={'Enlarge photo of ' + title} picture={{ src, title }}>
      <img src={src} alt={title} onError={() => setFailed(true)} />
    </ImagePreview>
  )
}

// Keep only positions and choices in this tab. Never carry an answer to a different draft.
function restore(key: string, count: number): Choice[] {
  try {
    const saved = sessionStorage.getItem(key)
    if (saved?.length === count) return [...saved].map((c) => (c === 'r' ? 'research' : c === 'p' ? 'pass' : undefined))
  } catch {
    // Storage can be unavailable in private browsing.
  }
  return Array.from({ length: count })
}

export function ProductReview({ agent, item, products, busy, canChoose, webAccess, submit, onTitle }: Props) {
  const { id } = item
  const { revision, preview } = productReport(item)
  const attempt = useRef<AgentMessage | null>(null)
  const key = ['sky', 'products', agent.key, id, revision].join('/')
  const immediate = preview && !!item.choices
  const [localChoices, setChoices] = useState(() => restore(key, products.length))
  const choices = immediate ? Array.from<Choice>({ length: products.length }) : localChoices
  if (immediate) for (const answer of item.choices!) choices[answer.index] = answer.choice
  const [index, setIndex] = useState(() => {
    try {
      const position = sessionStorage.getItem(key + '/position')
      if (
        position !== null &&
        Number.isInteger(Number(position)) &&
        Number(position) >= 0 &&
        Number(position) < products.length
      )
        return Number(position)
    } catch {
      /* Storage is optional. */
    }
    return Math.max(0, choices.indexOf(undefined))
  })
  useEffect(() => {
    try {
      sessionStorage.setItem(key + '/position', String(index))
    } catch {
      /* Storage is optional. */
    }
  }, [key, index])
  const product = products[index]
  const chosen = choices.filter(Boolean).length
  const [sending, setSending] = useState(false)
  const card = useRef<HTMLElement>(null)
  const narrow = useNarrowLayout()
  useEffect(() => {
    if (narrow) card.current?.scrollIntoView({ block: 'center' })
  }, [narrow, index])
  useEffect(() => {
    onTitle(product.name)
    return () => onTitle('')
  }, [product.name, onTitle])

  async function finish(next: Choice[]) {
    // One question has one versioned answer. Row numbers identify the exact products without
    // silently copying untrusted guest text into an instruction from the owner.
    const rows = (choice: Choice) => next.flatMap((value, i) => (value === choice ? [i + 1] : [])).join(', ')
    const research = rows('research')
    const pass = rows('pass')
    const feedback = [
      preview
        ? 'My choices for the product table in your progress update, counting data rows from 1.'
        : 'My choices for the product table in your last report, counting data rows from 1.',
      research && 'Research further — rows ' + research + '.',
      pass && 'Pass — rows ' + pass + '.',
      next.includes(undefined) && 'Leave the other products undecided.',
      'Ask me before any purchase.',
    ]
      .filter(Boolean)
      .join('\n')
    setSending(true)
    let saved: boolean
    if (preview) {
      if (attempt.current?.text !== feedback)
        attempt.current = {
          requestId: crypto.randomUUID(),
          text: feedback,
          asFeedback: true,
          replyTo: { id, revision },
        }
      saved = await submit(attempt.current)
    } else {
      saved = await submit({ action: 'revise', id, revision, feedback })
    }
    setSending(false)
    if (!saved) return
    try {
      sessionStorage.removeItem(key)
    } catch {
      // The server already confirmed the answer.
    }
  }

  const continueOtherItems = () =>
    submit({
      action: 'revise',
      id,
      revision,
      feedback:
        'Leave this question open and continue the other already authorized items. Preserve my prior choices. Research public information yourself where permitted. If a lookup is unavailable, record the gap and move on. This grants no new access or purchase approval.',
    })

  const choose = (choice: Choice) => {
    if (busy || sending) return
    const next = [...choices]
    next[index] = choice
    if (immediate && choice) {
      setSending(true)
      void submit({ action: 'choose', id, revision, index, choice }).then((saved) => {
        setSending(false)
        if (!saved) return
        const remaining = next.indexOf(undefined, index + 1)
        const nextIndex = remaining < 0 ? next.indexOf(undefined) : remaining
        if (nextIndex >= 0) setIndex(nextIndex)
      })
      return
    }
    setChoices(next)
    try {
      sessionStorage.setItem(key, next.map((c) => (c === 'research' ? 'r' : c === 'pass' ? 'p' : '-')).join(''))
    } catch {
      // The choices remain available on this page.
    }
    if (!choice) return
    const after = next.indexOf(undefined, index + 1)
    const remaining = after === -1 ? next.indexOf(undefined) : after
    if (remaining === -1) void finish(next)
    else setIndex(remaining)
  }

  const query = new URLSearchParams({ id, revision, index: String(index) })
  const src = '/agents/_api/' + encodeURIComponent(agent.key) + '/assignments/photo?' + query
  const choice = choices[index]
  return (
    <section className="sky-product-review" aria-label="Product Review" ref={card}>
      <div className="sky-product-card">
        <Photo product={product} src={src} key={src} />
        <div className="sky-product-info">
          <div className="sky-product-navigation">
            <span>
              Product {index + 1} of {products.length}
            </span>
            {products.length > 1 && (
              <>
                <button type="button" disabled={index === 0} onClick={() => setIndex(index - 1)}>
                  Previous
                </button>
                <button type="button" disabled={index + 1 === products.length} onClick={() => setIndex(index + 1)}>
                  Next
                </button>
              </>
            )}
          </div>
          <div className="sky-product-facts" aria-live="polite" aria-atomic="true">
            <h2>{product.name}</h2>
            <p className="sky-product-seller">
              {[
                product.seller,
                !product.price || /^(not shown|unknown|unverified)$/i.test(product.price)
                  ? 'Price unconfirmed'
                  : product.price,
              ]
                .filter(Boolean)
                .join(' · ')}
            </p>
            {product.uncertainPhoto && <p>Check the photo match. The report didn’t identify this file.</p>}
            {product.match && (
              <p>
                <strong>Match</strong> {product.match}
              </p>
            )}
            {product.concern && (
              <p>
                <strong>Concern</strong> {product.concern}
              </p>
            )}
            {product.recommendation && (
              <p>
                <strong>Suggestion</strong> {product.recommendation}
              </p>
            )}
          </div>
          {item.status === 'waiting' && !canChoose && (
            <div className="sky-product-continue">
              {webAccess && (
                <p>
                  <strong>{agent.name} asked for web access.</strong> A reply can’t grant it.{' '}
                  <a href={agentSettingsHref(agent.key, 'software')}>Software &amp; Updates</a>
                </p>
              )}
              <Button variant="primary" disabled={busy} onClick={() => void continueOtherItems()}>
                Continue other items
              </Button>
              <p>Leaves this open. No new access or purchase approval.</p>
            </div>
          )}
          {canChoose && !(immediate && choice) && (
            <div className="sky-agent-buttons">
              <Button
                variant={choice === 'pass' ? 'default' : 'primary'}
                disabled={busy}
                aria-pressed={choice === 'research'}
                onClick={() => choose('research')}
              >
                Research further
              </Button>
              <Button
                variant={choice === 'pass' ? 'primary' : 'default'}
                disabled={busy}
                aria-pressed={choice === 'pass'}
                onClick={() => choose('pass')}
              >
                Pass
              </Button>
              {choice && (
                <Button variant="subtle" disabled={busy} onClick={() => choose(undefined)}>
                  Undo
                </Button>
              )}
            </div>
          )}
        </div>
      </div>
      {canChoose && (
        <div className="sky-product-footer">
          <span role="status">
            {preview && !sending && !chosen && 'Optional feedback. '}
            {immediate
              ? sending
                ? 'Saving choice…'
                : chosen + ' of ' + products.length + ' saved. Each choice goes to ' + agent.name + ' immediately.'
              : sending
                ? 'Sending choices…'
                : chosen === products.length
                  ? 'Delivery unconfirmed.'
                  : (chosen ? chosen + ' of ' + products.length + ' chosen. ' : '') +
                    'Your last choice sends the answers to ' +
                    agent.name +
                    '.'}
          </span>
          {!immediate && !!chosen && !sending && (
            <Button variant="subtle" disabled={busy} onClick={() => void finish(choices)}>
              {chosen === products.length ? 'Try again' : 'Finish early'}
            </Button>
          )}
        </div>
      )}
    </section>
  )
}

import type { WritingDraft } from '#lib/writingVoice/draftTypes.ts'
import { ServiceLogo } from '../day/ServiceLogo.tsx'

function mediumService(medium: string): string {
  const lower = medium.toLowerCase()
  if (/mail/.test(lower)) return 'email'
  if (/slack/.test(lower)) return 'slack'
  if (/whatsapp/.test(lower)) return 'whatsapp'
  if (/signal/.test(lower)) return 'signal'
  if (/telegram/.test(lower)) return 'telegram'
  if (/imessage|sms|text/.test(lower)) return 'imessage'
  return medium
}

export function DraftHeading({ input }: Pick<WritingDraft, 'input'>) {
  return (
    <div className="sky-writing-draft-identity">
      <ServiceLogo service={mediumService(input.medium)} />
      <div className="sky-writing-draft-title">
        <strong>{input.medium}</strong>
        {input.recipient && <span>· {input.recipient}</span>}
      </div>
    </div>
  )
}

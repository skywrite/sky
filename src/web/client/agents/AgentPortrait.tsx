import { Avatar } from '@mantine/core'
import type { AgentSummary } from '#lib/agents/types.ts'
import { ImagePreview } from './ImagePreview.tsx'
import { portrait } from './pictures.ts'
import './AgentPortrait.css'

interface Props {
  agent?: Pick<AgentSummary, 'name' | 'key' | 'portraitVersion'>
  name?: string
  size?: number
  preview?: boolean
}

export function AgentPortrait({ agent, name, size = 54, preview }: Props) {
  const photo = portrait(agent)
  const avatar = (
    <span className="sky-agent-portrait" role="img" aria-label="AI agent" style={{ width: size }}>
      <Avatar
        component="span"
        size="100%"
        radius="50%"
        color="blue"
        src={photo?.src}
        alt=""
        classNames={{ placeholder: 'sky-agent-portrait-initials' }}
      >
        {(agent?.name ?? name)?.trim()[0]?.toUpperCase()}
      </Avatar>
      <span className="sky-agent-portrait-badge">AI</span>
    </span>
  )
  if (!preview || !photo) return avatar
  return (
    <ImagePreview className="sky-agent-photo" picture={photo} label={'View and download ' + photo.title}>
      {avatar}
    </ImagePreview>
  )
}

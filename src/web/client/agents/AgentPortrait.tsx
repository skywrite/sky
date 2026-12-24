import { Avatar } from '@mantine/core'
import type { AgentSummary } from '#lib/agents/types.ts'
import { ImagePreview } from './ImagePreview.tsx'
import { portrait } from './pictures.ts'
import './AgentPortrait.css'

interface Props {
  agent?: Pick<AgentSummary, 'name' | 'key' | 'portraitVersion' | 'portraitPending'>
  name?: string
  src?: string
  onImageError?: () => void
  size?: number
  preview?: boolean
}

export function AgentPortrait({ agent, name, src, onImageError, size = 54, preview }: Props) {
  const photo = portrait(agent)
  const generating = agent?.portraitPending && !photo
  const avatar = (
    <span
      className="sky-agent-portrait"
      role="img"
      aria-label={generating ? 'Generating ' + agent.name + '’s profile photo' : 'AI agent'}
      aria-busy={generating}
      style={{ width: size }}
    >
      <Avatar
        component="span"
        size="100%"
        radius="50%"
        color="blue"
        src={photo?.src ?? src}
        imageProps={{ onError: onImageError }}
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

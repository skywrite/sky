import type { AgentSummary } from '#lib/agents/types.ts'

const imageTypes = ['image/png', 'image/jpeg', 'image/webp']
export const photoAccept = imageTypes.join(',')

export async function cropPhoto(file: File) {
  if (file.size > 8 * 1024 * 1024 || !imageTypes.includes(file.type))
    throw new Error('Choose a PNG, JPEG or WebP photo up to 8 MB.')
  const bitmap = await createImageBitmap(file).catch(() => {
    throw new Error('Sky couldn’t read this photo. Choose a different PNG, JPEG or WebP image.')
  })
  try {
    const canvas = document.createElement('canvas')
    const size = Math.min(bitmap.width, bitmap.height)
    canvas.width = canvas.height = Math.min(1024, size)
    canvas
      .getContext('2d')!
      .drawImage(
        bitmap,
        (bitmap.width - size) / 2,
        (bitmap.height - size) / 2,
        size,
        size,
        0,
        0,
        canvas.width,
        canvas.height,
      )
    return canvas
  } finally {
    bitmap.close()
  }
}

export interface Picture {
  src: string
  title: string
  download: string
}

const png = (title: string) => title.replace(/[^a-zA-Z0-9-]+/g, '-') + '.png'

export function portrait(agent?: Pick<AgentSummary, 'key' | 'name' | 'portraitVersion'>): Picture | undefined {
  if (agent?.portraitVersion === undefined) return
  return {
    src: '/agents/_api/' + encodeURIComponent(agent.key) + '/portrait?v=' + agent.portraitVersion,
    title: agent.name + '’s photo',
    download: png(agent.name + '-portrait'),
  }
}

export function chatPicture(agent: string, requestId: string, title: string): Picture {
  return {
    src: '/agents/_api/' + encodeURIComponent(agent) + '/chat/' + encodeURIComponent(requestId) + '/image',
    title,
    download: png(title),
  }
}

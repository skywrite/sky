import type { Tool } from 'ai'
import type { Result } from './protocol.ts'

type ModelOutput = Awaited<ReturnType<NonNullable<Tool['toModelOutput']>>>

export const LINKED_FOLDER_SOURCE_PREFIX = 'linked-folder:'

function linkedSourcePath(toolCallId: string, input: unknown, output: unknown): string {
  const request =
    input && typeof input === 'object' && 'request' in input ? (input as { request?: unknown }).request : input
  if (request && typeof request === 'object') {
    const { folder, path } = request as { folder?: unknown; path?: unknown }
    if (typeof path === 'string' && path.trim()) {
      const prefix = typeof folder === 'string' && folder.trim() ? `${folder.trim()}/` : ''
      return `${LINKED_FOLDER_SOURCE_PREFIX}${prefix}${path.trim()}`
    }
  }
  if (output && typeof output === 'object' && typeof (output as { message?: unknown }).message === 'string') {
    const match = /^Read “(.+)”\./.exec((output as { message: string }).message)
    if (match?.[1]) return `${LINKED_FOLDER_SOURCE_PREFIX}${match[1]}`
  }
  return `${LINKED_FOLDER_SOURCE_PREFIX}${toolCallId}`
}

// The engine records tool results. Pass image bytes to the model once without
// saving base64 in tool history or asking a text model to interpret a filename.
export function brokerOutput() {
  const images = new Map<string, NonNullable<Result['image']>>()
  return {
    remember(id: string, result: Result) {
      if (!result.image) return result
      const { image, ...summary } = result
      images.set(id, image)
      return summary
    },
    toModelOutput({
      toolCallId,
      input,
      output,
    }: {
      toolCallId: string
      input?: unknown
      output: unknown
    }): ModelOutput {
      const image = images.get(toolCallId)
      images.delete(toolCallId)
      if (!image) return { type: 'json', value: output as never }
      return {
        type: 'content',
        value: [
          { type: 'text', text: JSON.stringify(output) },
          {
            type: 'file',
            mediaType: image.mediaType,
            filename: 'preview.jpg',
            data: { type: 'data', data: image.data },
            providerOptions: {
              sky: {
                sourcePath: linkedSourcePath(toolCallId, input, output),
              },
            },
          },
        ],
      }
    },
  }
}

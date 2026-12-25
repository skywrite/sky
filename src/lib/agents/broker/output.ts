import type { Tool } from 'ai'
import type { Result } from './protocol.ts'

type ModelOutput = Awaited<ReturnType<NonNullable<Tool['toModelOutput']>>>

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
    toModelOutput({ toolCallId, output }: { toolCallId: string; output: unknown }): ModelOutput {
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
          },
        ],
      }
    },
  }
}

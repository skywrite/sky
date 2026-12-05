/**
 * A markdown_pdf draft reaches the model as its pages, so the chat checks the layout from the tool result.
 * Opening the draft with read_file instead would copy every draft into the day's notebook attachments.
 */
import { readFile } from 'node:fs/promises'
import * as path from 'node:path'
import type { JSONValue, Tool } from 'ai'
import { MAX_FILE_BYTES } from './fileTools.ts'

type ToolResultOutput = Awaited<ReturnType<NonNullable<Tool['toModelOutput']>>>

/** The tool result as the model receives it: a draft's PDF attached, anything else as plain JSON. */
export async function pdfDraftModelOutput({ output }: { output: unknown }): Promise<ToolResultOutput> {
  const result = output as Record<string, JSONValue>
  if (result?.success !== true || result.draft !== true || typeof result.pdfPath !== 'string') {
    return { type: 'json', value: result }
  }
  let data: Buffer
  try {
    data = await readFile(result.pdfPath)
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error)
    return { type: 'json', value: { ...result, warning: `The draft's pages could not be shown: ${reason}` } }
  }
  if (data.length > MAX_FILE_BYTES) {
    return { type: 'json', value: { ...result, warning: 'The draft is too large to show its pages.' } }
  }
  return {
    type: 'content',
    value: [
      { type: 'text', text: `${JSON.stringify(result)}\n\nThe draft's pages are attached below.` },
      {
        type: 'file',
        mediaType: 'application/pdf',
        filename: path.basename(result.pdfPath),
        data: { type: 'data', data: data.toString('base64') },
        providerOptions: { sky: { sourcePath: result.pdfPath, attachmentPath: result.pdfPath } },
      },
    ],
  }
}

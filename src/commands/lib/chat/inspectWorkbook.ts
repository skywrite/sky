import * as path from 'node:path'
import { tool } from 'ai'
import { z } from 'zod'
import { MAX_RANGES } from '#lib/spreadsheets/inspection.ts'
import { retainAttachment, type FileToolsOptions } from './fileTools.ts'
import { resolveReadFile } from './resolveReadFile.ts'

const filePath = z.string().trim().min(1).max(4096)
const inputSchema = z.object({
  path: filePath,
  document: filePath.optional(),
  ranges: z
    .array(z.string().trim().min(1).max(300))
    .min(1)
    .max(MAX_RANGES)
    .optional()
    .describe('Bounded A1 ranges including the tab, e.g. Budget!B2:E20.'),
  offset: z.number().int().nonnegative().optional().describe('Cell offset from next.'),
})

export function createInspectWorkbookTool(options: FileToolsOptions) {
  return tool({
    description:
      'Inspect an attached or local .xlsx without uploading or recalculating it. Use the same path and optional document as read_file. Omit ranges for tab names, visibility and dimensions. Supply ranges to see formulas, direct A1 references, literals, stored results, displayed text, errors, formats, notes and validation. Blank cells are omitted. Follow next until complete.',
    inputSchema,
    execute: async (input: z.infer<typeof inputSchema>, execution) => {
      const { abortSignal } = execution
      abortSignal?.throwIfAborted()
      const found = await resolveReadFile(input, options)
      if ('error' in found) return found
      if (!found.info.isFile() || path.extname(found.file).toLowerCase() !== '.xlsx')
        return { success: false, error: `Choose an .xlsx file to inspect. Use read_file for "${input.path}".` }
      try {
        const { inspectWorkbook } = await import('#lib/spreadsheets/workbook.ts')
        const result = await inspectWorkbook(
          found.file,
          input.ranges ? { ranges: input.ranges, offset: input.offset } : undefined,
        )
        abortSignal?.throwIfAborted()
        const copied = await retainAttachment(found.file, options)
        if (!copied) return { success: false, error: `No such file: ${found.file}` }
        return {
          success: true,
          path: copied.path,
          ...result,
          ...('next' in result && result.next ? { next: { path: copied.path, ...result.next } } : {}),
        }
      } catch (error) {
        abortSignal?.throwIfAborted()
        const reason = error instanceof Error ? error.message : String(error)
        return { success: false, error: `Could not inspect "${input.path}". ${reason}` }
      }
    },
  })
}

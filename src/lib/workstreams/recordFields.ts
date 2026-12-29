import { z } from 'zod'
import { PlainDate } from '#universal/dates/nbdt/mod.ts'

export const WorkDate = z.string().refine((value) => {
  try {
    return /^\d{4}-\d{2}-\d{2}$/.test(value) && new PlainDate(value).ymd === value
  } catch {
    return false
  }
}, 'Use a valid YYYY-MM-DD date.')

export const Id = z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,95}$/)

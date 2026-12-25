import { fileHref } from '../explorer/explorer.tsx'
import { meetingHref } from '../meetings/route.ts'
import { messageHref } from '../messages/messageRoute.ts'

/** The page that shows a saved message or meeting. Anything else opens in the notebook's files. */
export const savedHref = (file: string): string => messageHref(file) ?? meetingHref(file) ?? fileHref(file)

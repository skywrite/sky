import { Buffer } from 'node:buffer'
import { emailFileError } from '#lib/messaging/emailFiles.ts'
import type { GmailAddress } from './gmail.ts'

export interface MimeAttachment {
  filename: string
  contentType: string
  data: Uint8Array
}

// RFC 5322 / MIME message builder for Gmail.
// HTML (not text/plain) so Gmail opens the draft in its normal rich compose,
// where paragraphs flow — a text/plain draft opens in plain-text mode, which
// hard-wraps lines at ~76 columns on send.

export interface MimeMessageInput {
  from?: GmailAddress
  to?: GmailAddress[]
  cc?: GmailAddress[]
  bcc?: GmailAddress[]
  subject?: string
  /** RFC 822 Message-ID of the message this replies to, angle brackets included. */
  inReplyTo?: string
  /** RFC 822 References header value: the thread's Message-IDs, space-separated. */
  references?: string
  /** HTML body (see emailHtml.ts); any line-ending style, normalized to CRLF. */
  html: string
  attachments?: readonly MimeAttachment[]
  /** The computer-use export flow has a separate, stricter single-PDF contract. */
  pdf?: { filename: string; data: Uint8Array }
}

const CRLF = '\r\n'
/** RFC 2047 caps an encoded-word at 75 chars: 45 UTF-8 bytes → 60 base64 chars + 12 chars of framing. */
const ENCODED_WORD_BYTES = 45
/** RFC 2045 line limit for base64 bodies. */
const BASE64_LINE = 76

export function buildMimeMessage(input: MimeMessageInput): string {
  const headers: string[] = []
  const addressHeader = (name: string, list: GmailAddress[] | undefined) => {
    if (list && list.length > 0) headers.push(`${name}: ${list.map(formatAddress).join(', ')}`)
  }
  if (input.from) addressHeader('From', [input.from])
  addressHeader('To', input.to)
  addressHeader('Cc', input.cc)
  addressHeader('Bcc', input.bcc)
  const subject = encodeHeaderText(input.subject ?? '')
  if (subject) headers.push(`Subject: ${subject}`)
  // Message-IDs are ASCII by construction; singleLine guards against header injection.
  const idHeader = (name: string, value: string | undefined) => {
    const clean = encodeHeaderText(value ?? '')
    if (clean) headers.push(`${name}: ${clean}`)
  }
  idHeader('In-Reply-To', input.inReplyTo)
  idHeader('References', input.references)
  headers.push('MIME-Version: 1.0')
  const html = [
    'Content-Type: text/html; charset="UTF-8"',
    'Content-Transfer-Encoding: base64',
    '',
    base64Lines(Buffer.from(input.html.replace(/\r\n?|\n/g, CRLF), 'utf-8')),
  ]
  let files = input.attachments ?? []
  if (input.pdf) {
    const { filename, data } = input.pdf
    if (
      files.length ||
      !/^[A-Za-z0-9][A-Za-z0-9 ._-]{0,115}\.pdf$/i.test(filename) ||
      !data.byteLength ||
      data.byteLength > 9_000_000
    )
      throw new Error('Invalid PDF attachment.')
    files = [{ filename, data, contentType: 'application/pdf' }]
  }
  if (!files.length) return [...headers, ...html, ''].join(CRLF)
  const problem = emailFileError(files.map(({ filename, data }) => ({ name: filename, size: data.byteLength })))
  if (problem) throw new Error(problem)
  const boundary = 'sky-' + crypto.randomUUID()
  const parts = [...headers, 'Content-Type: multipart/mixed; boundary="' + boundary + '"', '', '--' + boundary, ...html]
  for (const { filename, data, contentType } of files) {
    const type =
      /^[\w.+-]+\/[\w.+-]+$/.test(contentType) && !/^multipart\//i.test(contentType)
        ? contentType
        : 'application/octet-stream'
    // MIME parameters use RFC 2231 for UTF-8. Only the leaf name goes on the wire.
    const parameter = isPrintableAscii(filename)
      ? 'filename="' + filename.replaceAll('"', '\\"') + '"'
      : "filename*=UTF-8''" +
        encodeURIComponent(filename).replace(/['()*]/g, (ch) => '%' + ch.charCodeAt(0).toString(16))
    parts.push(
      '--' + boundary,
      'Content-Type: ' + type,
      'Content-Disposition: attachment; ' + parameter,
      'Content-Transfer-Encoding: base64',
      '',
      base64Lines(data),
    )
  }
  parts.push('--' + boundary + '--', '')
  return parts.join(CRLF)
}

/** `"Jane Doe" <jane@example.com>`; a non-ASCII display name becomes an encoded-word. */
export function formatAddress(address: GmailAddress): string {
  const mailbox = (address.address ?? '').trim()
  if (!mailbox) throw new Error(`Recipient has no email address: ${address.name ?? '(unnamed)'}`)
  const name = singleLine(address.name ?? '').trim()
  if (!name) return mailbox
  const display = isPrintableAscii(name) ? `"${name.replace(/(["\\])/g, '\\$1')}"` : encodeWords(name)
  return `${display} <${mailbox}>`
}

/** Header text as one logical line: verbatim when printable ASCII, RFC 2047 encoded-words otherwise. */
export function encodeHeaderText(text: string): string {
  const clean = singleLine(text).trim()
  return isPrintableAscii(clean) ? clean : encodeWords(clean)
}

/** A header value must be one line — a CR/LF inside it would start a new header (Bcc injection). */
function singleLine(text: string): string {
  return text.replace(/[\r\n]+/g, ' ')
}

function isPrintableAscii(text: string): boolean {
  return /^[\x20-\x7e]*$/.test(text)
}

/** Split on code points so no UTF-8 sequence straddles two encoded-words; fold with CRLF + space. */
function encodeWords(text: string): string {
  const words: string[] = []
  let current = ''
  for (const ch of text) {
    if (Buffer.byteLength(current + ch, 'utf-8') > ENCODED_WORD_BYTES) {
      words.push(current)
      current = ''
    }
    current += ch
  }
  if (current) words.push(current)
  return words.map((w) => `=?UTF-8?B?${Buffer.from(w, 'utf-8').toString('base64')}?=`).join(`${CRLF} `)
}

function base64Lines(bytes: Uint8Array): string {
  const text = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('base64')
  const lines: string[] = []
  for (let i = 0; i < text.length; i += BASE64_LINE) lines.push(text.slice(i, i + BASE64_LINE))
  return lines.join(CRLF)
}

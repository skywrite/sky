import type { CallOptions, McpToolDefinition, McpToolResult } from '../mcp/client.ts'

export interface RecoverableBrowserSession {
  listTools(): Promise<McpToolDefinition[]>
  callTool(name: string, args: Record<string, unknown>, options?: CallOptions): Promise<McpToolResult>
  recoveryUrl(): string | undefined
  close(): Promise<void>
}

// The host verifies downloads using worker receipts. Preserve them and the redacted
// download notices even when a later snapshot becomes the tool's final answer.
function carryDownloads(from: McpToolResult, into: McpToolResult): McpToolResult {
  const prior = (from.structuredContent as { downloads?: unknown[] } | undefined)?.downloads
  if (!prior?.length) return into
  const current = into.structuredContent as { downloads?: unknown[] } | undefined
  return {
    ...into,
    content: [...from.content, ...into.content],
    structuredContent: { ...current, downloads: [...prior, ...(current?.downloads ?? [])] },
  }
}

/** Replaces a stalled or disconnected task page in the same worker, without replaying an uncertain action. */
export class RecoveringBrowserSession {
  private recoveries = 0
  private ended = false

  constructor(
    private session: RecoverableBrowserSession,
    private readonly create: () => Promise<RecoverableBrowserSession>,
  ) {}

  listTools(): Promise<McpToolDefinition[]> {
    return this.session.listTools()
  }

  async close(): Promise<void> {
    this.ended = true
    await this.session.close()
  }

  async callTool(name: string, args: Record<string, unknown>, options: CallOptions = {}): Promise<McpToolResult> {
    const reply = await this.session.callTool(name, args, options)
    const state = reply.structuredContent as { kind?: string; reason?: string } | undefined
    if (
      !reply.isError ||
      (state?.kind !== 'browser_timeout' && state?.kind !== 'browser_unavailable') ||
      name === 'sign_in' ||
      this.ended ||
      options.signal?.aborted
    )
      return reply
    if (this.recoveries >= 2) return reply
    this.recoveries++
    const recovered = await this.reconnect(name, args, options, reply, state.reason ?? state.kind)
    return recovered === reply ? reply : carryDownloads(reply, recovered)
  }

  private async reconnect(
    name: string,
    args: Record<string, unknown>,
    options: CallOptions,
    reply: McpToolResult,
    interruption: string,
  ): Promise<McpToolResult> {
    const url = this.session.recoveryUrl()
    const lost =
      interruption === 'browser_timeout' ? 'stopped receiving browser responses' : 'lost control of the task tab'
    let replacement: RecoverableBrowserSession
    try {
      await this.session.close()
      if (this.ended || options.signal?.aborted) return reply
      replacement = await this.create()
    } catch {
      if (this.ended || options.signal?.aborted) return reply
      return {
        isError: true,
        content: [
          {
            type: 'text',
            text: `Sky ${lost} and could not reconnect. Check Settings → Browser Automation and verify any changes or downloads before retrying.`,
          },
        ],
        structuredContent: { kind: 'browser_unavailable', interruption },
      }
    }
    if (this.ended || options.signal?.aborted) {
      await replacement.close()
      return reply
    }
    this.session = replacement
    // Only the worker's last observed HTTPS origin and path can be reopened. Never
    // reconstruct a failed navigation from tool arguments or forward query secrets.
    const opened = url ? await replacement.callTool('browser_navigate', { url }, options) : undefined
    if (opened) {
      if (this.ended || options.signal?.aborted) return reply
      if (opened.isError)
        return {
          ...opened,
          content: [
            {
              type: 'text',
              text: `Sky ${lost} and reconnected, but could not reopen the last page. Check the site and any downloads before retrying.`,
            },
            ...opened.content,
          ],
          structuredContent: { ...(opened.structuredContent as object), interruption },
        }
    }
    // Snapshots are read-only. Input actions are never retried here: inspect the
    // page and existing files first, including after an upload or download click.
    const message = `Sky ${lost} and reconnected ${url ? 'to the last page' : 'in a blank tab'}. Downloaded files were kept. Check the page and files before repeating the previous action.`
    const snapshot = name === 'browser_snapshot' ? await replacement.callTool(name, args, options) : undefined
    const result: McpToolResult = {
      content: [{ type: 'text', text: message }, ...(snapshot?.content ?? [])],
      isError: snapshot?.isError ?? true,
      structuredContent: {
        ...(snapshot ? (snapshot.structuredContent as object) : { kind: 'browser_recovered' }),
        interruption,
      },
    }
    return opened ? carryDownloads(opened, result) : result
  }
}

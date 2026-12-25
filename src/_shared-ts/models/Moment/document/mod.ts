import { type Attachment, attachmentsToYaml } from '#shared/models/Markdown/Document/attachment.ts'
import Document from '#shared/models/Markdown/Document/mod.ts'
import type { RelEntry } from '#shared/models/Markdown/Document/relationships.ts'
import TagSet from '#shared/models/TagSet/mod.ts'
import { PlainDateTime, When } from '#universal/dates/nbdt/mod.ts'

export default class MomentDocument extends Document {
  constructor(yaml: Record<string, unknown> = {}, markdown = '', yamlError?: string) {
    const normalizedYaml = { ...yaml }
    if (normalizedYaml['tags'] !== undefined && normalizedYaml['tags'] !== null) {
      const tags = TagSet.fromUnknown(normalizedYaml['tags'])
      const rendered = String(tags)
      if (rendered) normalizedYaml['tags'] = rendered
      else delete normalizedYaml['tags']
    }

    super(normalizedYaml, markdown, yamlError)
  }

  get summary(): string {
    const raw = this.yaml['summary']
    return raw === undefined || raw === null ? '' : String(raw)
  }

  get when(): When | undefined {
    if (this.yaml['when'] === undefined || this.yaml['when'] === null) return undefined
    try {
      return When.fromYaml(this.yaml['when'])
    } catch {
      return undefined
    }
  }

  get where(): string | undefined {
    const raw = this.yaml['where']
    if (raw === undefined || raw === null) return undefined
    const text = String(raw).trim()
    return text || undefined
  }

  get who(): string | undefined {
    const raw = this.yaml['who']
    if (raw === undefined || raw === null) return undefined
    if (Array.isArray(raw)) return raw.map(String).join(', ')
    const text = String(raw).trim()
    return text || undefined
  }

  static create(props: {
    summary: string
    when?: When | PlainDateTime | string
    where?: string
    who?: string | string[]
    tags?: TagSet | string
    rel?: string | RelEntry[]
    attachments?: Attachment[]
    body?: string
  }): MomentDocument {
    const whenVal =
      typeof props.when === 'string'
        ? props.when.trim() || undefined
        : props.when instanceof When
          ? props.when.toYaml()
          : props.when
            ? When.from(props.when).toYaml()
            : undefined
    const yaml: Record<string, unknown> = {
      summary: props.summary,
      ...(whenVal ? { when: whenVal } : {}),
      type: 'Moment',
      ...(props.who && (typeof props.who === 'string' ? props.who.trim() : props.who.length > 0)
        ? { who: props.who }
        : {}),
      ...(props.where?.trim() ? { where: props.where.trim() } : {}),
      ...(props.rel && (typeof props.rel === 'string' ? props.rel.trim() : props.rel.length > 0)
        ? { rel: props.rel }
        : {}),
      ...(props.tags && String(props.tags).trim() ? { tags: props.tags } : {}),
      ...(props.attachments && props.attachments.length > 0
        ? {
            attachments: attachmentsToYaml(props.attachments),
          }
        : {}),
    }

    const body = props.body?.trim()
    const markdown = body ? `# ${props.summary}\n\n${body}\n` : `# ${props.summary}\n`
    return new MomentDocument(yaml, markdown)
  }

  static override fromMarkdown(contentsWithYamlHeader: string): MomentDocument {
    const doc = super.fromMarkdown(contentsWithYamlHeader)
    return new MomentDocument(doc.yaml, doc.markdown, doc.yamlError)
  }
}

import { joinFrontmatter, renameAttachment, splitFrontmatter } from '../../web/client/frontmatter/model.ts'

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function encodeTargetPath(file: string): string {
  return file.split('/').map(encodeURIComponent).join('/')
}

/**
 * Rewrite references to `oldFile` -> `newFile` in both YAML frontmatter (`attachments[].file`)
 * and inline Markdown links/images (`![alt](oldFile)`, `[text](oldFile)`, `<img src="oldFile">`).
 * Preserves YAML comments, `rel`/`caption` metadata, alt text, titles, and unrelated prose.
 */
export function rewriteAttachmentReferencesInMarkdown(
  markdown: string,
  oldFile: string,
  newFile: string,
): { markdown: string; changed: boolean } {
  if (!oldFile || !newFile || oldFile === newFile) return { markdown, changed: false }

  const { frontmatter, body } = splitFrontmatter(markdown)
  let nextFrontmatter = frontmatter
  let changed = false

  if (frontmatter !== null) {
    const updated = renameAttachment(frontmatter, oldFile, newFile).replace(/\n$/, '')
    if (updated !== frontmatter) {
      nextFrontmatter = updated
      changed = true
    }
  }

  const encodedOld = encodeTargetPath(oldFile)
  const encodedNew = encodeTargetPath(newFile)
  const variants = [...new Set([oldFile, encodedOld])]
  let nextBody = body

  for (const variant of variants) {
    const escaped = escapeRegExp(variant)
    const replacement = variant === encodedOld && encodedOld !== oldFile ? encodedNew : newFile

    // Markdown links & images: `](oldFile)`, `](./oldFile)`, `](oldFile "title")`, `](<oldFile>)`
    const mdTargetRe = new RegExp(`(\\]\\(\\s*<?(?:\\.\\/)?)${escaped}(>?)(?=[\\s)?#]|$)`, 'g')
    nextBody = nextBody.replace(mdTargetRe, (_m, prefix: string, suffix: string) => {
      changed = true
      return `${prefix}${replacement}${suffix}`
    })

    // HTML img/a/source tags: `src="oldFile"`, `src="./oldFile"`, `href="oldFile"`
    const htmlAttrRe = new RegExp(`(\\b(?:src|href)=["'](?:\\.\\/)?)${escaped}(?=["'?#])`, 'g')
    nextBody = nextBody.replace(htmlAttrRe, (_m, prefix: string) => {
      changed = true
      return `${prefix}${replacement}`
    })
  }

  if (!changed) return { markdown, changed: false }
  return {
    markdown: joinFrontmatter(nextFrontmatter, nextBody),
    changed: true,
  }
}

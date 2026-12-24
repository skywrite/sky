import { assert, test } from '#test'
import { rewriteAttachmentReferencesInMarkdown } from './rewriteMarkdown.ts'

test('rewriteAttachmentReferencesInMarkdown updates YAML attachments and inline image links losslessly', () => {
  const original = `---
when: 2026-06-14
# keep comment
attachments:
  - file: IMG 4821.jpg
    rel: Jane Doe
    caption: Golden hour at the hill.
  - file: other.jpg
---

# Park Day

![Kite sunset](IMG%204821.jpg)

Also see [the photo](./IMG 4821.jpg "Park") and <img src="IMG 4821.jpg" alt="inline" />.

Unrelated mention of IMG 4821.jpg in plain prose stays untouched.
`

  const res = rewriteAttachmentReferencesInMarkdown(original, 'IMG 4821.jpg', '2026-06-14_Jane_Kite.jpg')

  assert({
    given: 'a Markdown note with frontmatter attachment, percent-encoded inline image, link, HTML img, and plain prose',
    should: 'rewrite YAML file and Markdown/HTML links while preserving comments, metadata, and plain prose',
    actual: {
      changed: res.changed,
      hasComment: res.markdown.includes('# keep comment'),
      hasRelAndCaption:
        res.markdown.includes('rel: Jane Doe') && res.markdown.includes('caption: Golden hour at the hill.'),
      hasNewYamlFile: res.markdown.includes('file: 2026-06-14_Jane_Kite.jpg'),
      hasOtherYamlFile: res.markdown.includes('file: other.jpg'),
      hasNewMdImg: res.markdown.includes('![Kite sunset](2026-06-14_Jane_Kite.jpg)'),
      hasNewMdLink: res.markdown.includes('[the photo](./2026-06-14_Jane_Kite.jpg "Park")'),
      hasNewHtmlImg: res.markdown.includes('<img src="2026-06-14_Jane_Kite.jpg" alt="inline" />'),
      proseUntouched: res.markdown.includes('Unrelated mention of IMG 4821.jpg in plain prose stays untouched.'),
    },
    expected: {
      changed: true,
      hasComment: true,
      hasRelAndCaption: true,
      hasNewYamlFile: true,
      hasOtherYamlFile: true,
      hasNewMdImg: true,
      hasNewMdLink: true,
      hasNewHtmlImg: true,
      proseUntouched: true,
    },
  })
})

import { assert, test } from '#test'
import {
  type ChatFileRef,
  isReferenceClip,
  referenceClipUrl,
  referenceIdOf,
  splitChatFiles,
  withChatFiles,
} from './chatFiles.ts'

test('what is attached to a message comes back off it, and a link in its own words stays', () => {
  const files: ChatFileRef[] = [
    { name: 'Atlas [draft].pdf', url: '/chat/files/2026-12-06/2026-12-06_Atlas.pdf' },
    { name: 'Atlas deck', url: 'https://docs.google.com/presentation/d/abc123/edit#slide=id.p1' },
    { name: 'Checklist', url: '/explorer/library/travel/Checklist%20%28v2%29.md' },
    { name: 'Beach house', url: referenceClipUrl('2026-12-06_084233_Beach-house') },
  ]
  const words = 'Make the next one like [this deck](https://example.com/deck)'
  const back = splitChatFiles(withChatFiles(words, files))
  assert({
    given: 'a message that ends in a link of its own, sent with a file, a deck, a note and a reference file',
    should: 'give back the same words and the same four, and tell the file from what lives elsewhere',
    actual: [back, back.files.map(isReferenceClip), splitChatFiles(words)],
    expected: [{ text: words, files }, [false, true, true, true], { text: words, files: [] }],
  })
})

test('a reference file is named by its address, and a broken address names nothing', () => {
  const id = '2026-12-06_084233_Atlas-100%'
  assert({
    given: 'the address made for an id, another page’s address, and one broken by hand',
    should: 'give the id back, nothing for the other page, and no error for the broken one',
    actual: [
      referenceIdOf(referenceClipUrl(id)),
      referenceIdOf('/made?item=1'),
      referenceIdOf('/made/reference-files?ref=%E0%A4%A'),
    ],
    expected: [id, null, '%E0%A4%A'],
  })
})

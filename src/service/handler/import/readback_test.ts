import { transcriptionUploadLimit } from '#commands/all/audio/transcript/lib/models.ts'
import { assert, test } from '#test'
import { silentCaf } from '../../../test/audioFixtures.ts'
import {
  AUDIO_LIMIT_BYTES,
  IMAGE_LIMIT_BYTES,
  lengthLabel,
  readAudio,
  readImage,
  readIMessageAudio,
  readSelection,
  readSrt,
  readText,
  readTranscript,
  readUnknown,
  readVideo,
  sourceOf,
} from './readback.ts'

const VTT = `WEBVTT

1
00:00:01.000 --> 00:00:04.000
Jane Doe: Morning, everyone.

2
00:00:04.500 --> 00:00:09.000
Alex Chen: Morning. Shall we start with pricing?

3
00:00:09.500 --> 00:46:30.000
Jane Doe: Yes. The floor moves to the usage tier.
`

// A Zoom Clip: cues numbered from zero, and no names, since one person talks.
const CLIP = `WEBVTT

0
00:00:00.800 --> 00:00:03.900
Hi everyone, here is this week's Atlas update.

1
00:00:04.600 --> 00:01:20.800
Pricing moved to the usage tier.

2
00:01:21.100 --> 00:01:45.000
That's it for now.
`

const SRT = `1
00:00:01,000 --> 00:00:04,000
Jane Doe: Morning, everyone.

2
00:00:04,500 --> 00:00:09,000
Alex Chen: Morning. Shall we start with pricing?

3
00:00:09,500 --> 00:12:20,000
Jane Doe: Yes. The floor moves to the usage tier.
`

test('sourceOf', () => {
  assert({
    given: 'file names of each kind',
    should: 'point at the door family, or nowhere',
    actual: [
      'call.VTT',
      'talk.srt',
      'notes.txt',
      'memo.m4a',
      'song.MP3',
      'journal.MOV',
      'journal.mp4',
      'reply.CAF',
      'chat.png',
      'photo.HEIC',
      'deck.pdf',
      'archive.zip',
    ].map((name) => sourceOf(name)),
    expected: [
      'transcript',
      'srt',
      'text',
      'audio',
      'audio',
      'video',
      'video',
      'audio',
      'image',
      'image',
      'document',
      null,
    ],
  })
  assert({
    given: 'CAF contents under misleading names and a non-CAF recording named .caf',
    should: 'route using the header',
    actual: [
      sourceOf('reply.m4a', silentCaf()),
      sourceOf('recording', silentCaf()),
      sourceOf('memo.caf', new TextEncoder().encode('\0\0\0\u0018ftypM4A ')),
    ],
    expected: ['imessage-audio', 'imessage-audio', 'audio'],
  })
})

test('CAF audio is a message without automatic speaker identification and keeps the per-file limit', () => {
  const back = readIMessageAudio(1024, 90)
  const oversized = readIMessageAudio(AUDIO_LIMIT_BYTES + 1, null)
  assert({
    given: 'a CAF audio message and an oversized one',
    should: 'offer only a message, preserve its duration, and refuse the oversized file',
    actual: [back.source, back.kinds, back.summary, back.speakers, oversized.kinds, Boolean(oversized.refusal)],
    expected: ['imessage-audio', ['message'], 'iMessage Audio · 1 min 30 s', [], [], true],
  })
})

test('readTranscript', () => {
  const back = readTranscript(VTT, 'atlas-pricing-sync.vtt')
  assert({
    given: 'a Zoom transcript',
    should: 'read its length, turns and speakers, and offer it as a meeting first, then a video',
    actual: {
      summary: back.summary,
      detail: back.detail,
      minutes: back.durationMinutes,
      clock: back.clockStartSeconds,
      kinds: back.kinds,
      refusal: back.refusal,
    },
    expected: {
      summary: 'Zoom transcript · 47 minutes · 3 turns',
      detail: 'Jane Doe, Alex Chen',
      minutes: 47,
      clock: null,
      kinds: ['meeting', 'video', 'journal'],
      refusal: null,
    },
  })
  const clip = readTranscript(CLIP, 'atlas-update.vtt')
  assert({
    given: "a Zoom Clip's transcript, whose cues name no speaker",
    should: 'read a turn for each cue and offer it as a video first, then a meeting, then a journal',
    actual: [clip.summary, clip.detail, clip.kinds, clip.refusal],
    expected: ['Zoom transcript · 2 minutes · 3 turns', null, ['video', 'meeting', 'journal'], null],
  })
  assert({
    given: 'a .vtt that is not WebVTT',
    should: 'refuse in a sentence',
    actual: readTranscript('hello there', 'x.vtt').refusal,
    expected: 'x.vtt is not a WebVTT transcript.',
  })
})

test('readSrt', () => {
  const back = readSrt(SRT, 'atlas-walkthrough.srt')
  assert({
    given: "a video's .srt",
    should: 'read its length, turns and speakers, say nothing of the clock, and offer it as a video',
    actual: [back.summary, back.detail, back.durationMinutes, back.clockStartSeconds, back.kinds, back.refusal],
    expected: ['Transcript · 12 minutes · 3 turns', 'Jane Doe, Alex Chen', 12, null, ['video'], null],
  })
  assert({
    given: 'a WebVTT body in an .srt, and an SRT body under the other two extensions',
    should: 'send each to its own door',
    actual: [
      readSrt(VTT, 'talk.srt').refusal,
      readTranscript(SRT, 'talk.vtt').refusal,
      readText(SRT, 'talk.txt').refusal,
    ],
    expected: [
      'talk.srt is a WebVTT transcript — save it as .vtt.',
      'talk.vtt is an SRT transcript — save it as .srt.',
      'talk.txt is an SRT transcript — save it as .srt.',
    ],
  })
  assert({
    given: 'an .srt that is not SubRip',
    should: 'refuse in a sentence',
    actual: readSrt('hello there', 'x.srt').refusal,
    expected: 'x.srt is not an SRT transcript.',
  })
})

test('readText', () => {
  assert({
    given: 'RTF renamed to .txt',
    should: 'refuse it, as the CLI does',
    actual: readText('{\\rtf1\\ansi hello}', 'notes.txt').refusal,
    expected: 'notes.txt is RTF, not plain text. Convert it to .txt first.',
  })
  assert({
    given: 'a WebVTT body in a .txt',
    should: 'offer a meeting first, then a video, then a journal, with its transcript length, speakers and turns',
    actual: readText(VTT, 'notes.txt'),
    expected: {
      source: 'transcript',
      kinds: ['meeting', 'video', 'journal'],
      summary: 'Zoom transcript · 47 minutes · 3 turns',
      detail: 'Jane Doe, Alex Chen',
      opening:
        'Jane Doe: Morning, everyone. Alex Chen: Morning. Shall we start with pricing? Jane Doe: Yes. The floor moves to the usage tier.',
      durationMinutes: 47,
      clockStartSeconds: null,
      speakers: ['Jane Doe', 'Alex Chen'],
      refusal: null,
    },
  })
  assert({
    given: 'a .TXT export with a byte-order mark, leading blank lines and Windows line endings',
    should: 'recognize its VTT contents',
    actual: readText(`\uFEFF\r\n${VTT.replace(/\n/g, '\r\n')}`, 'notes.TXT'),
    expected: readText(VTT, 'notes.txt'),
  })
  const back = readText('[0:00] Jane: Morning.\n[0:12] Alex: Morning.\n[11:40] Jane: Done.', 'notes.txt')
  assert({
    given: 'stamped speaker lines',
    should: 'read the stamps for the length and offer meeting, message and video workflows',
    actual: [back.summary, back.kinds, back.refusal],
    expected: ['Notetaker text · 12 minutes · 3 stamped turns', ['meeting', 'message', 'video'], null],
  })
  assert({
    given: 'ordinary text without timestamps',
    should: 'offer the plain-text meeting, message and video workflows',
    actual: readText('Jane Doe: Let us review the Atlas plan.', 'notes.txt'),
    expected: {
      source: 'text',
      kinds: ['meeting', 'message', 'video'],
      summary: 'Notetaker text',
      detail: null,
      opening: 'Jane Doe: Let us review the Atlas plan.',
      durationMinutes: null,
      clockStartSeconds: null,
      speakers: [],
      refusal: null,
    },
  })
})

test('a transcript, a text and a selection give their first words', () => {
  const long = `WEBVTT\n\n1\n00:00:01.000 --> 00:01:04.000\nJane Doe: ${'The Atlas plan moves ahead. '.repeat(20)}\n`
  const cut = readTranscript(long, 'atlas.vtt').opening ?? ''
  assert({
    given: 'an .srt, a clip that names nobody, a copied conversation and a transcript that begins with a long turn',
    should: 'start with who spoke when the file says, and cut a long one at a word',
    actual: [
      readSrt(SRT, 'atlas.srt').opening,
      readTranscript(CLIP, 'clip.vtt').opening,
      readSelection('Jane: Lunch on Friday?\nAlex: Yes.').opening,
      cut.length <= 201,
      cut.endsWith(' …') || !cut.endsWith('…'),
    ],
    expected: [
      'Jane Doe: Morning, everyone. Alex Chen: Morning. Shall we start with pricing? Jane Doe: Yes. The floor moves to the usage tier.',
      "Hi everyone, here is this week's Atlas update. Pricing moved to the usage tier. That's it for now.",
      'Jane: Lunch on Friday? Alex: Yes.',
      true,
      false,
    ],
  })
  assert({
    given: 'a single turn, a single line and a single stamped line',
    should: 'count one of each as one',
    actual: [
      readTranscript('WEBVTT\n\n00:00:01.000 --> 00:02:01.000\nJane Doe: Morning.\n', 'one.vtt').summary,
      readSelection('Lunch on Friday?').summary,
      readText('[12:00] Jane: Morning.', 'one.txt').summary,
    ],
    expected: ['Zoom transcript · 2 minutes · 1 turn', 'Text · 1 line', 'Notetaker text · 12 minutes · 1 stamped turn'],
  })
  assert({
    given: 'a file sky cannot take',
    should: 'give no first words',
    actual: readSrt('hello there', 'x.srt').opening,
    expected: undefined,
  })
})

test('VTT imports require readable dialogue', () => {
  const bodies = [
    'WEBVTT\n',
    'WEBVTT\n\n1\ninvalid timestamps\nJane Doe: Morning.\n',
    'WEBVTT\n\n00:00:01.000 --> 00:00:04.000\n<v Jane Doe>   </v>\n',
    '09:00:00 --> 09:00:02\n   \n',
  ]
  for (const body of bodies) {
    const vtt = readTranscript(body, 'notes.vtt')
    const txt = readText(body, 'notes.txt')
    assert({
      given: 'a VTT header or cue structure without readable dialogue, under either extension',
      should: 'refuse the transcript before offering a meeting',
      actual: [vtt.source, vtt.kinds, vtt.refusal, txt.source, txt.kinds, txt.refusal],
      expected: [
        'transcript',
        [],
        'notes.vtt has no transcript dialogue.',
        'transcript',
        [],
        'notes.txt has no transcript dialogue.',
      ],
    })
  }
})

test('readSelection', () => {
  const chat = 'Jane Doe 10:32 AM\nAre we still on for Thursday?\n\nAlex Chen 10:34 AM\nYes, 7 at the usual place.\n'
  const back = readSelection(chat)
  assert({
    given: 'a conversation dragged out of a messaging app',
    should: 'count its lines, show its first words, and offer a message first',
    actual: [back.source, back.summary, back.detail, back.kinds, back.refusal],
    expected: [
      'selection',
      'Text · 4 lines',
      'Jane Doe 10:32 AM Are we still on for Thursday? Alex Chen 10:34 AM Yes, 7 at the usual place.',
      ['message', 'meeting'],
      null,
    ],
  })
  const transcript = readSelection('[0:00] Jane: Morning.\n[0:12] Alex: Morning.\n[11:40] Jane: Done.')
  assert({
    given: "a notetaker's stamped lines dragged in",
    should: 'read their length and offer a meeting first',
    actual: [transcript.summary, transcript.kinds],
    expected: ['Text · 3 lines · 12 minutes · 3 stamped turns', ['meeting', 'message']],
  })
  assert({
    given: 'a WebVTT body dragged in as text',
    should: 'send it to the transcript door as a file',
    actual: readSelection(VTT).refusal,
    expected: 'The text is a WebVTT transcript — save it as .vtt and drop the file.',
  })
})

test('readAudio', () => {
  assert({
    given: 'a recording with a known length',
    should: 'say what it is and offer every kind',
    actual: [readAudio(3_900_000, 252).summary, readAudio(3_900_000, 252).kinds.length],
    expected: ['Voice memo · 4 min 12 s', 6],
  })
  assert({
    given: 'a recording over the request cap',
    should: 'refuse up front',
    actual: readAudio(AUDIO_LIMIT_BYTES + 6 * 1024 * 1024, 3600).refusal,
    expected: 'The recording is 31 MB, over the 25 MB limit. Trim it, or record shorter parts.',
  })
  assert({
    given: 'a length the container could not give',
    should: 'still read as a voice memo',
    actual: readAudio(1000, null).summary,
    expected: 'Voice memo',
  })
})

test('video recordings default to Video and also offer Journal', () => {
  const video = readVideo(252)
  assert({
    given: 'a recorded video that will be transcribed from its extracted audio',
    should: 'offer both destinations and show the recording duration',
    actual: [video.source, video.kinds, video.summary, video.durationMinutes, video.refusal],
    expected: ['video', ['video', 'journal', 'moment'], 'Video recording · 4 min 12 s', 4.2, null],
  })
})

test('audio import uses the selected provider limit for recordings and conversation turns', () => {
  const limit = 500 * 1024 * 1024
  const recording = 100 * 1024 * 1024
  assert({
    given: 'a recording larger than OpenAI accepts, with Mistral selected',
    should: 'accept it for either audio path and still refuse files beyond the selected limit',
    actual: [
      Boolean(readAudio(recording, 600).refusal),
      readAudio(recording, 600, limit).refusal,
      readIMessageAudio(recording, 600, limit).refusal,
      readAudio(limit + 1024 * 1024, 600, limit).refusal,
    ],
    expected: [true, null, null, 'The recording is 501 MB, over the 500 MB limit. Trim it, or record shorter parts.'],
  })
})

test('local audio imports accept recordings above either cloud provider limit', () => {
  const size = 3 * 1024 * 1024 * 1024
  const limit = transcriptionUploadLimit('macwhisper/whisperkit:sample-small')
  assert({
    given: 'a large file size with an installed local model selected',
    should: 'accept both audio import paths',
    actual: [readAudio(size, 3600, limit).refusal, readIMessageAudio(size, 3600, limit).refusal],
    expected: [null, null],
  })
})

test('readImage', () => {
  assert({
    given: 'a screenshot whose header states its pixels',
    should: 'describe the image without assuming its contents',
    actual: [readImage(254_000, { width: 1170, height: 2532 }).summary, readImage(254_000, null).summary],
    expected: ['Image · 1170 × 2532', 'Image'],
  })
  assert({
    given: 'the kinds an image can be',
    should: 'offer message, notes, or moment',
    actual: [readImage(254_000, null).kinds, readImage(254_000, null).source, readImage(254_000, null).refusal],
    expected: [['message', 'note', 'moment'], 'image', null],
  })
  assert({
    given: "an image over the model's cap",
    should: 'refuse screenshots up front while still accepting large camera photos as Moments',
    actual: [
      readImage(IMAGE_LIMIT_BYTES + 1.5 * 1024 * 1024, { width: 5120, height: 2880 }).refusal,
      readImage(254_000, { width: 4032, height: 3024 }, 'IMG_4821.jpg').kinds,
      readImage(12 * 1024 * 1024, { width: 4032, height: 3024 }, 'IMG_4821.heic').kinds,
      readImage(12 * 1024 * 1024, { width: 4032, height: 3024 }, 'IMG_4821.heic').refusal,
    ],
    expected: [
      'The image is 9 MB, over the 7.5 MB limit. Crop it, or save it as a JPEG.',
      ['moment', 'message', 'note'],
      ['moment'],
      null,
    ],
  })
})

test('lengthLabel and readUnknown', () => {
  assert({
    given: 'lengths in seconds',
    should: 'read as people say them',
    actual: [lengthLabel(30), lengthLabel(252), lengthLabel(2790), lengthLabel(60), lengthLabel(null)],
    expected: ['under a minute', '4 min 12 s', '46 minutes', '1 minute', null],
  })
  assert({
    given: 'a file of a kind sky does not take',
    should: 'say so and name what it does take',
    actual: readUnknown('archive.zip').refusal,
    expected:
      "Sky doesn't take .zip files. Drop a PDF, Office or Markdown document, a Zoom transcript (.vtt or .txt), a video recording or .srt, a voice memo, a notetaker's .txt, or an image of a conversation or notes.",
  })
})

const HEADERLESS = `09:00:00 --> 09:00:02
Jane Doe: Morning.

09:00:02 --> 09:00:05
Alex Chen: Morning. Shall we start?

09:41:10 --> 09:41:12
Jane Doe: Thanks, everyone.
`

test('readTranscript, a transcript without a header', () => {
  const back = readTranscript(HEADERLESS, 'atlas-sync.vtt')
  assert({
    given: "a captioner's .vtt with no WEBVTT line and clock times",
    should: 'read it as a transcript, its length and its start from the first cue, and not call it Zoom',
    actual: [back.summary, back.detail, back.durationMinutes, back.clockStartSeconds, back.kinds, back.refusal],
    expected: [
      'Transcript · 41 minutes · 3 turns',
      'Jane Doe, Alex Chen',
      41,
      32400,
      ['meeting', 'video', 'journal'],
      null,
    ],
  })
  assert({
    given: 'the same body in a .txt',
    should: 'offer a meeting with the same duration, speakers and clock start',
    actual: readText(HEADERLESS, 'notes.txt'),
    expected: back,
  })
})

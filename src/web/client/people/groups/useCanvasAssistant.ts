import { useEffect, useMemo, useRef, useState } from 'react'
import { groupKey } from '#shared/models/Group/names.ts'
import type { Change } from '../../../../service/handler/people/groupAssistant.ts'
import { EntryDictation, type DictationView } from '../../day/entryDictation.ts'
import { peopleApi } from '../peopleApi.ts'
import { commands } from './commands.ts'
import {
  createDraft,
  firstName,
  nameIndex,
  plan,
  timeline,
  type Card,
  type NameIndex,
  type Plan,
  type Timeline,
} from './draft.ts'
import { nameChoices } from './nameChoices.ts'
import { VoiceCanvas, keepSpelling, mentions, voiceIndex, type Pass, type ResponsePlan } from './voice.ts'

const exampleNames = [
  ['Maya Chen', 'CEO'],
  ['Theo Brooks', 'CTO'],
  ['Priya Shah', 'COO'],
  ['Leo Parks', 'Engineering'],
  ['Zoe Lin', 'Product Design'],
  ['Ben Torres', 'Finance'],
  ['June Ellis', 'People'],
]
const sample = nameIndex(exampleNames.map(([name, role], i) => ({ id: 'example:' + i, name, aliases: [], role })))
const lines = [
  'Let’s create the Atlas Leadership group.',
  'Add Maya, Theo and Priya.',
  'Theo and Priya report to Maya.',
  'Add Leo and Zoe.',
  'They report to Theo.',
  'Add Ben and June.',
  'They report to Priya.',
]
const exampleWords = lines.flatMap((line, i) =>
  line.split(' ').map((word, j) => ({
    text: [...lines.slice(0, i), ...line.split(' ').slice(0, j + 1)].join(' '),
    pause: word.endsWith('.') ? 900 : 265,
  })),
)
const empty = timeline(createDraft())
const idle: DictationView = { phase: 'idle', speech: '' }

function interpret(
  text: string,
  state: Timeline,
  signal: AbortSignal,
  pass: Pass | 'typed',
  index: NameIndex,
  fixedName?: string,
  spokenTitle?: string,
) {
  const { cards, recent } = state.current
  const candidates =
    pass === 'review'
      ? mentions(text, index)
          .flatMap((name) => {
            const hits = index.get(groupKey(name))
            return hits?.length === 1 ? [hits[0].name] : []
          })
          .slice(0, 40)
      : undefined
  return peopleApi<ResponsePlan>(
    '/group/interpret',
    {
      text,
      pass,
      candidates,
      group: fixedName,
      draftTitle: fixedName
        ? undefined
        : spokenTitle ||
          commands(text, index).changes.findLast((c) => c.action === 'name')?.names[0] ||
          state.current.name ||
          undefined,
      members: cards
        .filter((p) => !p.reference && p.name.length <= 300)
        .slice(0, 200)
        .map((m) => m.name),
      references: cards
        .filter((p) => p.reference && p.name.length <= 300)
        .slice(0, 100)
        .map((p) => p.name),
      recent: cards
        .filter((m) => recent.includes(m.id) && m.name.length <= 300)
        .slice(0, 100)
        .map((m) => m.name),
    },
    signal,
  )
}

interface Pending {
  names: NameIndex
  changes: Change[]
  choices: Map<string, string>
  question: NonNullable<Plan['question']>
}

export function useCanvasAssistant(
  state: Timeline,
  apply: (next: Timeline) => void,
  index: NameIndex,
  fixedName?: string,
) {
  const [text, setText] = useState('')
  const [notice, notify] = useState('')
  const [pending, setPending] = useState<Pending>()
  const [thinking, setThinking] = useState(false)
  const [focus, highlight] = useState<string[]>([])
  const [voice, setVoice] = useState(idle)
  const [example, setExample] = useState(-1)
  const call = useRef<EntryDictation | null>(null)
  const request = useRef<AbortController | null>(null)
  const playing = example >= 0
  const speaking = voice.phase !== 'idle'
  const live = playing || speaking
  const session = useRef<VoiceCanvas | null>(null)
  const decisions = useRef<ReturnType<typeof nameChoices> | null>(null)
  const [spoken, setSpoken] = useState<Plan>()
  const spokenNames = useMemo(() => voiceIndex(index), [index])
  const caption = playing ? exampleWords[example].text : text
  const preview = useMemo(() => {
    if (pending) return plan(state, pending.changes, pending.names, { fixedName, live: true, choices: pending.choices })
    if (speaking) return spoken
    if (!caption.trim()) return
    const names = playing ? sample : index
    return plan(playing ? empty : state, commands(caption, names).changes, names, {
      fixedName: playing ? undefined : fixedName,
      partial: true,
    })
  }, [caption, state, spoken, pending, playing, speaking, index, fixedName])

  useEffect(() => {
    if (!playing || example >= exampleWords.length - 1) return
    const timer = window.setTimeout(() => setExample(example + 1), exampleWords[example].pause)
    return () => window.clearTimeout(timer)
  }, [example, playing])
  useEffect(() => {
    if (!focus.length) return
    const timer = window.setTimeout(() => highlight([]), 1500)
    return () => window.clearTimeout(timer)
  }, [focus])
  useEffect(
    () => () => {
      call.current?.cancel()
      decisions.current?.cancel()
      session.current?.cancel()
      session.current = null
      request.current?.abort()
    },
    [],
  )

  function cancel() {
    call.current?.cancel()
    call.current = null
    request.current?.abort()
    request.current = null
    setThinking(false)
    session.current?.cancel()
    session.current = null
    decisions.current?.cancel()
    decisions.current = null
    setSpoken(undefined)
    setVoice(idle)
    setExample(-1)
    setText('')
    setPending(undefined)
    notify('')
    highlight([])
  }
  function enact(changes: Change[], choices = new Map<string, string>(), names = index) {
    const result = plan(state, changes, names, { choices, fixedName })
    if (result.question) {
      setPending({ names, changes, choices, question: result.question })
      return
    }
    setPending(undefined)
    if (result.issue) {
      notify(result.issue)
      return
    }
    if (!changes.length) {
      notify('I couldn’t place that. Try “Add” followed by a name.')
      return
    }
    apply(result.state)
    setText('')
    highlight(result.highlight)
    if (result.warning) notify(result.warning)
    else if (result.state === state) notify('The canvas is already up to date.')
  }
  function choose(id: string) {
    if (!pending) return
    const choices = new Map(pending.choices)
    choices.set(pending.question.key, id)
    enact(pending.changes, choices, pending.names)
  }

  async function submit(input: string) {
    if (!input.trim()) return
    notify('')
    setText(input)
    const parsed = commands(input, index)
    const controller = new AbortController()
    request.current?.abort()
    request.current = controller
    decisions.current?.cancel()
    const resolver = (decisions.current = nameChoices(state, index, fixedName))
    setThinking(true)
    try {
      const reply = parsed.understood
        ? parsed
        : await interpret(input, state, controller.signal, 'typed', index, fixedName)
      if (controller.signal.aborted) return
      const pendingChoices = resolver.match(reply.changes)
      const choices = pendingChoices ? await pendingChoices : undefined
      if (!controller.signal.aborted) enact(reply.changes, choices)
    } catch (error) {
      if (!controller.signal.aborted)
        notify(error instanceof Error ? error.message : 'Sky couldn’t read this request. Try again.')
    } finally {
      if (request.current === controller) {
        request.current = null
        decisions.current = null
        setThinking(false)
      }
    }
  }

  function listen() {
    cancel()
    const names = spokenNames
    const resolver = (decisions.current = nameChoices(state, names, fixedName, setSpoken))
    const canvas = new VoiceCanvas(
      names,
      (speech, pass, signal, title) => interpret(speech, state, signal, pass, names, fixedName, title),
      resolver.match,
      fixedName,
    )
    session.current = canvas
    async function finish(view: DictationView) {
      // Keep the working canvas visible until the reviewed edits replace it in one render.
      setVoice({ ...view, phase: 'finishing' })
      const changes = view.speech.trim() ? await canvas.finish(view.speech) : []
      if (session.current !== canvas) return
      canvas.cancel()
      const choices = await resolver.match(changes)
      if (session.current !== canvas) return
      session.current = null
      decisions.current = null
      setVoice(view)
      setSpoken(undefined)
      if (changes.length) {
        enact(changes, choices, names)
        if (view.error) notify('Voice ended before verification. Review the draft before saving.')
      } else
        notify(
          view.error ||
            (view.speech.trim()
              ? 'Sky couldn’t identify the people or connections. Try saying “Add” followed by a name.'
              : 'No speech detected. Check your microphone and try again.'),
        )
    }
    const recording = new EntryDictation(
      '/people/_api/group/dictation',
      (view) => {
        if (session.current !== canvas) return
        if (view.phase === 'idle') {
          call.current = null
          void finish(view)
          return
        }
        setVoice(view)
        canvas.update(view.speech, view.phase === 'listening')
        if (view.phase === 'listening' && view.speech.length >= 3900) recording.stop()
      },
      { liveNames: (heard, checked) => keepSpelling(heard, checked, names) },
    )
    call.current = recording
    void recording.start()
  }
  return {
    text,
    change: (value: string) => {
      setText(value)
      notify('')
    },
    submit,
    notice,
    notify,
    thinking,
    focus: preview?.highlight ?? focus,
    draft: preview?.state.current ?? state.current,
    pending,
    choose,
    alternatives: (person: Card) => {
      const candidates = new Map<string, Card>()
      for (const handle of [firstName(person), ...person.aliases]) {
        for (const candidate of spokenNames.get(groupKey(handle)) ?? []) {
          if (!state.current.cards.some((p) => p.id === candidate.id)) candidates.set(candidate.id, candidate)
        }
      }
      return spokenNames.ranked([...candidates.values()])
    },
    live,
    playing,
    listen,
    cancel,
    play: () => {
      cancel()
      setExample(0)
    },
    voice,
    caption: playing ? caption.split(/(?<=\.) /).at(-1) : undefined,
    level: () => call.current?.microphone.sample() ?? 0,
    done: () => {
      if (playing) cancel()
      else if (voice.phase === 'checking') call.current?.finish()
      else call.current?.stop()
    },
  }
}

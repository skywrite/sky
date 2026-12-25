import { ActionIcon } from '@mantine/core'
import { useRef, useState } from 'react'
import { ComposerEditor, type ComposerEditorHandle } from '../chat/composerEditor.tsx'
import { useComposerRoom } from '../chat/useComposerRoom.ts'
import { DictationInput } from '../day/DictationInput.tsx'
import type { DayDictation } from '../day/useEntryDictation.ts'
import { focusRaisesKeyboard } from '../shell/focusRaisesKeyboard.ts'
import { changeRequest, combinedReply } from './captureWizard.ts'
import { ProjectDocumentsPicker } from './ProjectDocumentsPicker.tsx'
import type { CaptureFlow } from './useCaptureFlow.ts'

export function ProjectComposer({ flow, dictation }: { flow: CaptureFlow; dictation: DayDictation }) {
  const { data, disabled, update, submit } = flow
  const first = data.step === 'intro'
  const [expanded, expand] = useState(false)
  const [touch] = useState(focusRaisesKeyboard)
  const { files, paste } = flow
  const input = useRef<ComposerEditorHandle>(null)
  const zone = useRef<HTMLDivElement>(null)
  useComposerRoom(zone)
  const text = first ? data.intent : data.answer
  const setText = (v: string) => update(first ? changeRequest(data, v) : { answer: v }, [])
  const limit = first ? 20000 : 10000
  const inactive = disabled || dictation.active || !!files.length
  const value = first ? text : combinedReply(data)
  const send = () => {
    if (!inactive && input.current) void submit(false, input.current.content())
  }
  const multiline = touch || expanded
  const label = first ? 'What would you like to accomplish?' : 'Your answer'
  const placeholder = first
    ? 'Tell me in your own words…'
    : data.choices?.length
      ? 'Add details if you like…'
      : 'Reply to Sky…'
  const toggle = () => {
    expand(!expanded)
    input.current?.focusEnd()
  }
  return (
    <div className="sky-composer-zone project-compose" ref={zone} data-expanded={expanded || undefined}>
      <div className="sky-composer">
        <div
          className="sky-composer-shell"
          onDragOver={(e) => {
            if (e.dataTransfer.types.includes('Files')) e.preventDefault()
          }}
          onDrop={(e) => {
            if (!e.dataTransfer.types.includes('Files')) return
            e.preventDefault()
            if (!inactive) paste(Array.from(e.dataTransfer.files))
          }}
          onClick={(e) => {
            if (!inactive && !(e.target as Element).closest('button,a,[role="textbox"]')) input.current?.focusEnd()
          }}
          onKeyDownCapture={(e) => {
            if (e.nativeEvent.isComposing) return
            if (e.key === 'Escape' && expanded) {
              e.preventDefault()
              toggle()
            } else if (
              e.key === 'Enter' &&
              (e.metaKey || e.ctrlKey) &&
              (e.target as Element).closest('[role="textbox"]')
            ) {
              e.preventDefault()
              e.stopPropagation()
              if (!e.repeat) send()
            }
          }}
        >
          {!!data.choices?.length && (
            <div className="project-selections">
              {data.choices.map((choice) => (
                <button
                  key={choice}
                  type="button"
                  aria-label={'Remove choice ' + choice}
                  disabled={inactive}
                  onClick={() => update({ choices: data.choices?.filter((c) => c !== choice) }, [])}
                >
                  {choice} <span aria-hidden="true">×</span>
                </button>
              ))}
            </div>
          )}
          <div className="sky-composer-row">
            <ProjectDocumentsPicker
              flow={flow}
              placement="composer"
              inactive={dictation.active}
              pasted={files}
              clearPaste={() => paste([])}
            />
            <DictationInput
              disabled={disabled || !!files.length}
              dictation={dictation}
              field={{ name: first ? 'description' : 'answer', text, setText, limit }}
              editor={
                <ComposerEditor
                  ref={input}
                  text={text}
                  label={label}
                  placeholder={placeholder}
                  disabled={disabled || !!files.length}
                  onText={setText}
                  onSubmit={multiline ? undefined : send}
                  onFiles={paste}
                />
              }
            />
            <ActionIcon
              variant="subtle"
              className="project-expand"
              disabled={inactive}
              aria-label={expanded ? 'Collapse editor' : 'Expand editor'}
              title={expanded ? 'Collapse editor' : 'Expand editor'}
              aria-expanded={expanded}
              onClick={toggle}
            >
              <svg
                viewBox="0 0 20 20"
                width="18"
                height="18"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.55"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <path d={expanded ? 'M17 3l-6 6m0-5v5h5M3 17l6-6m0 5v-5H4' : 'M11 9l6-6m-5 0h5v5M9 11l-6 6m5 0H3v-5'} />
              </svg>
            </ActionIcon>
            <ActionIcon
              variant="primary"
              aria-label="Send"
              aria-keyshortcuts={multiline ? 'Meta+Enter Control+Enter' : 'Enter Meta+Enter Control+Enter'}
              title={
                touch
                  ? 'Send'
                  : expanded
                    ? 'Send · ⌘ Enter or Ctrl Enter'
                    : 'Enter to send · Shift+Enter for a new line'
              }
              disabled={inactive || value.length > limit || (!value.trim() && (first || !data.documentsChanged))}
              onClick={send}
            >
              ↑
            </ActionIcon>
          </div>
        </div>
        {expanded && !touch && <div className="project-keys">Enter for a new line · ⌘ Enter or Ctrl Enter to send</div>}
        {value.length > limit && text.length <= limit && (
          <p role="alert">Shorten your answer and selections to {limit.toLocaleString('en-US')} characters to send.</p>
        )}
      </div>
    </div>
  )
}

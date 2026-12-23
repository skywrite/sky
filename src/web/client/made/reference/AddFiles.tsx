import type { AddFiles as Adding } from './useAddFiles.ts'

/** What a page that takes files needs on it: the computer's own file picker, and the word that a drop lands here. */
export function AddFiles({ adding, dropWords }: { adding: Adding; dropWords: string }) {
  return (
    <>
      <input
        ref={adding.picker}
        type="file"
        hidden
        multiple
        onChange={(event) => {
          const files = [...(event.target.files ?? [])]
          event.target.value = ''
          adding.onAdd(files)
        }}
      />
      {adding.dragging && (
        <div className="sky-chat-drop" role="status">
          <span>{dropWords}</span>
        </div>
      )}
    </>
  )
}

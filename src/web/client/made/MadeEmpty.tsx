const ASKS = ['Make a one-page PDF of my week', 'Make a podcast about my week', 'Turn an email into a spreadsheet']

/** Nothing made yet: what will land here, and a first ask that opens a chat with the words ready to send. */
export function MadeEmpty({ onAsk }: { onAsk: (ask: string) => void }) {
  return (
    <div className="sky-made-empty">
      <h2>Nothing made yet</h2>
      <p>
        Ask Sky for a document, a spreadsheet, a PDF, an image or a podcast. Each one lands here, next to the chat it
        came from.
      </p>
      <div className="sky-made-empty-asks">
        {ASKS.map((ask) => (
          <button key={ask} type="button" className="sky-chip" onClick={() => onAsk(ask)}>
            {ask}
          </button>
        ))}
      </div>
      <p className="sky-made-empty-hint">Pick one to start a chat with it, or ask in your own words.</p>
    </div>
  )
}

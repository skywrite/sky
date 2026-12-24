export interface Option {
  label: string
  detail: string
  /** Why Sky would pick this one */
  suggested?: string
}

/** The ways a decision can go, side by side. The one pressed on the row lights up as it arrives here. */
export function Options({
  options,
  chosen,
  carried,
  choose,
}: {
  options: Option[]
  chosen: number | null
  /** The one that came along from the row */
  carried: number | null
  choose: (at: number) => void
}) {
  return (
    <div className="sky-ny-options" role="radiogroup" aria-label="Your decision">
      {options.map(({ label, detail, suggested }, at) => (
        <button
          key={at}
          type="button"
          role="radio"
          aria-checked={chosen === at}
          className="sky-ny-option"
          data-on={chosen === at || undefined}
          data-carried={carried === at || undefined}
          onClick={() => choose(at)}
        >
          <span className="sky-ny-option-label">{label}</span>
          <span className="sky-ny-option-detail">{detail}</span>
          {suggested && (
            <span className="sky-ny-option-rec">
              <b>Sky suggests this.</b> {suggested}
            </span>
          )}
        </button>
      ))}
    </div>
  )
}

import type { CategoryGuess, StartFields } from '../../../service/handler/import/jobs.ts'

const CATEGORIES: StartFields['category'][] = ['Professional', 'Personal']

/** Asks for the category when sky is unsure of it. Once answered it stays, so nothing below it jumps. */
export function CategoryCard({
  guess,
  picked,
  disabled,
  onPick,
}: {
  guess: CategoryGuess
  picked: StartFields['category'] | null
  disabled: boolean
  onPick: (category: StartFields['category']) => void
}) {
  const lean = guess.category ? `Leans ${guess.category} (${Math.round(guess.confidence * 100)}%)` : 'Could be either'
  return (
    <div className="sky-need-card" role="group" aria-label="Professional or Personal?">
      <div className="sky-need-head">
        <span className="sky-need-title">
          <span className="sky-need-dot" aria-hidden="true" />
          Professional or Personal?
        </span>
        <span className="sky-need-sub">{picked ? `Set to ${picked}` : lean}</span>
      </div>
      <div className="sky-need-choices">
        {CATEGORIES.map((category) => (
          <button
            key={category}
            type="button"
            className="sky-need-choice"
            data-selected={category === picked}
            aria-pressed={category === picked}
            disabled={disabled}
            onClick={() => onPick(category)}
          >
            {category}
          </button>
        ))}
      </div>
    </div>
  )
}

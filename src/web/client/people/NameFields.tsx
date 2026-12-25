import { Button, Input, Pill, TagsInput, TextInput } from '@mantine/core'
import { type ReactNode, useId, useState } from 'react'
import { formalFirstNameWarning, isLegalName, promotePreferredName } from '#shared/models/Person/names.ts'
import { normalizeName } from '#shared/models/Store/normalize.ts'

export function NameFields({
  preferred,
  legal,
  others,
  autoFocus = true,
  afterPrimary,
  onChange,
}: {
  preferred: string
  legal: string
  others: string[]
  autoFocus?: boolean
  afterPrimary?: ReactNode
  onChange: (next: { preferred: string; legal: string; others: string[] }) => void
}) {
  const preferredId = useId()
  const legalId = useId()
  const [legalFocused, setLegalFocused] = useState(false)

  const canPromoteLegal = Boolean(legal.trim() && normalizeName(legal) !== normalizeName(preferred))
  const nonQualifyingLegal = Boolean(
    !legalFocused && legal.trim() && preferred.trim() && !isLegalName(legal, preferred),
  )
  const orderWarning = !legal.trim() ? formalFirstNameWarning([preferred, ...others]) : undefined

  const promote = (target: string) => {
    const next = promotePreferredName({ preferred, legal, others }, target)
    onChange({
      preferred: next.preferred,
      legal: next.legal ?? '',
      others: next.others,
    })
  }

  return (
    <div className="sky-people-names">
      <div className="sky-people-form-row">
        <div className="sky-people-name-field">
          <div className="sky-people-name-label">
            <Input.Label htmlFor={preferredId} required>
              Preferred name
            </Input.Label>
          </div>
          <TextInput
            id={preferredId}
            description="What they prefer to be called."
            placeholder="Full name"
            required
            autoFocus={autoFocus}
            value={preferred}
            onChange={(event) => onChange({ preferred: event.currentTarget.value, legal, others })}
            maxLength={300}
          />
        </div>

        <div className="sky-people-name-field">
          <div className="sky-people-name-label">
            <Input.Label htmlFor={legalId}>Legal name (optional)</Input.Label>
            {canPromoteLegal && (
              <button
                type="button"
                className="sky-people-name-promote"
                onClick={() => promote(legal)}
                aria-label={`Make ${legal.trim()} preferred`}
              >
                Make preferred
              </button>
            )}
          </div>
          <TextInput
            id={legalId}
            description="Only if different from preferred name."
            placeholder="Full legal name"
            value={legal}
            onFocus={() => setLegalFocused(true)}
            onBlur={() => setLegalFocused(false)}
            onChange={(event) => onChange({ preferred, legal: event.currentTarget.value, others })}
            maxLength={300}
          />
          {nonQualifyingLegal && (
            <p className="sky-people-name-note">
              Saved under Also known as unless it’s a full name at least as long as the preferred name, without a title
              or trailing initial.
            </p>
          )}
        </div>
      </div>

      {afterPrimary}

      <TagsInput
        label="Also known as"
        description="Nicknames, initials, alternate spellings, or titles."
        placeholder={others.length ? undefined : 'Nickname, initials, or alternate spelling'}
        value={others}
        onChange={(next) => {
          const prefKey = normalizeName(preferred)
          const legalKey = legal.trim() ? normalizeName(legal) : ''
          const filtered = next.filter((item) => {
            const key = normalizeName(item)
            return key !== prefKey && (!legalKey || key !== legalKey)
          })
          onChange({ preferred, legal, others: filtered })
        }}
        splitChars={[';']}
        acceptValueOnBlur
        maxLength={300}
        renderPill={({ option: { label: alias }, onRemove }) => (
          <Pill
            withRemoveButton
            removeButtonProps={{ 'aria-label': `Remove ${alias}`, 'aria-hidden': false, tabIndex: 0 }}
            onRemove={onRemove}
            className="sky-people-alias"
          >
            <span className="sky-people-alias-body">
              <span className="sky-people-alias-text">{alias}</span>
              <button
                type="button"
                className="sky-people-alias-promote"
                aria-label={`Make ${alias} preferred`}
                title={`Make ${alias} preferred`}
                onMouseDown={(event) => event.stopPropagation()}
                onClick={(event) => {
                  event.stopPropagation()
                  promote(alias)
                }}
              >
                Make preferred
              </button>
            </span>
          </Pill>
        )}
      />

      {orderWarning && (
        <div className="sky-people-name-order-hint" role="status">
          <span>
            “{orderWarning.current}” looks like the legal name for “{orderWarning.suggested}”.
          </span>
          <Button size="compact-sm" variant="primary-quiet" onClick={() => promote(orderWarning.suggested)}>
            Make {orderWarning.suggested} preferred
          </Button>
        </div>
      )}
    </div>
  )
}

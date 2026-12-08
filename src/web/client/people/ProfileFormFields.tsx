import { Button, Checkbox, Select, TagsInput, Textarea, TextInput } from '@mantine/core'
import { useState } from 'react'
import {
  organizationMatches,
  profileHref,
  type OrganizationChoice,
  type PeopleIndex,
  type ProfileDetail,
  type ProfileFields,
  type ProfileSummary,
  type ProfileType,
} from '../../../service/handler/people/types.ts'
import { LocationPicker } from '../places/LocationPicker.tsx'
import type { LightboxImage } from './CardLightbox.tsx'

const plain = (value: string) => value.trim().toLowerCase()

export interface AttachedCardPreview {
  id: string
  side: 'front' | 'back'
  url: string
}

function OrganizationFields({
  label,
  value,
  orgs,
  onChange,
}: {
  label: string
  value: OrganizationChoice[]
  orgs: PeopleIndex['orgs']
  onChange: (value: OrganizationChoice[]) => void
}) {
  const [name, setName] = useState('')
  const listId = `people-orgs-${label.replaceAll(' ', '-')}`
  const add = () => {
    const typed = name.trim()
    if (typed && !value.some((choice) => plain(choice.name) === plain(typed))) onChange([...value, { name: typed }])
    setName('')
  }
  return (
    <fieldset className="sky-people-org-fields">
      <legend>{label}</legend>
      <div className="sky-people-org-add">
        <TextInput
          aria-label={`Add to ${label.toLowerCase()}`}
          placeholder="Organization name"
          value={name}
          list={listId}
          onChange={(event) => setName(event.currentTarget.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter') {
              event.preventDefault()
              add()
            }
          }}
          // A name typed but never added still counts, as Websites does
          onBlur={add}
        />
        <datalist id={listId}>
          {orgs.map((org) => (
            <option key={org.id} value={org.name} />
          ))}
        </datalist>
        <Button size="compact-md" disabled={!name.trim()} onClick={add}>
          Add
        </Button>
      </div>
      {value.length > 0 && (
        <div className="sky-people-org-list">
          {value.map((choice, index) => {
            const matches = organizationMatches(choice, orgs)
            return (
              <div key={`${index}-${choice.name}`} className="sky-people-org-choice">
                <div>
                  <strong>{choice.name}</strong>
                  {matches.length > 1 ? (
                    <small role="alert">
                      More than one organization matches {choice.name}. Remove it to save, or add the intended
                      organization by its unique name.
                    </small>
                  ) : (
                    <small data-existing={Boolean(choice.id || matches.length === 1)}>
                      {choice.id || matches.length === 1
                        ? 'Links to an existing organization'
                        : 'Creates an organization when you save'}
                    </small>
                  )}
                </div>
                <Button
                  size="compact-sm"
                  aria-label={`Remove ${choice.name}`}
                  onClick={() => onChange(value.filter((_, at) => at !== index))}
                >
                  Remove
                </Button>
              </div>
            )
          })}
        </div>
      )}
    </fieldset>
  )
}

export function ProfileFormFields({
  type,
  profile,
  index,
  draft,
  notes,
  more,
  duplicates,
  namesake,
  attachedCards,
  autoFocusName = true,
  onFieldChange,
  onNotesChange,
  onMoreToggle,
  onNamesakeChange,
  onDuplicateClick,
  onPreviewCard,
  onRemoveCards,
}: {
  type: ProfileType
  profile?: ProfileDetail
  index: PeopleIndex
  draft: ProfileFields
  notes: string
  more: boolean
  duplicates: ProfileSummary[]
  namesake: boolean
  attachedCards?: AttachedCardPreview[]
  autoFocusName?: boolean
  onFieldChange: <K extends keyof ProfileFields>(key: K, value: ProfileFields[K]) => void
  onNotesChange: (value: string) => void
  onMoreToggle: () => void
  onNamesakeChange: (value: boolean) => void
  onDuplicateClick: (href: string) => void
  onPreviewCard?: (image: LightboxImage) => void
  onRemoveCards?: () => void
}) {
  return (
    <div className="sky-people-form-fields">
      <TextInput
        label="Name"
        placeholder={type === 'person' ? 'Full name' : 'Organization name'}
        required
        autoFocus={autoFocusName}
        value={draft.name}
        onChange={(event) => onFieldChange('name', event.currentTarget.value)}
        maxLength={300}
      />

      {duplicates.length > 0 && (
        <div className="sky-people-duplicates">
          <p>Already in your notebook:</p>
          {duplicates.map((item) => (
            <a
              key={item.id}
              href={profileHref(item)}
              onClick={(event) => {
                if (event.button || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
                event.preventDefault()
                onDuplicateClick(profileHref(item))
              }}
            >
              {item.name} · {item.title || item.sites[0] || item.id}
            </a>
          ))}
          {type === 'person' ? (
            <Checkbox
              label="This is a different person with the same name"
              checked={namesake}
              onChange={(event) => onNamesakeChange(event.currentTarget.checked)}
            />
          ) : (
            <p>An organization needs a name of its own.</p>
          )}
        </div>
      )}

      <TagsInput
        label="Also known as"
        placeholder="Nickname, handle, or alternate spelling"
        value={draft.aliases}
        onChange={(value) => onFieldChange('aliases', value)}
        splitChars={[';']}
      />

      {type === 'person' ? (
        <>
          <div className="sky-people-form-row">
            <TextInput
              label="Role"
              placeholder="What they do"
              value={draft.title}
              onChange={(event) => onFieldChange('title', event.currentTarget.value)}
            />
            <OrganizationFields
              label="Current organizations"
              value={draft.current}
              orgs={index.orgs}
              onChange={(value) => onFieldChange('current', value)}
            />
          </div>
          <div className="sky-people-form-row">
            <TagsInput
              label="Email"
              placeholder="Add an email address"
              value={draft.emailBusiness}
              onChange={(value) => onFieldChange('emailBusiness', value)}
              splitChars={[',', ';']}
            />
            <TagsInput
              label="Phone"
              placeholder="Add a phone number"
              value={draft.phoneBusiness}
              onChange={(value) => onFieldChange('phoneBusiness', value)}
              splitChars={[',', ';']}
            />
          </div>
        </>
      ) : (
        <div className="sky-people-form-row">
          <TagsInput
            label="Websites"
            placeholder="https://example.com"
            value={draft.sites}
            onChange={(value) => onFieldChange('sites', value)}
            splitChars={[';']}
          />
          <Select
            label="Type"
            value={draft.kind}
            onChange={(value) => onFieldChange('kind', (value ?? 'unknown') as ProfileFields['kind'])}
            data={[
              { value: 'unknown', label: 'Not specified' },
              { value: 'company', label: 'Company' },
              { value: 'nonprofit', label: 'Nonprofit' },
              { value: 'government', label: 'Government' },
            ]}
          />
        </div>
      )}

      {attachedCards && attachedCards.length > 0 && (
        <div className="sky-people-card-strip">
          <div className="sky-people-card-thumbs">
            {attachedCards.map((card) => {
              const label = card.side === 'front' ? 'Business card (front)' : 'Business card (back)'
              return (
                <button
                  key={card.id}
                  type="button"
                  className="sky-people-card-thumb"
                  onClick={() => onPreviewCard?.({ src: card.url, label })}
                  aria-label={`Inspect ${label}`}
                >
                  <img src={card.url} alt={label} />
                </button>
              )
            })}
          </div>
          <div className="sky-people-card-strip-copy">
            <strong>Business card attached ({attachedCards.length === 2 ? 'front & back' : 'front'})</strong>
            <span>Saved with this person’s profile. Tap a thumbnail to inspect.</span>
          </div>
          {onRemoveCards && (
            <Button size="compact-sm" onClick={onRemoveCards}>
              Remove
            </Button>
          )}
        </div>
      )}

      {!profile && (
        <Textarea
          label={type === 'person' ? 'Notes' : 'About'}
          placeholder={
            type === 'person' ? 'How you met, context, or anything to remember…' : 'What does this organization do?'
          }
          autosize
          minRows={3}
          maxRows={10}
          value={notes}
          onChange={(event) => onNotesChange(event.currentTarget.value)}
        />
      )}

      <button type="button" className="sky-people-more" aria-expanded={more} onClick={onMoreToggle}>
        {more ? 'Fewer details' : 'More details'}
      </button>

      {more && (
        <div className="sky-people-more-section">
          <LocationPicker
            value={draft.location}
            valueLabel={profile?.location === draft.location ? profile.locationLabel : ''}
            onChange={(value) => onFieldChange('location', value)}
          />
          {type === 'person' ? (
            <>
              <TagsInput
                label="Websites"
                placeholder="https://linkedin.com/in/… or https://example.com"
                value={draft.sites}
                onChange={(value) => onFieldChange('sites', value)}
                splitChars={[';']}
              />
              <div className="sky-people-form-row">
                <TagsInput
                  label="Personal email"
                  placeholder="Personal email address"
                  value={draft.emailPersonal}
                  onChange={(value) => onFieldChange('emailPersonal', value)}
                  splitChars={[',', ';']}
                />
                <TagsInput
                  label="Personal phone"
                  placeholder="Personal phone number"
                  value={draft.phonePersonal}
                  onChange={(value) => onFieldChange('phonePersonal', value)}
                  splitChars={[',', ';']}
                />
              </div>
              <div className="sky-people-met-row">
                <TextInput
                  label="First met"
                  placeholder="YYYY-MM-DD"
                  description="A year or year and month is fine too."
                  value={draft.met === 'Never' ? '' : draft.met}
                  disabled={draft.met === 'Never'}
                  onChange={(event) => onFieldChange('met', event.currentTarget.value)}
                />
                <Checkbox
                  className="sky-people-never-met"
                  label="Never met"
                  checked={draft.met === 'Never'}
                  onChange={(event) => onFieldChange('met', event.currentTarget.checked ? 'Never' : '')}
                />
              </div>
              {profile && profile.past.length > 0 && (
                <OrganizationFields
                  label="Past organizations"
                  value={draft.past}
                  orgs={index.orgs}
                  onChange={(value) => onFieldChange('past', value)}
                />
              )}
            </>
          ) : (
            <TextInput
              label="Sector"
              value={draft.sector}
              onChange={(event) => onFieldChange('sector', event.currentTarget.value)}
            />
          )}
        </div>
      )}
    </div>
  )
}

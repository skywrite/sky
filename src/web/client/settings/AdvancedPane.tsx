import { Button, TextInput } from '@mantine/core'
import { Fragment, useEffect, useRef, useState } from 'react'
import { ModelIcon } from './models/ModelIcon.tsx'
import type { ConfigRow, SettingsData } from './settings.tsx'
import { Block, codePill, plural } from './settingsBlocks.tsx'

function formatValue(value: ConfigRow['value']): string {
  if (value === null) return 'not set'
  if (Array.isArray(value)) return value.join(', ')
  return String(value)
}

export function AdvancedPane({ data, onReveal }: { data: SettingsData; onReveal: () => void }) {
  const view = data.advanced
  const [query, setQuery] = useState('')
  const [copiedKey, setCopiedKey] = useState('')
  const copyTimer = useRef<number | undefined>(undefined)
  useEffect(() => () => window.clearTimeout(copyTimer.current), [])

  const copyRow = (row: ConfigRow) => {
    const text = `${row.key}: ${formatValue(row.value)}`
    void navigator.clipboard?.writeText(text).catch(() => {})
    setCopiedKey(row.key)
    window.clearTimeout(copyTimer.current)
    copyTimer.current = window.setTimeout(() => setCopiedKey(''), 1600)
  }

  const needle = query.trim().toLowerCase()
  const total = view.sections.reduce((sum, section) => sum + section.rows.length, 0)
  const sections = view.sections
    .map((section) => ({
      ...section,
      rows: needle
        ? section.rows.filter((row) =>
            [section.title, row.key, formatValue(row.value), row.source, row.via ?? '']
              .join(' ')
              .toLowerCase()
              .includes(needle),
          )
        : section.rows,
    }))
    .filter((section) => section.rows.length > 0)
  const shown = sections.reduce((sum, section) => sum + section.rows.length, 0)

  return (
    <>
      <p className="sky-set-lead">
        For people who set Sky up by hand. These live in <code>{view.path}</code> — read them here, change them in the
        file. A value marked <em>default</em> is not in the file.
      </p>
      {total > 0 && (
        <div className="sky-set-adv-bar">
          <TextInput
            className="sky-set-adv-search"
            type="search"
            size="sm"
            leftSection={<ModelIcon name="search" />}
            aria-label="Filter configuration keys"
            placeholder="Filter keys or values…"
            value={query}
            onChange={(event) => setQuery(event.currentTarget.value)}
          />
          <span className="sky-set-adv-meta">
            {needle ? `${shown} of ${plural(total, 'key')}` : plural(total, 'key')}
          </span>
        </div>
      )}
      <Block head={view.exists ? `config.jsonc · version ${view.version}` : 'config.jsonc — not written yet'}>
        {sections.length === 0 && needle ? (
          <div className="sky-set-adv-empty">No keys match “{query.trim()}”.</div>
        ) : (
          sections.map((section) => (
            <Fragment key={section.id}>
              <div className="sky-set-adv-label">{section.title}</div>
              {section.rows.map((row) => (
                <div className="sky-set-adv-row" key={row.key} data-source={row.source}>
                  <span className="sky-set-adv-key">{row.key}</span>
                  <span className="sky-set-adv-value">
                    {row.value === null ? (
                      <span className="sky-set-unset">not set</span>
                    ) : Array.isArray(row.value) ? (
                      row.value.length === 0 ? (
                        <span className="sky-set-unset">none</span>
                      ) : (
                        <ul>
                          {row.value.map((item, i) => (
                            <li key={i}>{item}</li>
                          ))}
                        </ul>
                      )
                    ) : (
                      String(row.value)
                    )}
                  </span>
                  <span className="sky-set-adv-source">
                    {row.source === 'env' ? `env · ${row.via}` : row.source === 'default' ? 'default' : ''}
                  </span>
                  <button
                    type="button"
                    className="sky-set-adv-copy"
                    aria-label={`Copy ${row.key}`}
                    onClick={() => copyRow(row)}
                  >
                    {copiedKey === row.key ? 'Copied' : 'Copy'}
                  </button>
                </div>
              ))}
            </Fragment>
          ))
        )}
        <div className="sky-set-foot">
          {codePill(view.path)}
          <Button size="sm" onClick={onReveal}>
            Open config file
          </Button>
        </div>
      </Block>
    </>
  )
}

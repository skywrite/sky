import { TextInput } from '@mantine/core'
import { useRef } from 'react'
import type { BrowserHandoff } from '#lib/agents/browserHandoff.ts'
import { request } from '../agents/request.ts'
import { Actions } from './Actions.tsx'
import type { DialogProps } from './dialog.ts'
import { Sheet } from './Sheet.tsx'

async function seal(handoff: BrowserHandoff, value: string) {
  const digits = handoff.field?.digits
  if (digits && value.length !== digits) throw new Error('Enter all ' + digits + ' digits of the code.')
  if (!/^[0-9]{4,10}$/.test(value)) throw new Error('Enter the 4–10 digits from the code you just received.')
  try {
    const key = await crypto.subtle.importKey(
      'spki',
      Uint8Array.from(atob(handoff.field!.publicKey), (c) => c.charCodeAt(0)),
      { name: 'RSA-OAEP', hash: 'SHA-256' },
      false,
      ['encrypt'],
    )
    const bytes = await crypto.subtle.encrypt(
      { name: 'RSA-OAEP', label: new TextEncoder().encode(handoff.id) },
      key,
      new TextEncoder().encode(value),
    )
    return btoa(String.fromCharCode(...new Uint8Array(bytes)))
  } catch {
    throw new Error('Sky couldn’t protect this code. Open Needs You on localhost or HTTPS and try again.')
  }
}

export function BrowserHandoffDialog({ need, close, navigate, settled }: DialogProps<'browser'>) {
  const input = useRef<HTMLInputElement>(null)
  const { handoff, agent, registration, name } = need
  const { field, origin, id } = handoff
  async function respond(stop: boolean) {
    const value = input.current?.value.trim() ?? ''
    if (input.current) input.current.value = ''
    const answer = stop
      ? { action: 'stop' }
      : field
        ? { action: 'enter', sealed: await seal(handoff, value) }
        : { action: 'check' }
    await request('/' + agent + '/browser-handoffs', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id, registration, answer }),
    })
    settled(stop ? 'Stopped browser verification for ' + name + '.' : name + ' can now check the same tab.')
  }
  return (
    <Sheet need={need} close={close} navigate={navigate}>
      {field ? (
        <>
          {field.origin !== origin && (
            <p>
              {name} has <strong>{origin}</strong> open.
            </p>
          )}
          <p>
            Only enter a code if you recognize the site and trust {name}. The site and agent can access it in the
            browser.
          </p>
          <TextInput
            ref={input}
            label="Verification code"
            type="password"
            inputMode="numeric"
            autoComplete="one-time-code"
            data-autofocus
          />
        </>
      ) : (
        <p>Complete the verification on your device, then ask {name} to check the same tab.</p>
      )}
      <Actions
        navigate={navigate}
        acts={[
          {
            label: field ? 'Enter code' : 'Check again',
            primary: true,
            effect: 'The site may verify automatically. This grants no new payment approval.',
            run: () => respond(false),
          },
          { label: 'Stop verification', run: () => respond(true) },
        ]}
      />
    </Sheet>
  )
}

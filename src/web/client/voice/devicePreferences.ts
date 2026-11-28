const DEVICES_KEY = 'sky-voice-devices'
export interface ChosenDevices {
  input: string | null
  output: string | null
}

export function loadDevices(fallback: ChosenDevices = { input: null, output: null }): ChosenDevices {
  try {
    const raw = localStorage.getItem(DEVICES_KEY)
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<ChosenDevices>
      return { input: parsed.input ?? null, output: parsed.output ?? null }
    }
  } catch {
    // Storage unavailable — use the system defaults.
  }
  return fallback
}

export function saveDevices(chosen: ChosenDevices): void {
  try {
    localStorage.setItem(DEVICES_KEY, JSON.stringify(chosen))
  } catch {
    // Not remembered, still used.
  }
}

export const CAN_PICK_OUTPUT = typeof HTMLMediaElement !== 'undefined' && 'setSinkId' in HTMLMediaElement.prototype

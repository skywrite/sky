import { useEffect, useState } from 'react'
import { loadDevices, saveDevices, type ChosenDevices } from '../../voice/devicePreferences.ts'

export function deviceOptions(devices: MediaDeviceInfo[]): Array<{ value: string; label: string }> {
  return devices.map((device) => ({ value: device.deviceId, label: device.label }))
}

export function useDevices() {
  const [devices, setDevices] = useState<{ inputs: MediaDeviceInfo[]; outputs: MediaDeviceInfo[] }>({
    inputs: [],
    outputs: [],
  })
  const [chosen, setChosen] = useState<ChosenDevices>(() => loadDevices())

  useEffect(() => {
    if (!navigator.mediaDevices?.enumerateDevices) return
    let alive = true
    void navigator.mediaDevices
      .enumerateDevices()
      .then((all) => {
        if (!alive) return
        // Without microphone permission the labels are blank — nothing worth listing.
        const labeled = all.filter((device) => device.label)
        setDevices({
          inputs: labeled.filter((device) => device.kind === 'audioinput'),
          outputs: labeled.filter((device) => device.kind === 'audiooutput'),
        })
      })
      .catch(() => {})
    return () => {
      alive = false
    }
  }, [])

  const choose = (patch: Partial<ChosenDevices>) => {
    const next = { ...loadDevices(chosen), ...patch }
    saveDevices(next)
    setChosen(next)
  }

  return { devices, chosen, choose }
}

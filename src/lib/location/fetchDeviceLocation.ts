import * as path from 'node:path'
import { DIR_HOME } from '#config'
import { getCommandPath, runCommandJSON } from '#lib/sys/mod.ts'

export type Location = {
  latitude: number
  longitude: number
}

/**
 * Fetch location using the device-location command
 * This is faster and doesn't require QR code/mobile phone
 *
 * @returns Location data or null if command not available or fails
 */
export async function fetchDeviceLocation(): Promise<Location | null> {
  // launchd doesn't load the shell profile that puts the local install on PATH.
  const command = (await getCommandPath('device-location')) ?? path.join(DIR_HOME, '.local/bin/device-location')
  const locationData = await runCommandJSON<Location>(command, ['--json'])

  if (!locationData || typeof locationData.latitude !== 'number' || typeof locationData.longitude !== 'number') {
    return null
  }

  return {
    latitude: locationData.latitude,
    longitude: locationData.longitude,
  }
}

export default fetchDeviceLocation

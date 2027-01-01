import { runExecutableJSON } from '#lib/sys/mod.ts'

export type Location = {
  latitude: number
  longitude: number
}

/**
 * Fetch location using the device-location executable
 * This is faster and doesn't require QR code/mobile phone
 *
 * @returns Location data or null if the executable is unavailable or fails
 */
export async function fetchDeviceLocation(): Promise<Location | null> {
  const locationData = await runExecutableJSON<Location>('device-location', ['--json'])

  if (!locationData || typeof locationData.latitude !== 'number' || typeof locationData.longitude !== 'number') {
    return null
  }

  return {
    latitude: locationData.latitude,
    longitude: locationData.longitude,
  }
}

export default fetchDeviceLocation

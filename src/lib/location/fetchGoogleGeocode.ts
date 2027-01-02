import { buildLocationPath } from '#shared/models/Place/document/path.ts'

export async function fetchGoogleGeocode(lat: number, lng: number, apiKey: string): Promise<Record<string, any>> {
  // add &fields=address_components to narrow down fields
  const url = `https://maps.googleapis.com/maps/api/geocode/json?latlng=${lat},${lng}&key=${apiKey}`

  const res = await fetch(url)
  return await res.json()
}

export interface GoogleAddressComponent {
  long_name: string
  short_name: string
  types: string[]
}

export interface GoogleAddressResult {
  country: string
  country_code: string
  region: string
  city: string
  subcity: string // e.g. Manhattan in NYC
  zip?: string
  address: string
}

export function assembleGoogleAddressComponents(addressComponents: GoogleAddressComponent[]): GoogleAddressResult {
  // Match the whole type anywhere in the array. A sublocality can never stand in for locality.
  const part = (type: string) => addressComponents.find((item) => item.types.includes(type))
  const name = (type: string) => part(type)?.short_name || ''
  const country = name('country')
  const region = name('administrative_area_level_1')
  const locality = name('locality')
  const town = name('postal_town')
  const district = name('sublocality_level_1') || name('sublocality')
  const neighborhood = name('neighborhood')
  const area = name('sublocality_level_2')
  let city = locality || town
  let subcity = area || district || neighborhood

  // Keep the borough or ward available even when Google also supplies a finer neighborhood.
  if ((country === 'US' && region === 'NY') || (country === 'JP' && region === 'Tokyo')) {
    subcity = district || area || neighborhood
  } else if (country === 'GB' && (town === 'London' || locality === 'London')) {
    // The postal town can identify the city while the locality names the neighborhood.
    city = 'London'
    subcity = neighborhood || area || (locality !== city && locality !== 'Greater London' ? locality : '') || district
  }

  const zip = name('postal_code')
  const street = name('route')
  const number = name('street_number')
  return {
    country: part('country')?.long_name || '',
    country_code: country,
    region,
    city,
    subcity,
    ...(zip ? { zip } : {}),
    address: street && number ? `${number} ${street}` : '',
  }
}

/** Day locations use the same geographic hierarchy as the places filed beneath them. */
export function buildPlacePath(location: GoogleAddressResult): string {
  return `places/${buildLocationPath({ ...location, country: location.country_code })}`
}

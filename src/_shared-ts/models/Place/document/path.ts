import slugify from '#lib/string/slugify.ts'
import type { PlaceLocation, PlacePathComponents } from './types.ts'

/**
 * Known place types used in file paths.
 * These help distinguish between subcity names and type directories when parsing paths.
 */
export const PLACE_TYPES = new Set([
  'church',
  'do',
  'drink',
  'eat',
  'fitness',
  'learn',
  'medical',
  'office',
  'park',
  'residence',
  'shop',
  'stadium',
  'stay',
  'travel',
  'visit',
])

/**
 * English-speaking countries where state/province abbreviations are widely recognized.
 * Note: Ireland (IE) excluded - Irish counties aren't as recognizable internationally.
 */
export const COUNTRIES_WITH_REGIONS = new Set(['US', 'CA', 'AU', 'GB', 'NZ'])

/** In Japan the prefecture supplies the city segment. The locality can be a ward. */
export const COUNTRIES_USE_ADMIN_AS_CITY = new Set(['JP'])

const US_FEDERAL_DISTRICT = 'DC'
// Google can put a borough or ward in either locality or sublocality. Check the name
// so that a smaller neighborhood never takes its place when the district is missing.
const NYC_BOROUGHS = new Set(['Bronx', 'Brooklyn', 'Manhattan', 'Queens', 'Staten-Island'])
const TOKYO_WARDS = new Set([
  'Adachi',
  'Arakawa',
  'Bunkyo',
  'Chiyoda',
  'Chuo',
  'Edogawa',
  'Itabashi',
  'Katsushika',
  'Kita',
  'Koto',
  'Meguro',
  'Minato',
  'Nakano',
  'Nerima',
  'Ota',
  'Setagaya',
  'Shibuya',
  'Shinagawa',
  'Shinjuku',
  'Suginami',
  'Sumida',
  'Taito',
  'Toshima',
])

function newYorkBorough(name: string): string | undefined {
  const borough = name === 'The-Bronx' ? 'Bronx' : name
  return NYC_BOROUGHS.has(borough) ? borough : undefined
}

function tokyoWard(name: string): string | undefined {
  const ward = slugify(name, { preserveCase: true }).replace(/-(city|ward|ku)$/i, '')
  return TOKYO_WARDS.has(ward) ? ward : undefined
}

/**
 * Join a country-relative parent path and a city slug. The US federal district
 * covers the same area as its city, so keep the distinguishing postal code
 * on the city itself. Its saved geographic parent can still be the district.
 */
export function cityPath(parent: string, city: string): string {
  const [country, region, ...rest] = parent.split('/')
  if (country === 'US' && region === US_FEDERAL_DISTRICT && rest.length === 0 && city) {
    const name = city.replace(/,?-D\.?C\.?$/i, '')
    return `${country}/${name}-${region}`
  }
  return `${parent}/${city}`
}

function isDistrictCity(country: string, city?: string): boolean {
  return country === 'US' && !!city?.endsWith(`-${US_FEDERAL_DISTRICT}`)
}

/** The district suffix belongs to the city slug. Restore the comma only for display. */
export function displayCity(country: string, city: string): string {
  return deslugify(isDistrictCity(country, city) ? city.replace(/-DC$/, ', DC') : city)
}

/**
 * De-slugify a string by replacing hyphens with spaces.
 * "New-York" -> "New York"
 */
export function deslugify(slug: string): string {
  return slug.replace(/-/g, ' ')
}

/** Preserve existing country and city spellings, including accents. */
function segment(name?: string | null): string {
  return name?.trim().replace(/\s+/g, '-') ?? ''
}

/**
 * Days and venues normally share a city directory. Keep at most one local area
 * in New York (borough), Tokyo (ward) and London (neighborhood).
 * More detailed address metadata can still be saved on the venue.
 */
export function buildLocationPath(location: PlaceLocation): string {
  const country = segment(location.country)
  const region = segment(location.region)
  const city = segment(location.city)
  const subcity = segment(location.subcity)

  if (COUNTRIES_USE_ADMIN_AS_CITY.has(country)) {
    const prefecture = region || city
    const ward = prefecture === 'Tokyo' ? (tokyoWard(city) ?? tokyoWard(subcity)) : undefined
    return [country, prefecture, ward].filter(Boolean).join('/')
  }

  const parent = region && COUNTRIES_WITH_REGIONS.has(country) ? `${country}/${region}` : country
  if (parent === 'US/NY') {
    const nyc = city === 'New-York' || city === 'New-York-City'
    const borough = newYorkBorough(city) ?? (!city || nyc ? newYorkBorough(subcity) : undefined)
    if (borough) return `${parent}/New-York/${borough}`
    if (nyc) return `${parent}/New-York`
  }
  const path = city ? cityPath(parent, city) : parent
  if (country === 'GB' && city === 'London' && subcity && subcity !== city && subcity !== 'Greater-London') {
    const neighborhood = slugify(subcity, { preserveCase: true })
    if (neighborhood) return `${path}/${neighborhood}`
  }
  return path
}

/** The relative directory for a venue in a geographic location. */
export function buildPlacePath(location: PlaceLocation, type: string): string {
  return `${buildLocationPath(location)}/${type}`
}

/**
 * Parse a place path into its components.
 *
 * Uses PLACE_TYPES to distinguish between subcity names and type directories.
 *
 * @example
 * parsePlacePath("places/US/NY/New-York/Manhattan/drink/Ty-Bar")
 * // => { country: "US", region: "NY", city: "New-York", subcity: "Manhattan", type: "drink", slug: "Ty-Bar" }
 */
export function parsePlacePath(path: string): PlacePathComponents {
  const [country = '', ...parts] = path.replace(/^places\//, '').split('/')
  const result: PlacePathComponents = { country }
  // Read the segments that were saved, including older neighborhoods outside the three cities.
  const directCity = isDistrictCity(country, parts[0]) || (country === 'GB' && parts[0] === 'London')
  if (COUNTRIES_WITH_REGIONS.has(country) && !directCity && parts.length && !PLACE_TYPES.has(parts[0])) {
    result.region = parts.shift()
  }
  if (parts.length && !PLACE_TYPES.has(parts[0])) result.city = parts.shift()

  // A day can stop at the neighborhood. Only a venue has a category and name after it.
  if (parts.length >= 3 || (parts[0] && !PLACE_TYPES.has(parts[0]))) result.subcity = parts.shift()
  if (parts.length) result.type = parts.shift()
  if (parts.length) result.slug = parts.shift()
  return result
}

/**
 * Convert a place path or location to a human-readable display string.
 *
 * @example
 * toDisplayString({ country: 'US', region: 'NY', city: 'New-York', subcity: 'Manhattan' })
 * // => "Manhattan, New York, NY"
 *
 * toDisplayString({ country: 'PL', city: 'Kraków' })
 * // => "Kraków, PL"
 */
export function toDisplayString(location: PlacePathComponents): string {
  const parts: string[] = []

  // Add most specific first (subcity -> city -> region -> country)
  if (location.subcity) {
    parts.push(deslugify(location.subcity))
  }

  if (COUNTRIES_WITH_REGIONS.has(location.country)) {
    // English-speaking: include city and region abbreviation
    if (location.city) {
      parts.push(displayCity(location.country, location.city))
    }
    if (location.region) {
      parts.push(location.region) // Keep region as-is (it's already an abbreviation like NY)
    }
  } else if (COUNTRIES_USE_ADMIN_AS_CITY.has(location.country)) {
    // Raw addresses use the prefecture. Parsed paths already have it in the city segment.
    const city = location.region || location.city
    if (city) parts.push(deslugify(city))
    parts.push(location.country)
  } else {
    // Others: include city and country
    if (location.city) {
      parts.push(deslugify(location.city))
    }
    parts.push(location.country)
  }

  return parts.join(', ')
}

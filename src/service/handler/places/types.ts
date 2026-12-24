import type { FoundGeography, LocationChoice } from '#lib/places/locations.ts'
import type { PlaceKind } from '#shared/models/Place/document/types.ts'
import type { ZonedDateTime } from '#universal/dates/nbdt/mod.ts'
import type { Backlink } from '../vocabulary/mod.ts'

export type { FoundGeography, LocationChoice, PlaceKind }

export const placeKinds = {
  venue: 'Venue or address',
  country: 'Country',
  region: 'Region',
  city: 'City',
  neighborhood: 'Neighborhood',
  area: 'Area',
} as const
export const placeCategories: Record<string, string> = {
  drink: 'Café & drinks',
  eat: 'Restaurant',
  stay: 'Hotel & stay',
  office: 'Office',
  residence: 'Home',
  visit: 'Place to visit',
  park: 'Park',
  shop: 'Shop',
  travel: 'Travel',
  learn: 'Learning',
  fitness: 'Fitness',
  medical: 'Medical',
  church: 'Place of worship',
  stadium: 'Stadium',
  do: 'Activity',
}
export interface Coordinates {
  latitude: number
  longitude: number
}
export interface PlaceFields {
  name: string
  kind: PlaceKind
  category: string
  aliases: string[]
  parent: string
  address: string
  site: string
  country: string
  region: string
  city: string
  subcity: string
  coordinates: Coordinates | null
  googlePlaceId: string
  googleMapsUrl: string
}
export interface PlaceSummary extends PlaceFields {
  id: string
  ref: string
  locationLabel: string
  /** Explicit parent first; otherwise the closest saved geography in the existing reference. */
  parentRef: string
  archived: boolean
  /** The frontmatter `updated:` date; empty when the file has none. */
  updated: string
  connections: number
}
export interface PlaceConnection {
  id: string
  name: string
  type: 'person' | 'org'
  href: string
  via: string
}
export interface PlaceDetail extends PlaceSummary {
  revision: string
  html: string
  tags: string[]
  activity: Backlink[]
  people: PlaceConnection[]
  ancestors: PlaceSummary[]
  children: PlaceSummary[]
}
export interface SavePlace extends PlaceFields {
  id?: string
  revision?: string
  notes?: string
  allowNamesake?: boolean
}
export interface MapsConfig {
  browserKey: string
  mapId: string
  searchAvailable: boolean
  configurable: boolean
  message?: string
}
export interface PlacesIndex {
  places: PlaceSummary[]
  maps: MapsConfig
}
export interface GooglePlaceResult {
  id: string
  name: string
  address: string
  kind: PlaceKind
  category: string
  coordinates: Coordinates | null
  savedRef?: string
  attributions: Array<{ name: string; uri: string }>
  /** A city, region or country with the places containing it, when Google says */
  geography?: FoundGeography
}
export interface MapsHost {
  config(): Promise<MapsConfig>
  configure(input: { browserKey?: string; serverKey?: string; mapId?: string }): Promise<MapsConfig>
  search(query: string): Promise<GooglePlaceResult[]>
  detail(id: string): Promise<PlaceFields>
  /** A city, region or country with the places containing it; a business or address is refused. */
  locate(id: string): Promise<FoundGeography>
  /** Reverse-geocode coordinates into a city-level (or region/country fallback) geographic place. */
  reverseGeocode?(coordinates: Coordinates): Promise<FoundGeography | null>
}
/** A Google Maps result for the location picker; one already saved carries its reference. */
export interface LocationSearchResult {
  id: string
  label: string
  kind: PlaceKind
  savedRef?: string
}
export interface LocationsIndex {
  choices: LocationChoice[]
  /** Whether Google Maps can find places that are not saved yet */
  searchAvailable: boolean
}
export interface PlacesOptions {
  placesDir: string
  stateDir: string
  now?: () => ZonedDateTime
  maps?: MapsHost
}
export class PlaceError extends Error {
  constructor(
    message: string,
    readonly status: 400 | 403 | 404 | 409 | 422 | 502 | 503 = 400,
  ) {
    super(message)
  }
}
export const blankPlace = (): PlaceFields => ({
  name: '',
  kind: 'venue',
  category: 'visit',
  aliases: [],
  parent: '',
  address: '',
  site: '',
  country: '',
  region: '',
  city: '',
  subcity: '',
  coordinates: null,
  googlePlaceId: '',
  googleMapsUrl: '',
})
export function placeHref(ref: string): string {
  return `/places/${ref
    .replace(/^places\//, '')
    .split('/')
    .map(encodeURIComponent)
    .join('/')}`
}
export function placeLabel(place: Pick<PlaceFields, 'kind' | 'category'>): string {
  return place.kind === 'venue' ? placeCategories[place.category] || place.category || 'Venue' : placeKinds[place.kind]
}
export function placeMapHref(
  place: Pick<PlaceFields, 'googleMapsUrl' | 'googlePlaceId' | 'coordinates' | 'name' | 'address'>,
): string {
  const saved = place.googleMapsUrl.trim()
  try {
    const url = new URL(saved)
    if (['https:', 'http:'].includes(url.protocol) && !url.username && !url.password) return saved
  } catch {
    // Missing or invalid saved links fall back to a Maps search.
  }
  const query = place.coordinates
    ? `${place.coordinates.latitude},${place.coordinates.longitude}`
    : [place.name, place.address].filter(Boolean).join(', ')
  return `https://www.google.com/maps/search/?${new URLSearchParams({ api: '1', query, ...(place.googlePlaceId ? { query_place_id: place.googlePlaceId } : {}) })}`
}
export function placeAppleMapsHref(place: Pick<PlaceFields, 'coordinates' | 'name' | 'address'>): string {
  return `https://maps.apple.com/?${new URLSearchParams({
    q: place.name || place.address,
    ...(place.coordinates
      ? { ll: `${place.coordinates.latitude},${place.coordinates.longitude}` }
      : place.address
        ? { address: place.address }
        : {}),
  })}`
}
export function isWithinPlace(place: PlaceSummary, ref: string, places: readonly PlaceSummary[]): boolean {
  const byRef = new Map(places.map((p) => [p.ref.toLowerCase(), p]))
  const seen = new Set<string>([place.ref.toLowerCase()])
  let parent = place.parentRef
  while (parent && !seen.has(parent.toLowerCase())) {
    if (parent.toLowerCase() === ref.toLowerCase()) return true
    seen.add(parent.toLowerCase())
    parent = byRef.get(parent.toLowerCase())?.parentRef ?? ''
  }
  return false
}

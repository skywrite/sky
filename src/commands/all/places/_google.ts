import {
  assembleGoogleAddressComponents as assembleAddress,
  type GoogleAddressComponent,
  type GoogleAddressResult as Address,
} from '#lib/location/fetchGoogleGeocode.ts'

export type { GoogleAddressComponent }

export async function fetchGoogleMapsTextSearch(query: string, apiKey: string): Promise<Record<string, any>> {
  const q = encodeURIComponent(query).replace(/%20/g, '+')

  const url = `https://maps.googleapis.com/maps/api/place/textsearch/json?query=${q}&key=${apiKey}`

  const res = await fetch(url)
  return await res.json()
}

export async function fetchGoogleMapsPlaceDetails(placeId: string, apiKey: string): Promise<Record<string, any>> {
  // add &fields=address_components to narrow down fields
  const url = `https://maps.googleapis.com/maps/api/place/details/json?place_id=${placeId}&key=${apiKey}`

  const res = await fetch(url)
  return await res.json()
}

export type GoogleAddressResult = Omit<Address, 'country_code' | 'region'> & { state: string }

/** Maps drafts use the country code as country and call the region state. */
export function assembleGoogleAddressComponents(components: GoogleAddressComponent[]): GoogleAddressResult {
  const { country_code, region, ...address } = assembleAddress(components)
  return { ...address, country: country_code, state: region }
}

// https://developers.google.com/maps/documentation/places/web-service/supported_types
export const MAP_TYPE_DIR = {
  church: 'church',
  casino: 'stay',
  park: 'park',
  restaurant: 'eat',
  bakery: 'eat',
  lodging: 'stay',
  hotel: 'stay',
  bar: 'drink',
  cafe: 'drink',
  night_club: 'drink',
  point_of_interest: 'visit',
  museum: 'visit',
  tourist_attraction: 'visit',
  stadium: 'stadium',
  primary_school: 'learn',
  secondary_school: 'learn',
  clothing_store: 'shop',
  department_store: 'shop',
  liquor_store: 'shop',
  neighborhood: 'visit',
  store: 'shop',
  electronics_store: 'shop',
  gym: 'fitness',
  premise: 'residence',
  airport: 'travel',
  meal_takeaway: 'eat',
  bowling_alley: 'do',
  jewelry_store: 'shop',
  movie_theater: 'do',
  book_store: 'shop',
  shoe_store: 'shop',
  spa: 'do',
  route: 'visit',
  subpremise: 'office',
  hospital: 'medical',
  food: 'eat',
  natural_feature: 'visit',
  shopping_mall: 'shop',
  train_station: 'travel',
  finance: 'office',
  real_estate_agency: 'office',
  zoo: 'visit',
  amusement_park: 'visit',
  travel_agency: 'do',
  supermarket: 'shop',
  university: 'visit',
  establishment: 'visit',
}

const genericGooglePlaceTypes = new Set(['food', 'store', 'point_of_interest', 'establishment'])

export function selectGooglePlaceType(types: readonly string[] = []): keyof typeof MAP_TYPE_DIR | undefined {
  const mapped = types.filter((type): type is keyof typeof MAP_TYPE_DIR => Object.hasOwn(MAP_TYPE_DIR, type))
  // Google can list generic tags before the venue type. Use those only as fallbacks.
  return (
    mapped.find((type) => !genericGooglePlaceTypes.has(type)) ??
    mapped.find((type) => type === 'food' || type === 'store') ??
    mapped[0]
  )
}

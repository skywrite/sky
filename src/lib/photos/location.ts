/**
 * Resolve EXIF GPS coordinates from a photo into a city-level Sky Place reference.
 * - Uses Google Geocoding (via `MapsHost.reverseGeocode`) when configured, ensuring/reusing
 *   the city + containing state/country records in `PlacesStore` when `savePlace` is requested.
 * - Falls back to the nearest saved geographic city/area in the notebook within 25 km when offline
 *   or when no Google Maps server key is configured.
 */

import { describeFound } from '#lib/places/describe.ts'
import type { FoundGeography, LocationChoice } from '#lib/places/locations.ts'
import { type Coordinates, placeHref, type PlaceSummary } from '#service/handler/places/types.ts'

export type ReverseGeocodeFn = (coordinates: Coordinates) => Promise<FoundGeography | null>

export interface PhotoPlacesAdapter {
  index(): PlaceSummary[]
  matchText(text: string): LocationChoice | null
  addLocation(input: { found: FoundGeography }): Promise<LocationChoice>
}

export interface ResolvedPhotoCity {
  /** Human-readable city description (e.g. `Paris, France` or `Burlington, VT, USA`). */
  label: string
  /** Canonical Sky Place reference (`places/...`) when already saved or newly ensured. */
  ref?: string
  /** In-app `/places/...` link when `ref` is saved. */
  placeHref?: string
  /** True when the place record exists in the notebook (`places/locations/...`). */
  saved: boolean
  /** True when this call created or ensured the saved place record. */
  source: 'geocode' | 'nearby'
}

const EARTH_RADIUS_KM = 6371
const MAX_NEARBY_CITY_KM = 25

function haversineKm(a: Coordinates, b: Coordinates): number {
  const toRad = (deg: number) => (deg * Math.PI) / 180
  const dLat = toRad(b.latitude - a.latitude)
  const dLng = toRad(b.longitude - a.longitude)
  const lat1 = toRad(a.latitude)
  const lat2 = toRad(b.latitude)
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLng / 2) ** 2
  return 2 * EARTH_RADIUS_KM * Math.asin(Math.min(1, Math.sqrt(h)))
}

/** Find the closest saved city/area/neighborhood record within 25 km for offline fallback. */
export function findNearestSavedCity(
  coordinates: Coordinates,
  places: readonly PlaceSummary[],
): { ref: string; label: string; distanceKm: number } | null {
  let best: { ref: string; label: string; distanceKm: number } | null = null
  for (const place of places) {
    if (place.archived || !place.coordinates) continue
    if (place.kind !== 'city' && place.kind !== 'area' && place.kind !== 'neighborhood') continue
    const distanceKm = haversineKm(coordinates, place.coordinates)
    if (distanceKm > MAX_NEARBY_CITY_KM) continue
    if (!best || distanceKm < best.distanceKm) {
      best = {
        ref: place.ref,
        label: place.locationLabel || place.name,
        distanceKm,
      }
    }
  }
  return best
}

/**
 * Translate a photo's EXIF coordinates into a city-level Sky Place suggestion, optionally
 * ensuring the saved place record (and its containing state/country) in the notebook.
 */
export async function resolvePhotoCityLocation(input: {
  coordinates: Coordinates
  reverseGeocode?: ReverseGeocodeFn
  placesStore?: PhotoPlacesAdapter | null
  savePlace?: boolean
}): Promise<ResolvedPhotoCity | null> {
  const { coordinates, reverseGeocode, placesStore, savePlace = false } = input

  if (reverseGeocode) {
    const found = await reverseGeocode(coordinates).catch(() => null)
    if (found) {
      const label = describeFound(found)
      if (placesStore) {
        const existingByGoogle = found.googlePlaceId
          ? placesStore.index().find((p) => !p.archived && p.googlePlaceId === found.googlePlaceId)
          : undefined
        const matched = existingByGoogle
          ? {
              ref: existingByGoogle.ref,
              label: placesStore.matchText(existingByGoogle.ref)?.label ?? label,
              needsCreation: false,
            }
          : placesStore.matchText(label)

        if (matched && !matched.needsCreation) {
          return {
            label: matched.label,
            ref: matched.ref,
            placeHref: placeHref(matched.ref),
            saved: true,
            source: 'geocode',
          }
        }
        if (savePlace) {
          const ensured = await placesStore.addLocation({ found })
          return {
            label: ensured.label,
            ref: ensured.ref,
            placeHref: placeHref(ensured.ref),
            saved: true,
            source: 'geocode',
          }
        }
      }
      return { label, saved: false, source: 'geocode' }
    }
  }

  // Offline / no-key fallback: suggest the closest saved city/area within 25 km.
  if (placesStore) {
    const nearby = findNearestSavedCity(coordinates, placesStore.index())
    if (nearby) {
      const described = placesStore.matchText(nearby.ref)?.label ?? nearby.label
      return {
        label: described,
        ref: nearby.ref,
        placeHref: placeHref(nearby.ref),
        saved: true,
        source: 'nearby',
      }
    }
  }

  return null
}

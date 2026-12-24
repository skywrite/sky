import { cityFromGeocodeResults } from '#service/handler/places/google.ts'
import { blankPlace, type PlaceSummary } from '#service/handler/places/types.ts'
import { assert, test } from '#test'
import { findNearestSavedCity, resolvePhotoCityLocation } from './location.ts'

test('cityFromGeocodeResults extracts city-level FoundGeography with region and country', () => {
  const us = cityFromGeocodeResults([
    {
      place_id: 'ChIJstreet1',
      types: ['street_address'],
      geometry: { location: { lat: 44.4759, lng: -73.2121 } },
      address_components: [
        { long_name: 'Burlington', short_name: 'Burlington', types: ['locality', 'political'] },
        { long_name: 'Vermont', short_name: 'VT', types: ['administrative_area_level_1', 'political'] },
        { long_name: 'United States', short_name: 'US', types: ['country', 'political'] },
      ],
    },
    {
      place_id: 'ChIJcityVT',
      types: ['locality', 'political'],
      geometry: { location: { lat: 44.475882, lng: -73.212072 } },
      address_components: [
        { long_name: 'Burlington', short_name: 'Burlington', types: ['locality', 'political'] },
        { long_name: 'Vermont', short_name: 'VT', types: ['administrative_area_level_1', 'political'] },
        { long_name: 'United States', short_name: 'US', types: ['country', 'political'] },
      ],
    },
  ])

  const france = cityFromGeocodeResults([
    {
      place_id: 'ChIJParis',
      types: ['locality', 'political'],
      geometry: { location: { lat: 48.8566, lng: 2.3522 } },
      address_components: [
        { long_name: 'Paris', short_name: 'Paris', types: ['locality', 'political'] },
        { long_name: 'Île-de-France', short_name: 'IDF', types: ['administrative_area_level_1', 'political'] },
        { long_name: 'France', short_name: 'FR', types: ['country', 'political'] },
      ],
    },
  ])

  assert({
    given: 'Google reverse-geocoding results for a US city and a European city',
    should: 'prefer the city-typed result coordinates/placeId and return clean city-level FoundGeography',
    actual: { us, france },
    expected: {
      us: {
        kind: 'city',
        name: 'Burlington',
        country: 'US',
        region: { code: 'VT', name: 'Vermont' },
        coordinates: { latitude: 44.475882, longitude: -73.212072 },
        googlePlaceId: 'ChIJcityVT',
      },
      france: {
        kind: 'city',
        name: 'Paris',
        country: 'FR',
        region: { code: 'IDF', name: 'Île-de-France' },
        coordinates: { latitude: 48.8566, longitude: 2.3522 },
        googlePlaceId: 'ChIJParis',
      },
    },
  })
})

test('resolvePhotoCityLocation ensures city places on savePlace and falls back to nearby saved cities offline', async () => {
  const parisSummary: PlaceSummary = {
    ...blankPlace(),
    id: 'places/locations/FR/Paris.md',
    ref: 'places/FR/Paris',
    name: 'Paris',
    kind: 'city',
    country: 'FR',
    city: 'Paris',
    coordinates: { latitude: 48.8566, longitude: 2.3522 },
    locationLabel: 'Paris, FR',
    parentRef: 'places/FR',
    archived: false,
    updated: '2026-06-14',
    connections: 0,
  }

  let ensuredCount = 0
  const adapter = {
    index: () => [parisSummary],
    matchText: (text: string) =>
      text === 'places/FR/Paris' || text === 'Paris, France'
        ? { ref: 'places/FR/Paris', label: 'Paris, France', name: 'Paris', aliases: [], kind: 'city' as const }
        : null,
    addLocation: async () => {
      ensuredCount++
      return {
        ref: 'places/US/VT/Burlington',
        label: 'Burlington, VT, USA',
        name: 'Burlington',
        aliases: [],
        kind: 'city' as const,
      }
    },
  }

  const previewNew = await resolvePhotoCityLocation({
    coordinates: { latitude: 44.4759, longitude: -73.2121 },
    reverseGeocode: async () => ({
      kind: 'city',
      name: 'Burlington',
      country: 'US',
      region: { code: 'VT', name: 'Vermont' },
    }),
    placesStore: adapter,
    savePlace: false,
  })

  const savedNew = await resolvePhotoCityLocation({
    coordinates: { latitude: 44.4759, longitude: -73.2121 },
    reverseGeocode: async () => ({
      kind: 'city',
      name: 'Burlington',
      country: 'US',
      region: { code: 'VT', name: 'Vermont' },
    }),
    placesStore: adapter,
    savePlace: true,
  })

  const offlineNearby = await resolvePhotoCityLocation({
    coordinates: { latitude: 48.85837, longitude: 2.294481 },
    placesStore: adapter,
  })

  const tooFar = findNearestSavedCity({ latitude: 40.7128, longitude: -74.006 }, [parisSummary])

  assert({
    given: 'preview vs savePlace geocode resolution and offline nearby fallback',
    should:
      'preview without creating files, create once on savePlace, match nearby saved cities within 25km, and skip distant ones',
    actual: { previewNew, savedNew, ensuredCount, offlineNearby, tooFar },
    expected: {
      previewNew: { label: 'Burlington, VT, USA', saved: false, source: 'geocode' },
      savedNew: {
        label: 'Burlington, VT, USA',
        ref: 'places/US/VT/Burlington',
        placeHref: '/places/US/VT/Burlington',
        saved: true,
        source: 'geocode',
      },
      ensuredCount: 1,
      offlineNearby: {
        label: 'Paris, France',
        ref: 'places/FR/Paris',
        placeHref: '/places/FR/Paris',
        saved: true,
        source: 'nearby',
      },
      tooFar: null,
    },
  })
})

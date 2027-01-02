import {
  assembleGoogleAddressComponents as dayAddress,
  buildPlacePath as dayPath,
} from '#lib/location/fetchGoogleGeocode.ts'
import { placeCreationPath } from '#lib/places/paths.ts'
import PlaceDocument from '#shared/models/Place/mod.ts'
import { assert, test } from '#test'
import { assembleGoogleAddressComponents, MAP_TYPE_DIR, selectGooglePlaceType } from './_google.ts'

const addresses: Array<[Record<string, string>, string]> = [
  [
    {
      country: 'US',
      administrative_area_level_1: 'NY',
      locality: 'New York',
      sublocality_level_1: 'Manhattan',
      sublocality_level_2: 'Sample Square',
    },
    'US/NY/New-York/Manhattan',
  ],
  [
    { country: 'US', administrative_area_level_1: 'NY', locality: 'Brooklyn', neighborhood: 'Sample Square' },
    'US/NY/New-York/Brooklyn',
  ],
  [
    { country: 'US', administrative_area_level_1: 'NY', locality: 'New York', neighborhood: 'Sample Square' },
    'US/NY/New-York',
  ],
  [
    {
      country: 'JP',
      administrative_area_level_1: 'Tokyo',
      locality: 'Chūō City',
      sublocality_level_1: 'Ginza',
      sublocality_level_2: 'Sample Block',
    },
    'JP/Tokyo/Chuo',
  ],
  [
    {
      country: 'JP',
      administrative_area_level_1: 'Tokyo',
      sublocality_level_1: 'Shibuya-ku',
      sublocality_level_2: 'Sample Block',
    },
    'JP/Tokyo/Shibuya',
  ],
  [
    {
      country: 'GB',
      administrative_area_level_1: 'England',
      postal_town: 'London',
      neighborhood: "Sample's Green",
      sublocality_level_1: 'Sample District',
    },
    'GB/England/London/Samples-Green',
  ],
  [
    { country: 'GB', administrative_area_level_1: 'England', postal_town: 'London', locality: 'Sample Square' },
    'GB/England/London/Sample-Square',
  ],
  [{ country: 'GB', administrative_area_level_1: 'England', locality: 'London' }, 'GB/England/London'],
  [
    { country: 'GB', administrative_area_level_1: 'England', locality: 'Atlas', neighborhood: 'Sample Square' },
    'GB/England/Atlas',
  ],
  [
    { country: 'US', administrative_area_level_1: 'NY', locality: 'Atlas', sublocality_level_1: 'Sample Square' },
    'US/NY/Atlas',
  ],
  [
    { country: 'CA', administrative_area_level_1: 'ON', locality: 'London', neighborhood: 'Sample Square' },
    'CA/ON/London',
  ],
]

for (const [parts, path] of addresses) {
  test(`geocoded days and venues share ${path}`, () => {
    const components = Object.entries(parts).map(([type, name]) => ({
      short_name: name,
      long_name: name,
      types: ['political', type],
    }))
    const { country, state, city, subcity } = assembleGoogleAddressComponents(components)
    const venue = PlaceDocument.create({
      name: 'Sample Cafe',
      type: 'eat',
      location: { country, region: state, city, subcity },
    })
    assert({
      given: 'the same Google address for a day, a CLI venue and a web venue',
      should: 'use the same geographic segments in all three paths',
      actual: [dayPath(dayAddress(components)), venue.toPath(), placeCreationPath(venue)],
      expected: [`places/${path}`, `places/${path}/eat/Sample-Cafe`, `${path}/eat/Sample-Cafe`],
    })
  })
}

const cases = [
  {
    given: 'a hotel with establishment before lodging',
    types: ['establishment', 'lodging', 'point_of_interest'],
    expected: 'stay',
  },
  {
    given: 'a cafe with generic tags before its venue type',
    types: ['point_of_interest', 'food', 'establishment', 'cafe'],
    expected: 'drink',
  },
  {
    given: 'a modern hotel type',
    types: ['establishment', 'hotel'],
    expected: 'stay',
  },
  {
    given: 'an unmapped food subtype with generic tags first',
    types: ['establishment', 'point_of_interest', 'sample_food_type', 'food'],
    expected: 'eat',
  },
  {
    given: 'a shop with generic tags first',
    types: ['point_of_interest', 'establishment', 'store'],
    expected: 'shop',
  },
  {
    given: 'an establishment without a specific type',
    types: ['establishment'],
    expected: 'visit',
  },
  {
    given: 'only unmapped types',
    types: ['sample_unknown_type', 'constructor'],
    expected: undefined,
  },
  {
    given: 'no provider types',
    types: undefined,
    expected: undefined,
  },
]

for (const { given, types, expected } of cases) {
  test(`Google place category: ${given}`, () => {
    const type = selectGooglePlaceType(types)
    assert({
      given,
      should: 'prefer a specific category and use broad types only as fallbacks',
      actual: type ? MAP_TYPE_DIR[type] : undefined,
      expected,
    })
  })
}

import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises'
import * as path from 'node:path'
import { buildPlacePath as dayPath } from '#lib/location/fetchGoogleGeocode.ts'
import PlaceDocument, { parsePlacePath, toDisplayString } from '#shared/models/Place/mod.ts'
import PlaceStore from '#shared/models/Store/PlaceStore/mod.ts'
import { assert, test } from '#test'
import { describePlace } from './describe.ts'
import {
  ensureCityIn,
  ensureGeography,
  isLocatedIn,
  locationChoices,
  matchLocation,
  placesNamed,
  type FoundGeography,
} from './locations.ts'
import { createVenueFile, placeCreationPath } from './paths.ts'

const TODAY = '2026-02-12'

async function notebook(records: Record<string, string>, run: (dir: string, store: PlaceStore) => Promise<void>) {
  const dir = await mkdtemp('/tmp/sky-place-locations-')
  try {
    const store = await PlaceStore.build(dir)
    for (const [file, yaml] of Object.entries(records))
      store.set(path.join(dir, 'locations', file), `---\n${yaml}\n---\n`)
    await run(dir, store)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}

test('same-named venues in different neighborhoods share a city directory without overwriting each other', async () => {
  await notebook({}, async (dir) => {
    const venues = ['East End', 'West End'].map((subcity) =>
      PlaceDocument.create({ name: 'Sample Cafe', type: 'eat', location: { country: 'FR', city: 'Atlas', subcity } }),
    )
    const files = await Promise.all(venues.map((venue) => createVenueFile(path.join(dir, 'locations'), venue)))
    const saved = await PlaceStore.build(dir)
    assert({
      given: 'two concurrent saves to the same city and category',
      should: 'keep both records with unique filenames and preserve the neighborhoods in their metadata',
      actual: [
        saved.placePaths.sort(),
        await Promise.all(
          files.map(async ({ file }) => PlaceDocument.fromMarkdown(await readFile(file, 'utf8')).location?.subcity),
        ),
      ],
      expected: [
        ['places/FR/Atlas/eat/Sample-Cafe', 'places/FR/Atlas/eat/Sample-Cafe-2'],
        ['East End', 'West End'],
      ],
    })
  })
})

test('a neighborhood day counts toward its city even when the neighborhood has no saved record', () => {
  const city = 'places/GB/England/London'
  const ref = dayPath({
    country: 'United Kingdom',
    country_code: 'GB',
    region: 'England',
    city: 'London',
    subcity: 'Sample Square',
    address: '',
  })
  assert({
    given: 'a day in a named London neighborhood',
    should: 'match the city and only that neighborhood',
    actual: [city, `${city}/Sample-Square`, `${city}/West-End`].map((place) =>
      isLocatedIn(PlaceStore.empty(), ref, [place]),
    ),
    expected: [true, true, false],
  })
})

test('the federal district is a single city segment in days, venues and saved geography', async () => {
  await notebook({}, async (dir, store) => {
    const region = { code: 'DC', name: 'Sample District' }
    const city = { country: 'US', region: region.code, city: 'Atlas' }
    const address = { ...city, country_code: city.country, country: 'United States', subcity: '', address: '' }
    const ref = dayPath(address)
    const venue = PlaceDocument.create({ name: 'Sample Cafe', type: 'eat', location: { ...city, subcity: 'East End' } })
    const parsed = parsePlacePath(venue.toPath())
    const before = describePlace(store, ref)
    const saved = await ensureGeography(
      store,
      dir,
      { kind: 'city', name: city.city, country: city.country, region },
      TODAY,
    )
    const doc = store.findByPlacePath(saved.ref)!.value
    const manual = await ensureCityIn(store, dir, city.city, doc.parent!, TODAY)
    assert({
      given: 'a federal district, a neighborhood and a venue',
      should: 'use one city slug across entry points and keep the district parent for searches',
      actual: [
        ref,
        saved.ref,
        manual,
        placeCreationPath(doc),
        venue.toFilePath(),
        placeCreationPath(venue),
        parsed,
        toDisplayString(parsed),
        before,
        describePlace(store, ref),
        isLocatedIn(store, ref, [doc.parent!]),
      ],
      expected: [
        'places/US/Atlas-DC',
        'places/US/Atlas-DC',
        { ref: 'places/US/Atlas-DC', created: [] },
        'US/Atlas-DC',
        'US/Atlas-DC/eat/Sample-Cafe',
        'US/Atlas-DC/eat/Sample-Cafe',
        { country: 'US', city: 'Atlas-DC', type: 'eat', slug: 'Sample-Cafe' },
        'Atlas, DC',
        'Atlas, DC, USA',
        'Atlas, DC, USA',
        true,
      ],
    })
    assert({
      given: 'a city with the same name in another state, an already qualified name and an Irish county',
      should: 'apply the district suffix only once and follow the shared hierarchy elsewhere',
      actual: [
        dayPath({ ...address, region: 'VT' }),
        dayPath({ ...address, city: 'Atlas, D.C.' }),
        dayPath({ ...address, country_code: 'IE', region: 'Example County' }),
      ],
      expected: ['places/US/VT/Atlas', ref, 'places/IE/Atlas'],
    })
  })
})

const VERMONT = {
  'US.md': 'name: United States\nkind: country\nref: places/US\nlocation:\n  country: US',
  'US/VT.md':
    'name: Vermont\nkind: region\nref: places/US/VT\nparent: places/US\nlocation:\n  country: US\n  region: VT',
  'US/VT/Burlington.md':
    'name: Burlington\nkind: city\nref: places/US/VT/Burlington\nparent: places/US/VT\nlocation:\n  country: US\n  region: VT\n  city: Burlington',
  'US/VT/Burlington/drink/Sample-Cafe.md': 'name: Sample Cafe\ntype: drink',
  'US/VT/Old.md': 'name: Old Region\nkind: region\nref: places/US/VT/Old\narchived: true',
}

test('locations list saved geography and every country, described, and match text people write', async () => {
  await notebook(VERMONT, async (dir, store) => {
    const choices = locationChoices(store)
    const burlington = choices.find((choice) => choice.ref === 'places/US/VT/Burlington')
    assert({
      given: 'saved geography, a venue, an archived region and countries with no record',
      should: 'offer the geography and countries, described, never the venue or the archived place',
      actual: {
        burlington,
        venue: choices.some((choice) => choice.name === 'Sample Cafe'),
        archived: choices.some((choice) => choice.name === 'Old Region'),
        sweden: choices.find((choice) => choice.ref === 'places/SE'),
      },
      expected: {
        burlington: {
          ref: 'places/US/VT/Burlington',
          label: 'Burlington, VT, USA',
          name: 'Burlington',
          aliases: [],
          kind: 'city',
        },
        venue: false,
        archived: false,
        sweden: {
          ref: 'places/SE',
          label: 'Sweden',
          name: 'Sweden',
          aliases: ['SE'],
          kind: 'country',
          needsCreation: true,
        },
      },
    })
    const match = (text: string) => matchLocation(store, text)?.ref
    assert({
      given: 'a description, a state written out, a country, a place link, and text naming no saved place',
      should: 'name the one saved place or country each means, and nothing for the rest',
      actual: [
        match('Burlington, VT, USA'),
        match('Burlington, Vermont, United States'),
        match('burlington'),
        match('Sweden'),
        match('places/us/vt/burlington'),
        match('Winooski, VT, USA'),
        match('Burlington, NH, USA'),
        match('Sample Cafe'),
      ],
      expected: [
        'places/US/VT/Burlington',
        'places/US/VT/Burlington',
        'places/US/VT/Burlington',
        'places/SE',
        'places/US/VT/Burlington',
        undefined,
        undefined,
        undefined,
      ],
    })
    assert({
      given: 'listing and matching, a country with no record among them',
      should: 'never write a file',
      actual: await readdir(dir),
      expected: [],
    })
  })
})

const found = (input: Partial<FoundGeography>): FoundGeography => ({
  kind: 'city',
  name: 'Winooski',
  country: 'US',
  region: { code: 'VT', name: 'Vermont' },
  coordinates: { latitude: 44.49, longitude: -73.19 },
  googlePlaceId: 'sample_city_id',
  googleMapsUrl: 'https://maps.google.com/?cid=1',
  ...input,
})

test('a place found on Google Maps is saved inside its state and country, reusing what exists', async () => {
  await notebook({}, async (dir, store) => {
    const first = await ensureGeography(store, dir, found({}), TODAY)
    const relative = (file: string) => path.relative(path.join(dir, 'locations'), file)
    const city = await readFile(path.join(dir, 'locations/US/VT/Winooski.md'), 'utf8')
    assert({
      given: 'a US city in an empty notebook',
      should: 'save the country, the state and the city, outermost first, with Google details only on the city',
      actual: {
        ref: first.ref,
        created: first.created.map(relative),
        city: PlaceDocument.fromMarkdown(city).yaml,
        state: PlaceDocument.fromMarkdown(await readFile(path.join(dir, 'locations/US/VT.md'), 'utf8')).yaml,
      },
      expected: {
        ref: 'places/US/VT/Winooski',
        created: ['US.md', 'US/VT.md', 'US/VT/Winooski.md'],
        city: {
          name: 'Winooski',
          kind: 'city',
          ref: 'places/US/VT/Winooski',
          parent: 'places/US/VT',
          location: { country: 'US', region: 'VT', city: 'Winooski', latitude: 44.49, longitude: -73.19 },
          googleMapsUrl: 'https://maps.google.com/?cid=1',
          googlePlaceId: 'sample_city_id',
          created: TODAY,
          updated: TODAY,
        },
        state: {
          name: 'Vermont',
          kind: 'region',
          ref: 'places/US/VT',
          parent: 'places/US',
          location: { country: 'US', region: 'VT' },
          created: TODAY,
          updated: TODAY,
        },
      },
    })
    const again = await ensureGeography(store, dir, found({}), TODAY)
    const neighbor = await ensureGeography(
      store,
      dir,
      found({ name: 'Mill Flats', kind: 'neighborhood', city: 'Winooski', googlePlaceId: 'sample_neighborhood' }),
      TODAY,
    )
    assert({
      given: 'the same city again, then a neighborhood in it',
      should: 'reuse every saved record and save only the neighborhood',
      actual: [again, { ...neighbor, created: neighbor.created.map(relative) }],
      expected: [
        { ref: 'places/US/VT/Winooski', created: [] },
        { ref: 'places/US/VT/Winooski/Mill-Flats', created: ['US/VT/Winooski/Mill-Flats.md'] },
      ],
    })
    const country = await ensureGeography(store, dir, found({ kind: 'country', name: 'France', country: 'FR' }), TODAY)
    const paris = await ensureGeography(
      store,
      dir,
      found({
        name: 'Paris',
        country: 'FR',
        region: { code: 'IDF', name: 'Île-de-France' },
        googlePlaceId: 'sample_paris',
      }),
      TODAY,
    )
    assert({
      given: 'a country, then a city in a country whose regions are not part of its places',
      should: 'save the city straight under its country',
      actual: [country.ref, paris.ref],
      expected: ['places/FR', 'places/FR/Paris'],
    })
  })
})

test('Google Maps names that match saved places reuse them; a namesake in another state does not', async () => {
  await notebook(
    {
      ...VERMONT,
      'US/NH.md':
        'name: New Hampshire\nkind: region\nref: places/US/NH\nparent: places/US\nlocation:\n  country: US\n  region: NH',
      // Saved by hand without its state
      'US/Montpelier.md': 'name: Montpelier\nkind: city\nref: places/US/Montpelier\nparent: places/US',
    },
    async (dir, store) => {
      const ensure = (input: Partial<FoundGeography>) => ensureGeography(store, dir, found(input), TODAY)
      assert({
        given: 'a saved city, a city saved without its state, and a namesake of a saved city in another state',
        should: 'reuse the first two and save the namesake inside its own state',
        actual: [
          await ensure({ name: 'Burlington' }),
          await ensure({ name: 'Montpelier' }),
          await ensure({ name: 'Burlington', region: { code: 'NH', name: 'New Hampshire' } }),
        ],
        expected: [
          { ref: 'places/US/VT/Burlington', created: [] },
          { ref: 'places/US/Montpelier', created: [] },
          { ref: 'places/US/NH/Burlington', created: [path.join(dir, 'locations/US/NH/Burlington.md')] },
        ],
      })
      store.set(path.join(dir, 'locations/US/VT/Sample-Town.md'), '---\nname: Sample Cafe Two\ntype: drink\n---\n')
      let error = ''
      try {
        await ensure({ name: 'Sample Town' })
      } catch (failure) {
        error = (failure as Error).message
      }
      assert({
        given: 'a city whose reference another record already holds',
        should: 'refuse and say which reference, leaving the other record alone',
        actual: error,
        expected:
          'places/US/VT/Sample-Town already belongs to another saved place. Open it in Places to check it, then try again.',
      })
    },
  )
})

test('a city typed by hand is saved inside the country or state chosen for it', async () => {
  await notebook(VERMONT, async (dir, store) => {
    const inCountry = await ensureCityIn(store, dir, 'Harbor City', 'places/FR', TODAY)
    const inState = await ensureCityIn(store, dir, 'Winooski', 'places/US/VT', TODAY)
    const existing = await ensureCityIn(store, dir, 'burlington', 'places/US/VT', TODAY)
    const relative = (file: string) => path.relative(path.join(dir, 'locations'), file)
    assert({
      given: 'a city in a country with no record, one in a saved state, and one already saved',
      should: 'save the country once, file each city inside its place, and reuse the saved city',
      actual: [
        { ...inCountry, created: inCountry.created.map(relative) },
        { ...inState, created: inState.created.map(relative) },
        existing,
        PlaceDocument.fromMarkdown(await readFile(path.join(dir, 'locations/US/VT/Winooski.md'), 'utf8')).location
          ?.region,
      ],
      expected: [
        { ref: 'places/FR/Harbor-City', created: ['FR.md', 'FR/Harbor-City.md'] },
        { ref: 'places/US/VT/Winooski', created: ['US/VT/Winooski.md'] },
        { ref: 'places/US/VT/Burlington', created: [] },
        'VT',
      ],
    })
    let error = ''
    try {
      await ensureCityIn(store, dir, 'Nowhere', 'places/US/VT/Burlington/drink/Sample-Cafe', TODAY)
    } catch (failure) {
      error = (failure as Error).message
    }
    assert({
      given: 'a venue chosen as the place a city is in',
      should: 'refuse with what to choose instead',
      actual: error,
      expected: 'Choose the country, region, or area this city is in.',
    })
  })
})

test('a search for people in a place includes the places inside it, and every namesake', async () => {
  await notebook(
    {
      ...VERMONT,
      'US/VT/Burlington/Old-North-End.md':
        'name: Old North End\nkind: neighborhood\nref: places/US/VT/Burlington/Old-North-End\nparent: places/US/VT/Burlington',
      'US/NH.md': 'name: New Hampshire\nkind: region\nref: places/US/NH\nparent: places/US',
      'US/NH/Burlington.md': 'name: Burlington\nkind: city\nref: places/US/NH/Burlington\nparent: places/US/NH',
    },
    async (_dir, store) => {
      const inside = (location: string, place: string) => isLocatedIn(store, location, placesNamed(store, place))
      assert({
        given: 'people in a city, a neighborhood of it, its state, and a namesake city in another state',
        should: 'find each in every place containing it, and both namesakes for a bare name',
        actual: [
          inside('places/US/VT/Burlington/Old-North-End', 'Burlington, VT'),
          inside('places/US/VT/Burlington', 'Vermont'),
          inside('places/US/VT/Burlington', 'USA'),
          inside('places/US/NH/Burlington', 'Burlington'),
          inside('places/US/VT/Burlington', 'Burlington'),
          inside('places/US/NH/Burlington', 'Vermont'),
          inside('places/US/VT/Burlington', 'places/us/vt'),
          // A link to a place with no record still sits inside the places its path names
          inside('places/US/VT/Winooski', 'Vermont'),
          inside('Burlington, VT, USA', 'Vermont'),
          inside('places/US/VT/Burlington', 'Atlantis'),
        ],
        expected: [true, true, true, true, true, false, true, true, false, false],
      })
    },
  )
})

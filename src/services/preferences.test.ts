import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { db } from '../storage/db'
import { syncedSettingKeys, topicOfSetting } from '../storage/settingKeys'
import { SYNCED_SETTING_KEYS } from '../sync/protocol'
import { DEFAULT_PLATE_INVENTORY, validatePlateInventory } from '../domain/plates'
import { createChangeBus } from './changes'
import { ServiceError } from './errors'
import { createPreferenceService } from './preferences'
import type { ServiceDeps } from './deps'

// O5: createPreferenceService(deps) has exactly the six preference operations, each round-
// tripped over fake-indexeddb. O7/O8: a setter stamps its row with the fixed `now` and notifies
// one 'preferences' subscriber once; a failed write rejects with ServiceError 'storage-failed'
// and does not notify.

function deps(overrides: Partial<ServiceDeps> = {}): ServiceDeps {
  return { now: () => 1_700_000_000_000, bus: createChangeBus(), storageAvailable: true, ...overrides }
}

beforeEach(async () => {
  await db.open()
  await db.settings.clear()
})

afterEach(() => {
  vi.restoreAllMocks()
})

test('O5 createPreferenceService exposes exactly the preference operations', () => {
  const service = createPreferenceService(deps())

  expect(Object.keys(service).sort()).toEqual(
    [
      'answerProgression',
      'bodyLog',
      'bodyweightOverrides',
      'deloadWeek',
      'exerciseNote',
      'gymEquipment',
      'heightCm',
      'keepScreenOnDuringRest',
      'lastExportedAt',
      'plateInventory',
      'progression',
      'removeBodyEntry',
      'saveBodyEntry',
      'setBodyweight',
      'setDeloadWeek',
      'setExerciseNote',
      'setGymEquipment',
      'setHeightCm',
      'setKeepScreenOnDuringRest',
      'setPlateInventory',
      'setProgressionLevel',
      'setProgressionOverride',
      'setTrackEffort',
      'setVolumeBaseline',
      'setWeekStart',
      'setWeightStep',
      'trackEffort',
      'volumeBaseline',
      'weekStart',
      'weightStep',
      'weightSteps',
    ].sort(),
  )
})

test('O5 gymEquipment resolves null when nothing has been saved', async () => {
  const service = createPreferenceService(deps())

  expect(await service.gymEquipment()).toBeNull()
})

test('O5 setGymEquipment then gymEquipment returns the newly saved list', async () => {
  const service = createPreferenceService(deps())

  await service.setGymEquipment(['barbell', 'bench'])

  expect(await service.gymEquipment()).toEqual(['barbell', 'bench'])
})

test('O5 weightStep resolves null for an exercise with no saved step', async () => {
  const service = createPreferenceService(deps())

  expect(await service.weightStep('deadlift')).toBeNull()
})

test('O5 setWeightStep then weightStep returns the newly saved step, leaving other exercises null', async () => {
  const service = createPreferenceService(deps())

  await service.setWeightStep('deadlift', 2.5)

  expect(await service.weightStep('deadlift')).toBe(2.5)
  expect(await service.weightStep('back-squat')).toBeNull()
})

test('V1-16 weightSteps lists every stored step by Exercise id, {} when none is stored', async () => {
  const service = createPreferenceService(deps())

  expect(await service.weightSteps()).toEqual({})
  await service.setWeightStep('deadlift', 2.5)
  await service.setWeightStep('back-squat', 5)

  expect(await service.weightSteps()).toEqual({ deadlift: 2.5, 'back-squat': 5 })
})

test('O10 exerciseNote resolves null for an Exercise with no saved note', async () => {
  const service = createPreferenceService(deps())

  expect(await service.exerciseNote('deadlift')).toBeNull()
})

test('O10 setExerciseNote then exerciseNote returns the note, keyed by the id, leaving other Exercises null', async () => {
  const service = createPreferenceService(deps())

  await service.setExerciseNote('deadlift', 'belt on, chalk')

  expect(await service.exerciseNote('deadlift')).toBe('belt on, chalk')
  expect(await service.exerciseNote('romanian-deadlift')).toBeNull()
  expect((await db.settings.get('exerciseNotes'))?.value).toEqual({ deadlift: 'belt on, chalk' })
})

test('O10 setting a note for a second Exercise keeps the first Exercise note', async () => {
  const service = createPreferenceService(deps())

  await service.setExerciseNote('deadlift', 'belt on')
  await service.setExerciseNote('back-squat', 'high bar')

  expect(await service.exerciseNote('deadlift')).toBe('belt on')
  expect(await service.exerciseNote('back-squat')).toBe('high bar')
})

test.each(['', '   ', ' \n\t '])('O10 an empty or whitespace-only note %j removes the Exercise key', async (text) => {
  const service = createPreferenceService(deps())
  await service.setExerciseNote('deadlift', 'belt on')
  await service.setExerciseNote('back-squat', 'high bar')

  await service.setExerciseNote('deadlift', text)

  expect(await service.exerciseNote('deadlift')).toBeNull()
  expect((await db.settings.get('exerciseNotes'))?.value).toEqual({ 'back-squat': 'high bar' })
})

test('O10 a note longer than 500 characters is stored as its first 500', async () => {
  const service = createPreferenceService(deps())

  await service.setExerciseNote('deadlift', 'a'.repeat(400) + 'b'.repeat(200))

  expect(await service.exerciseNote('deadlift')).toBe('a'.repeat(400) + 'b'.repeat(100))
})

test('O10 a note of exactly 500 characters is kept whole', async () => {
  const service = createPreferenceService(deps())

  await service.setExerciseNote('deadlift', 'c'.repeat(500))

  expect(await service.exerciseNote('deadlift')).toBe('c'.repeat(500))
})

test('O10 setExerciseNote stamps the exerciseNotes row with now and notifies the preferences topic once', async () => {
  const bus = createChangeBus()
  const listener = vi.fn()
  bus.subscribe('preferences', listener)
  const service = createPreferenceService(deps({ bus }))

  await service.setExerciseNote('deadlift', 'belt on')

  expect(await db.settings.get('exerciseNotes')).toEqual({
    key: 'exerciseNotes',
    value: { deadlift: 'belt on' },
    updatedAt: 1_700_000_000_000,
  })
  expect(listener).toHaveBeenCalledTimes(1)
})

test('O5 volumeBaseline defaults to the last-session baseline when nothing has been saved', async () => {
  const service = createPreferenceService(deps())

  expect(await service.volumeBaseline()).toEqual({ period: 'last' })
})

test('O5 setVolumeBaseline then volumeBaseline returns the newly saved baseline', async () => {
  const service = createPreferenceService(deps())

  await service.setVolumeBaseline({ period: '1m', aggregate: 'avg' })

  expect(await service.volumeBaseline()).toEqual({ period: '1m', aggregate: 'avg' })
})

test('O5 lastExportedAt resolves null when nothing has ever been exported', async () => {
  const service = createPreferenceService(deps())

  expect(await service.lastExportedAt()).toBeNull()
})

test('O5 lastExportedAt resolves the row backup.export stamped, with no setter of its own on the service', async () => {
  await db.settings.put({ key: 'lastExportedAt', value: 1_690_000_000_000 })
  const service = createPreferenceService(deps())

  expect(await service.lastExportedAt()).toBe(1_690_000_000_000)
  expect((service as Record<string, unknown>).setLastExportedAt).toBeUndefined()
})

test('O7 setGymEquipment stamps the row with the fixed now and notifies a preferences subscriber exactly once', async () => {
  const bus = createChangeBus()
  const subscriber = vi.fn()
  bus.subscribe('preferences', subscriber)
  const service = createPreferenceService(deps({ bus }))

  await service.setGymEquipment(['barbell'])

  const row = await db.settings.get('gymEquipment')
  expect(row?.updatedAt).toBe(1_700_000_000_000)
  expect(subscriber).toHaveBeenCalledTimes(1)
})

test('O7 setWeightStep stamps the row with the fixed now and notifies a preferences subscriber exactly once', async () => {
  const bus = createChangeBus()
  const subscriber = vi.fn()
  bus.subscribe('preferences', subscriber)
  const service = createPreferenceService(deps({ bus }))

  await service.setWeightStep('deadlift', 5)

  const row = await db.settings.get('weightSteps')
  expect(row?.updatedAt).toBe(1_700_000_000_000)
  expect(subscriber).toHaveBeenCalledTimes(1)
})

test('O7 setVolumeBaseline stamps the row with the fixed now and notifies a preferences subscriber exactly once', async () => {
  const bus = createChangeBus()
  const subscriber = vi.fn()
  bus.subscribe('preferences', subscriber)
  const service = createPreferenceService(deps({ bus }))

  await service.setVolumeBaseline({ period: 'last' })

  const row = await db.settings.get('volumeBaseline')
  expect(row?.updatedAt).toBe(1_700_000_000_000)
  expect(subscriber).toHaveBeenCalledTimes(1)
})

test('O8 a failed setGymEquipment write rejects with ServiceError storage-failed and does not notify a preferences subscriber', async () => {
  vi.spyOn(db.settings, 'put').mockRejectedValueOnce(new Error('disk full'))
  const bus = createChangeBus()
  const subscriber = vi.fn()
  bus.subscribe('preferences', subscriber)
  const service = createPreferenceService(deps({ bus }))

  const rejection = service.setGymEquipment(['barbell'])

  await expect(rejection).rejects.toBeInstanceOf(ServiceError)
  await expect(rejection).rejects.toMatchObject({ code: 'storage-failed' })
  expect(subscriber).not.toHaveBeenCalled()
})

// --- E14-T10: Track effort ---------------------------------------------------------------------

test('O9 trackEffort resolves false when nothing has been saved', async () => {
  const service = createPreferenceService(deps())

  expect(await service.trackEffort()).toBe(false)
})

test('O9 setTrackEffort true then trackEffort resolves true, and setTrackEffort false turns it off again', async () => {
  const service = createPreferenceService(deps())

  await service.setTrackEffort(true)
  expect(await service.trackEffort()).toBe(true)

  await service.setTrackEffort(false)
  expect(await service.trackEffort()).toBe(false)
})

test('O9 setTrackEffort stores a boolean under effortTracking, stamped with now, and notifies preferences once', async () => {
  const bus = createChangeBus()
  const subscriber = vi.fn()
  bus.subscribe('preferences', subscriber)
  const service = createPreferenceService(deps({ bus }))

  await service.setTrackEffort(true)

  const row = await db.settings.get('effortTracking')
  expect(row?.value).toBe(true)
  expect(row?.updatedAt).toBe(1_700_000_000_000)
  expect(subscriber).toHaveBeenCalledTimes(1)
})

test('O9 a failed setTrackEffort write rejects with ServiceError storage-failed and does not notify', async () => {
  vi.spyOn(db.settings, 'put').mockRejectedValueOnce(new Error('disk full'))
  const bus = createChangeBus()
  const subscriber = vi.fn()
  bus.subscribe('preferences', subscriber)
  const service = createPreferenceService(deps({ bus }))

  await expect(service.setTrackEffort(true)).rejects.toMatchObject({ code: 'storage-failed' })
  expect(subscriber).not.toHaveBeenCalled()
})

test('O9 effortTracking is a synced setting on the preferences topic', () => {
  expect(syncedSettingKeys()).toContain('effortTracking')
  expect(topicOfSetting('effortTracking')).toBe('preferences')
  expect([...SYNCED_SETTING_KEYS] as string[]).toContain('effortTracking')
})

// --- E15-T3 O4: the Plate inventory ---

const rack = {
  barKg: 15,
  plates: [
    { kg: 5, pairs: 2 },
    { kg: 20, pairs: 3 },
  ],
}
const rackHeaviestFirst = {
  barKg: 15,
  plates: [
    { kg: 20, pairs: 3 },
    { kg: 5, pairs: 2 },
  ],
}

test('O4 plateInventory answers the default inventory when nothing is stored', async () => {
  expect(await createPreferenceService(deps()).plateInventory()).toEqual(DEFAULT_PLATE_INVENTORY)
})

test('O4 setPlateInventory then plateInventory answers it with plates heaviest first', async () => {
  const service = createPreferenceService(deps())

  await service.setPlateInventory(rack)

  expect(await service.plateInventory()).toEqual(rackHeaviestFirst)
})

test('O4 setPlateInventory writes one plateInventory row stamped with now and notifies the preferences topic once', async () => {
  const bus = createChangeBus()
  const listener = vi.fn()
  bus.subscribe('preferences', listener)
  const service = createPreferenceService(deps({ bus }))

  await service.setPlateInventory(rack)

  expect(await db.settings.get('plateInventory')).toEqual({
    key: 'plateInventory',
    value: rackHeaviestFirst,
    updatedAt: 1_700_000_000_000,
  })
  expect(listener).toHaveBeenCalledTimes(1)
})

test('O4 setPlateInventory rejects an invalid inventory with a message, storing nothing and notifying no one', async () => {
  const bus = createChangeBus()
  const listener = vi.fn()
  bus.subscribe('preferences', listener)
  const service = createPreferenceService(deps({ bus }))
  const duplicate = {
    barKg: 20,
    plates: [
      { kg: 5, pairs: 1 },
      { kg: 5, pairs: 2 },
    ],
  }

  await expect(service.setPlateInventory({ barKg: 60, plates: [] })).rejects.toThrow(/\S/)
  await expect(service.setPlateInventory(duplicate)).rejects.toThrow(/\S/)

  expect(await db.settings.get('plateInventory')).toBeUndefined()
  expect(listener).not.toHaveBeenCalled()
  // The rejection is the validation's, not a broken service: a valid inventory still goes in.
  await service.setPlateInventory(rack)
  expect(listener).toHaveBeenCalledTimes(1)
})

test('O4 the rejection message is the one validatePlateInventory gives', async () => {
  const bad = { barKg: 60, plates: [] }
  const verdict = validatePlateInventory(bad)
  const service = createPreferenceService(deps())

  expect(verdict.ok).toBe(false)
  await expect(service.setPlateInventory(bad)).rejects.toThrow(verdict.ok ? 'unreachable' : verdict.error)
})

test('O4 plateInventory answers the default when the stored value is not a valid inventory', async () => {
  await db.settings.put({ key: 'plateInventory', value: { barKg: 99, plates: [] }, updatedAt: 1 })

  expect(await createPreferenceService(deps()).plateInventory()).toEqual(DEFAULT_PLATE_INVENTORY)
})

// --- E16-T1 O2: Bodyweight overrides ---

test('E16-T1 O2 bodyweightOverrides answers {} when nothing is stored', async () => {
  expect(await createPreferenceService(deps()).bodyweightOverrides()).toEqual({})
})

test('E16-T1 O2 setBodyweight then bodyweightOverrides answers the override for that Exercise', async () => {
  const service = createPreferenceService(deps())

  await service.setBodyweight('bench-press', true, false)

  expect(await service.bodyweightOverrides()).toEqual({ 'bench-press': true })
})

test('E16-T1 O2 setBodyweight keeps the overrides stored for other Exercises', async () => {
  const service = createPreferenceService(deps())

  await service.setBodyweight('bench-press', true, false)
  await service.setBodyweight('pull-ups', false, true)

  expect(await service.bodyweightOverrides()).toEqual({ 'bench-press': true, 'pull-ups': false })
})

test('E16-T1 O2 setBodyweight writes one bodyweightOverrides row stamped with now and notifies the preferences topic once', async () => {
  const bus = createChangeBus()
  const listener = vi.fn()
  bus.subscribe('preferences', listener)
  const service = createPreferenceService(deps({ bus }))

  await service.setBodyweight('pull-ups', false, true)

  expect(await db.settings.get('bodyweightOverrides')).toEqual({
    key: 'bodyweightOverrides',
    value: { 'pull-ups': false },
    updatedAt: 1_700_000_000_000,
  })
  expect(listener).toHaveBeenCalledTimes(1)
})

test('E16-T1 O2 setBodyweight back to the default removes that Exercise override, keeping the others', async () => {
  const service = createPreferenceService(deps())
  await service.setBodyweight('bench-press', true, false)
  await service.setBodyweight('pull-ups', false, true)

  await service.setBodyweight('bench-press', false, false)

  expect(await service.bodyweightOverrides()).toEqual({ 'pull-ups': false })
  expect((await db.settings.get('bodyweightOverrides'))?.value).toEqual({ 'pull-ups': false })
})

test('E16-T1 O2 setBodyweight to the default stores no override when none was stored', async () => {
  const service = createPreferenceService(deps())

  await service.setBodyweight('pull-ups', true, true)

  expect(await service.bodyweightOverrides()).toEqual({})
})

test('E16-T1 O2 a failed setBodyweight write rejects with ServiceError storage-failed and does not notify', async () => {
  vi.spyOn(db.settings, 'put').mockRejectedValueOnce(new Error('disk full'))
  const bus = createChangeBus()
  const listener = vi.fn()
  bus.subscribe('preferences', listener)
  const service = createPreferenceService(deps({ bus }))

  await expect(service.setBodyweight('bench-press', true, false)).rejects.toMatchObject({
    code: 'storage-failed',
  })
  expect(listener).not.toHaveBeenCalled()
})

test.each([
  ['an array', [true, false]],
  ['a string', 'bench-press'],
  ['a number', 1],
  ['a boolean', true],
  ['null', null],
])('E16-T1 O2 bodyweightOverrides answers {} when the stored value is %s', async (_label, value) => {
  await db.settings.put({ key: 'bodyweightOverrides', value, updatedAt: 1 })

  expect(await createPreferenceService(deps()).bodyweightOverrides()).toEqual({})
})

test('E16-T1 O2 bodyweightOverrides never answers an entry whose value is not a boolean', async () => {
  await db.settings.put({
    key: 'bodyweightOverrides',
    value: { 'bench-press': 'yes', squat: 1, 'pull-ups': null },
    updatedAt: 1,
  })

  const overrides = await createPreferenceService(deps()).bodyweightOverrides()

  expect(Object.values(overrides).every((value) => typeof value === 'boolean')).toBe(true)
  expect(overrides).toEqual({})
})

test('E16-T1 O3 bodyweightOverrides is a synced setting on the preferences topic', () => {
  expect(syncedSettingKeys()).toContain('bodyweightOverrides')
  expect(topicOfSetting('bodyweightOverrides')).toBe('preferences')
  expect([...SYNCED_SETTING_KEYS] as string[]).toContain('bodyweightOverrides')
})

// --- E19-T1 O3: week start and keep-screen-on ---

test('E19-T1 O3 weekStart answers 1 (Monday) when nothing is stored', async () => {
  expect(await createPreferenceService(deps()).weekStart()).toBe(1)
})

test('E19-T1 O3 setWeekStart then weekStart answers it, Sunday (0) included', async () => {
  const service = createPreferenceService(deps())

  await service.setWeekStart(6)
  expect(await service.weekStart()).toBe(6)
  await service.setWeekStart(0)
  expect(await service.weekStart()).toBe(0)
})

test('E19-T1 O3 setWeekStart writes one weekStart row stamped with now and notifies the preferences topic once', async () => {
  const bus = createChangeBus()
  const listener = vi.fn()
  bus.subscribe('preferences', listener)

  await createPreferenceService(deps({ bus })).setWeekStart(6)

  expect(await db.settings.get('weekStart')).toEqual({ key: 'weekStart', value: 6, updatedAt: 1_700_000_000_000 })
  expect(listener).toHaveBeenCalledTimes(1)
})

test.each([
  ['7', 7],
  ['-1', -1],
  ['a fraction', 2.5],
  ['a string', '3'],
  ['null', null],
])('E19-T1 O3 weekStart answers 1 for a stored value that is %s', async (_n, value) => {
  await db.settings.put({ key: 'weekStart', value, updatedAt: 1 })
  expect(await createPreferenceService(deps()).weekStart()).toBe(1)
})

test('E19-T1 O3 keepScreenOnDuringRest answers true when nothing is stored', async () => {
  expect(await createPreferenceService(deps()).keepScreenOnDuringRest()).toBe(true)
})

test('E19-T1 O3 setKeepScreenOnDuringRest then keepScreenOnDuringRest answers it, off included', async () => {
  const service = createPreferenceService(deps())

  await service.setKeepScreenOnDuringRest(false)
  expect(await service.keepScreenOnDuringRest()).toBe(false)
  await service.setKeepScreenOnDuringRest(true)
  expect(await service.keepScreenOnDuringRest()).toBe(true)
})

test('E19-T1 O3 setKeepScreenOnDuringRest writes one keepScreenOnDuringRest row stamped with now and notifies the preferences topic once', async () => {
  const bus = createChangeBus()
  const listener = vi.fn()
  bus.subscribe('preferences', listener)

  await createPreferenceService(deps({ bus })).setKeepScreenOnDuringRest(false)

  expect(await db.settings.get('keepScreenOnDuringRest')).toEqual({
    key: 'keepScreenOnDuringRest',
    value: false,
    updatedAt: 1_700_000_000_000,
  })
  expect(listener).toHaveBeenCalledTimes(1)
})

test('E21-T4 O12 deloadWeek answers null when nothing is stored', async () => {
  expect(await createPreferenceService(deps()).deloadWeek()).toBeNull()
})

test('E21-T4 O12 setDeloadWeek then deloadWeek answers it, and setDeloadWeek(null) clears it', async () => {
  const service = createPreferenceService(deps())

  await service.setDeloadWeek(1_700_000_000_000)
  expect(await service.deloadWeek()).toBe(1_700_000_000_000)
  await service.setDeloadWeek(null)
  expect(await service.deloadWeek()).toBeNull()
  expect(await db.settings.get('deloadWeek')).toBeUndefined()
})

test('E21-T4 O12 setDeloadWeek writes one deloadWeek row stamped with now and notifies the preferences topic once', async () => {
  const bus = createChangeBus()
  const listener = vi.fn()
  bus.subscribe('preferences', listener)

  await createPreferenceService(deps({ bus })).setDeloadWeek(1_800_000_000_000)

  expect(await db.settings.get('deloadWeek')).toEqual({
    key: 'deloadWeek',
    value: 1_800_000_000_000,
    updatedAt: 1_700_000_000_000,
  })
  expect(listener).toHaveBeenCalledTimes(1)
})

test('E21-T4 O12 setDeloadWeek(null) notifies the preferences topic once', async () => {
  await db.settings.put({ key: 'deloadWeek', value: 1_800_000_000_000, updatedAt: 1 })
  const bus = createChangeBus()
  const listener = vi.fn()
  bus.subscribe('preferences', listener)

  await createPreferenceService(deps({ bus })).setDeloadWeek(null)

  expect(listener).toHaveBeenCalledTimes(1)
})

test.each([
  ['a string', '1700000000000'],
  ['NaN', Number.NaN],
  ['Infinity', Number.POSITIVE_INFINITY],
  ['an object', {}],
])('E21-T4 O12 deloadWeek answers null for a stored value that is %s', async (_n, value) => {
  await db.settings.put({ key: 'deloadWeek', value, updatedAt: 1 })
  expect(await createPreferenceService(deps()).deloadWeek()).toBeNull()
})

// --- E22-T2 O6: the body log ---

const W1 = { day: '2023-10-01', weightKg: 80 }
const W2 = { day: '2023-10-15', weightKg: 78.5 }

test('E22-T2 O6 bodyLog answers [] when nothing is stored', async () => {
  expect(await createPreferenceService(deps()).bodyLog()).toEqual([])
})

test('E22-T2 O6 bodyLog reads a stored row through validateBodyLog', async () => {
  await db.settings.put({
    key: 'bodyLog',
    value: [W2, { day: 'bad', weightKg: 80 }, W1],
    updatedAt: 1,
  })

  expect(await createPreferenceService(deps()).bodyLog()).toEqual([W1, W2])
})

test('E22-T2 O6 saveBodyEntry writes one bodyLog row of the upserted log stamped with now and notifies preferences once', async () => {
  await db.settings.put({ key: 'bodyLog', value: [W2], updatedAt: 1 })
  const bus = createChangeBus()
  const listener = vi.fn()
  bus.subscribe('preferences', listener)
  const service = createPreferenceService(deps({ bus }))

  await service.saveBodyEntry(W1)

  expect(await db.settings.get('bodyLog')).toEqual({
    key: 'bodyLog',
    value: [W1, W2],
    updatedAt: 1_700_000_000_000,
  })
  expect(listener).toHaveBeenCalledTimes(1)
})

test('E22-T2 O6 saveBodyEntry replaces the entry already on that day', async () => {
  const service = createPreferenceService(deps())
  await service.saveBodyEntry(W1)

  await service.saveBodyEntry({ day: '2023-10-01', weightKg: 79 })

  expect(await service.bodyLog()).toEqual([{ day: '2023-10-01', weightKg: 79 }])
})

test.each([
  ['a weight out of range', { day: '2023-10-01', weightKg: 5 }],
  ['a bad day', { day: '2023-13-40', weightKg: 80 }],
  ['a day after today', { day: '2999-01-01', weightKg: 80 }],
  ['no measurement', { day: '2023-10-01' }],
])('E22-T2 O6 saveBodyEntry refuses %s with a ServiceError, storing nothing and notifying no one', async (_n, entry) => {
  const bus = createChangeBus()
  const listener = vi.fn()
  bus.subscribe('preferences', listener)
  const service = createPreferenceService(deps({ bus }))

  await expect(service.saveBodyEntry(entry)).rejects.toBeInstanceOf(ServiceError)

  expect(await db.settings.get('bodyLog')).toBeUndefined()
  expect(listener).not.toHaveBeenCalled()
})

test('E22-T2 O6 removeBodyEntry writes the log without that day and notifies preferences once', async () => {
  await db.settings.put({ key: 'bodyLog', value: [W1, W2], updatedAt: 1 })
  const bus = createChangeBus()
  const listener = vi.fn()
  bus.subscribe('preferences', listener)
  const service = createPreferenceService(deps({ bus }))

  await service.removeBodyEntry('2023-10-01')

  expect(await db.settings.get('bodyLog')).toEqual({
    key: 'bodyLog',
    value: [W2],
    updatedAt: 1_700_000_000_000,
  })
  expect(listener).toHaveBeenCalledTimes(1)
})

// --- User-chosen progression: the global level, the overrides and the count state ---

const T0 = 1_700_000_000_000

function progressionHarness() {
  const clock = { now: T0 }
  const bus = createChangeBus()
  const listener = vi.fn()
  bus.subscribe('preferences', listener)
  const service = createPreferenceService(deps({ now: () => clock.now, bus }))
  return { service, clock, listener }
}

test('B1 a user who never chose a level reads Medium, with no overrides', async () => {
  const progression = await createPreferenceService(deps()).progression()

  expect(progression.level).toBe('medium')
  expect(progression.overrides).toEqual({})
})

test('B1 setProgressionLevel stores the global level, read back by a fresh service', async () => {
  await createPreferenceService(deps()).setProgressionLevel('hard')

  expect((await createPreferenceService(deps()).progression()).level).toBe('hard')
})

test('B1 a stored level that is not a level reads as Medium', async () => {
  await db.settings.put({ key: 'progressionLevel', value: 'extreme', updatedAt: 1 })

  expect((await createPreferenceService(deps()).progression()).level).toBe('medium')
})

test('B2 setProgressionOverride stores one level per exercise; Use global removes it', async () => {
  const service = createPreferenceService(deps())
  await service.setProgressionOverride('squat', 'hard')
  await service.setProgressionOverride('bench-press', 'light')
  expect((await service.progression()).overrides).toEqual({ squat: 'hard', 'bench-press': 'light' })

  await service.setProgressionOverride('bench-press', 'global')

  expect((await service.progression()).overrides).toEqual({ squat: 'hard' })
})

test('B2 stored override entries that are not levels are dropped', async () => {
  await db.settings.put({ key: 'progressionOverrides', value: { squat: 'hard', row: 'brutal', curl: 3 }, updatedAt: 1 })

  expect((await createPreferenceService(deps()).progression()).overrides).toEqual({ squat: 'hard' })
})

test('B13 the first read starts counting now, and later reads keep that start', async () => {
  const { service, clock } = progressionHarness()

  expect((await service.progression()).state).toEqual({ baseline: T0, since: {}, raises: {} })
  clock.now = T0 + 99_000
  expect((await service.progression()).state.baseline).toBe(T0)
})

test('B13 a malformed stored count state is replaced by one starting now', async () => {
  await db.settings.put({ key: 'progressionState', value: { baseline: 'x' }, updatedAt: 1 })

  expect((await createPreferenceService(deps()).progression()).state).toEqual({ baseline: 1_700_000_000_000, since: {}, raises: {} })
})

test('B4 B7 dismissing restarts the exercise count at now and raises nothing', async () => {
  const { service, clock } = progressionHarness()
  await service.progression()
  clock.now = T0 + 5_000

  await service.answerProgression('bench-press', 'dismiss', 's1')

  expect((await service.progression()).state).toEqual({ baseline: T0, since: { 'bench-press': T0 + 5_000 }, raises: {} })
})

test('B5 "more weight" restarts the count and records the Session the raise follows', async () => {
  const { service, clock } = progressionHarness()
  clock.now = T0 + 1

  await service.answerProgression('bench-press', 'weight', 'sess-9')

  const { state } = await service.progression()
  expect(state.since).toEqual({ 'bench-press': T0 + 1 })
  expect(state.raises).toEqual({ 'bench-press': 'sess-9' })
})

test('B6 B7 "more reps" or dismiss after "more weight" leaves no raise pending', async () => {
  const service = createPreferenceService(deps())
  await service.answerProgression('bench-press', 'weight', 'a')
  await service.answerProgression('bench-press', 'reps', 'b')
  expect((await service.progression()).state.raises).toEqual({})

  await service.answerProgression('bench-press', 'weight', 'c')
  await service.answerProgression('bench-press', 'dismiss', 'd')
  expect((await service.progression()).state.raises).toEqual({})
})

test('B10 answering Bench leaves Squat as it was', async () => {
  const { service, clock } = progressionHarness()
  await service.answerProgression('squat', 'weight', 'sq')
  clock.now = T0 + 7

  await service.answerProgression('bench-press', 'dismiss', 'bp')

  const { state } = await service.progression()
  expect(state.raises).toEqual({ squat: 'sq' })
  expect(state.since).toEqual({ squat: T0, 'bench-press': T0 + 7 })
})

test('B11 changing the global level or an override keeps every count', async () => {
  const service = createPreferenceService(deps())
  await service.answerProgression('bench-press', 'weight', 's1')
  const before = (await service.progression()).state

  await service.setProgressionLevel('light')
  await service.setProgressionOverride('bench-press', 'hard')
  await service.setProgressionOverride('bench-press', 'global')

  expect((await service.progression()).state).toEqual(before)
})

test('B1 B2 every progression write notifies one preferences subscriber once; the first read does not', async () => {
  const { service, listener } = progressionHarness()
  await service.progression()
  expect(listener).not.toHaveBeenCalled()

  await service.setProgressionLevel('light')
  expect(listener).toHaveBeenCalledTimes(1)
  await service.setProgressionOverride('squat', 'hard')
  expect(listener).toHaveBeenCalledTimes(2)
  await service.answerProgression('squat', 'dismiss', 's')
  expect(listener).toHaveBeenCalledTimes(3)
})

test('B1 B2 the level, the overrides and the count state are synced settings on the preferences topic', () => {
  for (const key of ['progressionLevel', 'progressionOverrides', 'progressionState'] as const) {
    expect(syncedSettingKeys()).toContain(key)
    expect(topicOfSetting(key)).toBe('preferences')
    expect([...SYNCED_SETTING_KEYS] as string[]).toContain(key)
  }
})

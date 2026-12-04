import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { db } from '../storage/db'
import { getBodyweightOverrides, setBodyweightOverrides, getPlateInventory, readRow } from '../storage/settingsStore'
import { DEFAULT_PLATE_INVENTORY } from '../domain/plates'
import { LAST_EXPORTED_AT_KEY, setActiveProgramId } from '../storage/settingsStore'
import { BACKUP_SCHEMA_VERSION, type BackupFile } from '../storage/backup'
import type { Session, SetEntry } from '../types'
import { createChangeBus } from './changes'
import { ServiceError } from './errors'
import { createBackupService, type PendingImport } from './backup'
import type { SyncResult } from '../sync/syncClient'
import type { Photo } from '../storage/photoStore'

// `fake-indexeddb/auto` is installed globally in src/test/setup.ts; see storage/backup.test.ts.
beforeEach(async () => {
  await db.open()
  await db.sessions.clear()
  await db.settings.clear()
})

afterEach(() => {
  vi.restoreAllMocks()
  delete (navigator as unknown as { share?: unknown }).share
  delete (navigator as unknown as { canShare?: unknown }).canShare
  delete (URL as unknown as { createObjectURL?: unknown }).createObjectURL
  delete (URL as unknown as { revokeObjectURL?: unknown }).revokeObjectURL
})

const SECOND = 1_000
const DAY = 24 * 60 * 60 * SECOND
const BASE = 1_700_000_000_000

function entry(
  exerciseId: string,
  setIndex: number,
  weightKg: number | null,
  reps: number,
  loggedAt: number,
): SetEntry {
  return { exerciseId, setIndex, weightKg, reps, loggedAt }
}

function sessionsFixture(count: number, prefix = 'session'): Session[] {
  return Array.from({ length: count }, (_unused, index) => {
    const startedAt = BASE - index * DAY
    return {
      id: `${prefix}-${index}`,
      programId: 'assaf-ab-2026',
      workoutId: 'workout-a',
      startedAt,
      finishedAt: startedAt + 3600 * SECOND,
      entries: [entry('lunges', 0, 20, 10, startedAt + 60 * SECOND)],
    }
  })
}

/** Installs `URL.createObjectURL`/anchor click capture, absent in jsdom, as backup.test.ts does. */
function installDownloadFallback(): { clickedAnchors: HTMLAnchorElement[] } {
  const clickedAnchors: HTMLAnchorElement[] = []
  Object.defineProperty(URL, 'createObjectURL', {
    value: vi.fn().mockReturnValue('blob:mock-url'),
    configurable: true,
    writable: true,
  })
  Object.defineProperty(URL, 'revokeObjectURL', { value: vi.fn(), configurable: true, writable: true })
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (
    this: HTMLAnchorElement,
  ) {
    clickedAnchors.push(this)
  })
  return { clickedAnchors }
}

function makeDeps(replaceRemote: () => Promise<SyncResult> = vi.fn().mockResolvedValue({
  status: 'ok',
  at: BASE,
  pushed: 0,
  pulled: 0,
})) {
  return {
    now: () => BASE,
    bus: createChangeBus(),
    storageAvailable: true,
    replaceRemote,
  }
}

// --- O5: exactly export, read and confirmImport ----------------------------------------------

test('O5 createBackupService exposes exactly export, read and confirmImport, each working', async () => {
  const service = createBackupService(makeDeps())

  expect(Object.keys(service).sort()).toEqual(['confirmImport', 'export', 'hasPhotos', 'read'])

  // The shape alone proves nothing if none of the three actually do their job -- exercise one.
  installDownloadFallback()
  await expect(service.export()).resolves.toBeUndefined()
})

// --- O5/O7: export builds the file as exportBackup does, shares it, and stamps lastExportedAt --

test('O5 export shares the file exportBackup would build and stamps lastExportedAt at now()', async () => {
  const sessions = sessionsFixture(3)
  await db.sessions.bulkPut(sessions)
  await setActiveProgramId('assaf-ab-2026')
  // What exportBackup built for this store, written out by hand (E11-T15 O15 deleted
  // storage/backup's exportBackup): every session, and every other setting at its default.
  const expected: BackupFile = {
    schemaVersion: BACKUP_SCHEMA_VERSION,
    exportedAt: BASE,
    sessions,
    settings: {
      activeProgramId: 'assaf-ab-2026',
      lastExportedAt: null,
      gymEquipment: null,
      weightSteps: {},
      volumeBaseline: { period: 'last' },
      userPrograms: [],
    },
  }
  const { clickedAnchors } = installDownloadFallback()
  const service = createBackupService(makeDeps())

  await service.export()

  expect(clickedAnchors).toHaveLength(1)
  const url = clickedAnchors[0].href
  expect(url).toBe('blob:mock-url')
  const createObjectURL = URL.createObjectURL as ReturnType<typeof vi.fn>
  const blobArg = createObjectURL.mock.calls[0][0] as Blob
  expect(JSON.parse(await blobArg.text())).toEqual(expected)

  const row = await readRow(LAST_EXPORTED_AT_KEY)
  expect(row?.value).toBe(BASE)
  expect(row?.updatedAt).toBe(BASE)
})

test('E12-T1 O4 export leaves a deleted Session out of the backup file', async () => {
  const [kept, deleted] = sessionsFixture(2)
  await db.sessions.bulkPut([kept, { ...deleted, deletedAt: BASE, updatedAt: BASE }])
  const { clickedAnchors } = installDownloadFallback()

  await createBackupService(makeDeps()).export()

  expect(clickedAnchors).toHaveLength(1)
  const createObjectURL = URL.createObjectURL as ReturnType<typeof vi.fn>
  const blobArg = createObjectURL.mock.calls[0][0] as Blob
  const file = JSON.parse(await blobArg.text()) as BackupFile
  expect(file.sessions).toEqual([kept])
})

// --- O8: export announces exactly the preferences topic ---------------------------------------

test('O8 export calls a preferences subscriber exactly once and does not call sessions or programs', async () => {
  installDownloadFallback()
  const bus = createChangeBus()
  const preferences = vi.fn()
  const sessionsFn = vi.fn()
  const programs = vi.fn()
  bus.subscribe('preferences', preferences)
  bus.subscribe('sessions', sessionsFn)
  bus.subscribe('programs', programs)
  const service = createBackupService({ now: () => BASE, bus, storageAvailable: true, replaceRemote: vi.fn() })

  await service.export()

  expect(preferences).toHaveBeenCalledTimes(1)
  expect(sessionsFn).not.toHaveBeenCalled()
  expect(programs).not.toHaveBeenCalled()
})

// --- O6/O7: read rejects invalid backup text with the verbatim message ------------------------

test('O6 read rejects with ServiceError invalid-backup and the message readBackup throws for text that is not valid JSON', async () => {
  const service = createBackupService(makeDeps())

  const rejection = service.read('not valid json')
  await expect(rejection).rejects.toBeInstanceOf(ServiceError)
  await expect(rejection).rejects.toMatchObject({
    code: 'invalid-backup',
    message: 'backup file is not valid JSON',
  })
})

test('O6 read rejects with ServiceError invalid-backup and the message readBackup throws for an unknown schema version', async () => {
  const service = createBackupService(makeDeps())
  const unknownVersion = JSON.stringify({
    schemaVersion: 2,
    exportedAt: BASE,
    sessions: [],
    settings: { activeProgramId: 'assaf-ab-2026', lastExportedAt: null },
  })

  const rejection = service.read(unknownVersion)
  await expect(rejection).rejects.toBeInstanceOf(ServiceError)
  await expect(rejection).rejects.toMatchObject({
    code: 'invalid-backup',
    message: 'backup file has an unknown schema version',
  })
})

// --- O5: read returns { file, plan } with the plan from importPlan ----------------------------

test('O5 read returns the parsed file and the plan importPlan would compute against the finished sessions on the phone', async () => {
  const current = sessionsFixture(3)
  await db.sessions.bulkPut(current)
  // An in-progress session must not count toward "current" -- listSessions excludes it.
  await db.sessions.put({
    id: 'in-progress',
    programId: 'assaf-ab-2026',
    workoutId: 'workout-a',
    startedAt: BASE,
    finishedAt: null,
    entries: [],
  })
  const incoming = [current[0], { ...current[1], id: 'incoming-only' }]
  const file: BackupFile = {
    schemaVersion: BACKUP_SCHEMA_VERSION,
    exportedAt: BASE,
    sessions: incoming,
    settings: { activeProgramId: 'assaf-ab-2026', lastExportedAt: null },
  }
  const service = createBackupService(makeDeps())

  const pending = await service.read(JSON.stringify(file))

  expect(pending.file).toEqual(file)
  expect(pending.plan).toEqual({ added: 1, removed: 2, kept: 1 })
})

// --- O5/O8: confirmImport replaces locally as replaceAll does, then calls replaceRemote --------

test('O5 confirmImport replaces the stored sessions and settings with the pending file', async () => {
  await db.sessions.bulkPut(sessionsFixture(2, 'old'))
  await setActiveProgramId('old-program')
  const incoming = sessionsFixture(2, 'new')
  const file: BackupFile = {
    schemaVersion: BACKUP_SCHEMA_VERSION,
    exportedAt: BASE,
    sessions: incoming,
    settings: { activeProgramId: 'new-program', lastExportedAt: null },
  }
  const pending: PendingImport = { file, plan: { added: 2, removed: 2, kept: 0 } }
  const service = createBackupService(makeDeps())

  await service.confirmImport(pending)

  const storedSessions = await db.sessions.toArray()
  expect(storedSessions).toEqual(incoming)
  const activeProgramRow = await readRow('activeProgramId')
  expect(activeProgramRow?.value).toBe('new-program')
})

test('O5 confirmImport calls the injected replaceRemote and returns its result', async () => {
  const file: BackupFile = {
    schemaVersion: BACKUP_SCHEMA_VERSION,
    exportedAt: BASE,
    sessions: [],
    settings: { activeProgramId: 'assaf-ab-2026', lastExportedAt: null },
  }
  const pending: PendingImport = { file, plan: { added: 0, removed: 0, kept: 0 } }
  const result: SyncResult = { status: 'ok', at: BASE, pushed: 0, pulled: 0 }
  const replaceRemote = vi.fn().mockResolvedValue(result)
  const service = createBackupService(makeDeps(replaceRemote))

  await expect(service.confirmImport(pending)).resolves.toEqual(result)
  expect(replaceRemote).toHaveBeenCalledTimes(1)
})

test('O8 confirmImport calls a subscriber to each of sessions, programs and preferences exactly once', async () => {
  const bus = createChangeBus()
  const sessionsFn = vi.fn()
  const programs = vi.fn()
  const preferences = vi.fn()
  bus.subscribe('sessions', sessionsFn)
  bus.subscribe('programs', programs)
  bus.subscribe('preferences', preferences)
  const file: BackupFile = {
    schemaVersion: BACKUP_SCHEMA_VERSION,
    exportedAt: BASE,
    sessions: [],
    settings: { activeProgramId: 'assaf-ab-2026', lastExportedAt: null },
  }
  const pending: PendingImport = { file, plan: { added: 0, removed: 0, kept: 0 } }
  const service = createBackupService({
    now: () => BASE,
    bus,
    storageAvailable: true,
    replaceRemote: vi.fn().mockResolvedValue({ status: 'ok', at: BASE, pushed: 0, pulled: 0 }),
  })

  await service.confirmImport(pending)

  expect(sessionsFn).toHaveBeenCalledTimes(1)
  expect(programs).toHaveBeenCalledTimes(1)
  expect(preferences).toHaveBeenCalledTimes(1)
})

// --- E14-T15 O18: R3's fields and settings survive export then import --------------------------

test('E14-T15 O18 an export imported into an empty app keeps every R3 field and setting', async () => {
  const r3Session: Session = {
    id: 'r3-session',
    programId: 'user-program',
    workoutId: 'w1',
    startedAt: BASE,
    finishedAt: BASE + 3600 * SECOND,
    note: 'Felt strong, slept badly',
    entries: [
      { exerciseId: 'lunges', setIndex: 0, weightKg: 20, reps: 10, loggedAt: BASE + 60 * SECOND, kind: 'warmup' },
      { exerciseId: 'lunges', setIndex: 1, weightKg: 40, reps: 8, loggedAt: BASE + 120 * SECOND, rir: 2, loadKg: 37.5 },
      { exerciseId: 'lunges', setIndex: 2, weightKg: 35, reps: 12, loggedAt: BASE + 180 * SECOND, kind: 'amrap', rir: 0 },
    ],
  }
  const userProgram = {
    id: 'user-program',
    name: 'Mine',
    units: 'kg' as const,
    sessionsPerWeek: 3,
    createdAt: BASE,
    workouts: [
      {
        id: 'w1',
        name: 'Legs',
        exercises: [
          { exerciseId: 'lunges', sets: 3, repRange: [8, 12] as [number, number], restSeconds: 90, amrapLast: true },
          { exerciseId: 'squat', sets: 3, repRange: [5, 5] as [number, number], restSeconds: 120 },
        ],
      },
    ],
  }
  await db.sessions.bulkPut([r3Session])
  await db.settings.bulkPut([
    { key: 'userPrograms', value: [userProgram], updatedAt: BASE },
    { key: 'exerciseNotes', value: { lunges: 'Pause at the bottom' }, updatedAt: BASE },
    { key: 'effortTracking', value: true, updatedAt: BASE },
  ])
  const { clickedAnchors } = installDownloadFallback()
  const service = createBackupService(makeDeps())

  await service.export()
  expect(clickedAnchors).toHaveLength(1)
  const exported = await ((URL.createObjectURL as ReturnType<typeof vi.fn>).mock.calls[0][0] as Blob).text()
  expect(JSON.parse(exported).schemaVersion).toBe(1)

  await db.sessions.clear()
  await db.settings.clear()
  const pending = await service.read(exported)
  await service.confirmImport(pending)

  expect(await db.sessions.toArray()).toEqual([r3Session])
  expect((await db.settings.get('userPrograms'))?.value).toEqual([userProgram])
  expect((await db.settings.get('exerciseNotes'))?.value).toEqual({ lunges: 'Pause at the bottom' })
  expect((await db.settings.get('effortTracking'))?.value).toBe(true)
})

test('E14-T15 O18 a backup made before R3 imports with every Set working and no notes, loads or effort', async () => {
  const oldFile = {
    schemaVersion: 1,
    exportedAt: BASE,
    sessions: sessionsFixture(2),
    settings: { activeProgramId: 'assaf-ab-2026', lastExportedAt: null },
  }
  // What the device held before: R3 settings that an old backup, knowing nothing of them, must clear.
  await db.settings.bulkPut([
    { key: 'exerciseNotes', value: { lunges: 'stale note' }, updatedAt: BASE },
    { key: 'effortTracking', value: true, updatedAt: BASE },
  ])
  installDownloadFallback()
  const service = createBackupService(makeDeps())

  const pending = await service.read(JSON.stringify(oldFile))
  await service.confirmImport(pending)

  const sessions = await db.sessions.toArray()
  expect(sessions).toHaveLength(2)
  for (const session of sessions) {
    expect(session.note).toBeUndefined()
    for (const set of session.entries) {
      expect(set.kind).toBeUndefined()
      expect(set.rir).toBeUndefined()
      expect(set.loadKg).toBeUndefined()
    }
  }
  expect((await db.settings.get('exerciseNotes'))?.value ?? {}).toEqual({})
  expect((await db.settings.get('effortTracking'))?.value ?? false).toBe(false)
})

test('E15-T4 O6 a backup made before the Plate inventory imports with the default and no stored row', async () => {
  const oldFile = {
    schemaVersion: 1,
    exportedAt: BASE,
    sessions: sessionsFixture(1),
    settings: { activeProgramId: 'assaf-ab-2026', lastExportedAt: null },
  }
  await db.settings.bulkPut([
    { key: 'plateInventory', value: { barKg: 15, plates: [{ kg: 5, pairs: 2 }] }, updatedAt: BASE },
  ])
  installDownloadFallback()
  const service = createBackupService(makeDeps())

  await service.confirmImport(await service.read(JSON.stringify(oldFile)))

  expect(await db.settings.get('plateInventory')).toBeUndefined()
  expect(await getPlateInventory()).toEqual(DEFAULT_PLATE_INVENTORY)
})

test('E15-T4 O6 a changed Plate inventory survives export and import, an unchanged one is not written', async () => {
  const changed = { barKg: 15, plates: [{ kg: 5, pairs: 2 }] }
  installDownloadFallback()
  const service = createBackupService(makeDeps())

  await service.export()
  const first = await ((URL.createObjectURL as ReturnType<typeof vi.fn>).mock.calls[0][0] as Blob).text()
  expect(JSON.parse(first).settings).not.toHaveProperty('plateInventory')

  await db.settings.bulkPut([{ key: 'plateInventory', value: changed, updatedAt: BASE }])
  await service.export()
  const second = await ((URL.createObjectURL as ReturnType<typeof vi.fn>).mock.calls[1][0] as Blob).text()
  expect(JSON.parse(second).schemaVersion).toBe(1)
  expect(JSON.parse(second).settings.plateInventory).toEqual(changed)

  await db.settings.clear()
  await service.confirmImport(await service.read(second))
  expect(await getPlateInventory()).toEqual(changed)
})

// --- E16-T9 O4: Bodyweight overrides travel in the backup -----------------------------------

async function exportedFile(): Promise<BackupFile> {
  const { clickedAnchors } = installDownloadFallback()
  await createBackupService(makeDeps()).export()
  expect(clickedAnchors).toHaveLength(1)
  const createObjectURL = URL.createObjectURL as ReturnType<typeof vi.fn>
  const blobArg = createObjectURL.mock.calls[0][0] as Blob
  return JSON.parse(await blobArg.text()) as BackupFile
}

test('E16-T9 O4 export writes the overrides when set and leaves the key out when none', async () => {
  const empty = await exportedFile()
  expect('bodyweightOverrides' in empty.settings).toBe(false)
  expect(empty.schemaVersion).toBe(1)

  vi.restoreAllMocks()
  await setBodyweightOverrides({ 'pull-up': true, row: false }, BASE)
  const file = await exportedFile()
  expect(file.settings.bodyweightOverrides).toEqual({ 'pull-up': true, row: false })
  expect(file.schemaVersion).toBe(1)
})

test('E16-T9 O4 an override set survives export then import into an empty app', async () => {
  await setBodyweightOverrides({ 'pull-up': true }, BASE)
  const file = await exportedFile()
  vi.restoreAllMocks()
  await db.settings.clear()
  installDownloadFallback()
  const service = createBackupService(makeDeps())

  await service.confirmImport(await service.read(JSON.stringify(file)))

  expect(await getBodyweightOverrides()).toEqual({ 'pull-up': true })
})

test('E16-T9 O4 a backup made before this epic imports with overrides reading as {}', async () => {
  await setBodyweightOverrides({ 'pull-up': true }, BASE)
  installDownloadFallback()
  const old = {
    schemaVersion: 1,
    exportedAt: BASE,
    sessions: [],
    settings: { activeProgramId: 'assaf-ab-2026', lastExportedAt: null },
  }
  const service = createBackupService(makeDeps())

  await service.confirmImport(await service.read(JSON.stringify(old)))

  expect(await getBodyweightOverrides()).toEqual({})
})

// --- E19-T1 O2: week start, keep-screen-on and Custom Exercises travel in the backup ----------

const CUSTOM_ROWS = [
  {
    id: 'custom-1',
    name: 'Cable Row',
    primaryMuscles: ['middle back'],
    secondaryMuscles: ['biceps'],
    equipment: 'cable',
    bodyweight: false,
    weightStep: 2.5,
    createdAt: BASE,
  },
]

async function storeThree(): Promise<void> {
  await db.settings.bulkPut([
    { key: 'weekStart', value: 6, updatedAt: BASE },
    { key: 'keepScreenOnDuringRest', value: false, updatedAt: BASE },
    { key: 'customExercises', value: CUSTOM_ROWS, updatedAt: BASE },
  ])
}

test('E19-T1 O2 export leaves the three keys out when none is stored', async () => {
  const file = await exportedFile()

  expect('weekStart' in file.settings).toBe(false)
  expect('keepScreenOnDuringRest' in file.settings).toBe(false)
  expect('customExercises' in file.settings).toBe(false)
  expect(file.schemaVersion).toBe(1)
})

test('E19-T1 O2 export writes each of the three when stored, keepScreenOnDuringRest off included', async () => {
  await storeThree()

  const file = await exportedFile()

  expect(file.settings.weekStart).toBe(6)
  expect(file.settings.keepScreenOnDuringRest).toBe(false)
  expect(file.settings.customExercises).toEqual(CUSTOM_ROWS)
  expect(file.schemaVersion).toBe(1)
})

test('E19-T1 O2 export writes weekStart 0 (Sunday) rather than dropping it as falsy', async () => {
  await db.settings.put({ key: 'weekStart', value: 0, updatedAt: BASE })

  expect((await exportedFile()).settings.weekStart).toBe(0)
})

test('E19-T1 O2 each of the three survives export then import into an empty app', async () => {
  await storeThree()
  const file = await exportedFile()
  vi.restoreAllMocks()
  await db.settings.clear()
  installDownloadFallback()
  const service = createBackupService(makeDeps())

  await service.confirmImport(await service.read(JSON.stringify(file)))

  expect((await db.settings.get('weekStart'))?.value).toBe(6)
  expect((await db.settings.get('keepScreenOnDuringRest'))?.value).toBe(false)
  expect((await db.settings.get('customExercises'))?.value).toEqual(CUSTOM_ROWS)
})

test('E19-T1 O2 a backup made before this epic imports and leaves all three unset', async () => {
  await storeThree()
  installDownloadFallback()
  const old = {
    schemaVersion: 1,
    exportedAt: BASE,
    sessions: [],
    settings: { activeProgramId: 'assaf-ab-2026', lastExportedAt: null },
  }
  const service = createBackupService(makeDeps())

  await service.confirmImport(await service.read(JSON.stringify(old)))

  expect(await db.settings.get('weekStart')).toBeUndefined()
  expect(await db.settings.get('keepScreenOnDuringRest')).toBeUndefined()
  expect(await db.settings.get('customExercises')).toBeUndefined()
})

test('E21-T4 O11 export leaves deloadWeek out when none is stored, and writes it when stored', async () => {
  expect('deloadWeek' in (await exportedFile()).settings).toBe(false)
  await db.settings.put({ key: 'deloadWeek', value: 1_800_000_000_000, updatedAt: BASE })
  vi.restoreAllMocks()
  installDownloadFallback()

  const file = await exportedFile()

  expect(file.settings.deloadWeek).toBe(1_800_000_000_000)
  expect(file.schemaVersion).toBe(1)
})

test('E21-T4 O11 deloadWeek survives export then import into an empty app', async () => {
  await db.settings.put({ key: 'deloadWeek', value: 1_800_000_000_000, updatedAt: BASE })
  const file = await exportedFile()
  vi.restoreAllMocks()
  await db.settings.clear()
  installDownloadFallback()
  const service = createBackupService(makeDeps())

  await service.confirmImport(await service.read(JSON.stringify(file)))

  expect((await db.settings.get('deloadWeek'))?.value).toBe(1_800_000_000_000)
})

test('E21-T4 O11 a backup made before this epic imports and leaves deloadWeek unset', async () => {
  await db.settings.put({ key: 'deloadWeek', value: 1_800_000_000_000, updatedAt: BASE })
  installDownloadFallback()
  const old = {
    schemaVersion: 1,
    exportedAt: BASE,
    sessions: [],
    settings: { activeProgramId: 'assaf-ab-2026', lastExportedAt: null },
  }
  const service = createBackupService(makeDeps())

  await service.confirmImport(await service.read(JSON.stringify(old)))

  expect(await db.settings.get('deloadWeek')).toBeUndefined()
})

const BODY_LOG = [
  { day: '2023-10-01', weightKg: 80 },
  { day: '2023-10-15', weightKg: 78.5, waistCm: 84 },
]

test('E22-T2 O5 bodyLog survives export then import into an empty app, schemaVersion staying 1', async () => {
  await db.settings.put({ key: 'bodyLog', value: BODY_LOG, updatedAt: BASE })
  const file = await exportedFile()
  expect(file.schemaVersion).toBe(1)
  expect(file.settings.bodyLog).toEqual(BODY_LOG)
  vi.restoreAllMocks()
  await db.settings.clear()
  installDownloadFallback()
  const service = createBackupService(makeDeps())

  await service.confirmImport(await service.read(JSON.stringify(file)))

  expect((await db.settings.get('bodyLog'))?.value).toEqual(BODY_LOG)
})

test('E22-T2 O5 an unset bodyLog is not written to the export file', async () => {
  const file = await exportedFile()

  expect(file.settings).not.toHaveProperty('bodyLog')
})

test('E22-T2 O5 a backup made before this epic imports and leaves bodyLog unset', async () => {
  await db.settings.put({ key: 'bodyLog', value: BODY_LOG, updatedAt: BASE })
  installDownloadFallback()
  const old = {
    schemaVersion: 1,
    exportedAt: BASE,
    sessions: [],
    settings: { activeProgramId: 'assaf-ab-2026', lastExportedAt: null },
  }
  const service = createBackupService(makeDeps())

  await service.confirmImport(await service.read(JSON.stringify(old)))

  expect(await db.settings.get('bodyLog')).toBeUndefined()
})

// --- E24-T2 O5: workout reminders travel in the backup ---------------------------------------

test('E24-T2 O5 a backup made before reminders imports and leaves workoutReminders unset', async () => {
  const oldFile = {
    schemaVersion: 1,
    exportedAt: BASE,
    sessions: sessionsFixture(1),
    settings: { activeProgramId: 'assaf-ab-2026', lastExportedAt: null },
  }
  await db.settings.bulkPut([
    { key: 'workoutReminders', value: { time: '18:00', days: [1] }, updatedAt: BASE },
  ])
  installDownloadFallback()
  const service = createBackupService(makeDeps())

  await service.confirmImport(await service.read(JSON.stringify(oldFile)))

  expect(await db.settings.get('workoutReminders')).toBeUndefined()
})

test('E24-T2 O5 workoutReminders survives export and import into an empty app; unset is not written', async () => {
  const mine = { time: '18:00', days: [1, 3, 5], timezone: 'Asia/Jerusalem' }
  installDownloadFallback()
  const service = createBackupService(makeDeps())

  await service.export()
  const first = await ((URL.createObjectURL as ReturnType<typeof vi.fn>).mock.calls[0][0] as Blob).text()
  expect(JSON.parse(first).settings).not.toHaveProperty('workoutReminders')

  await db.settings.bulkPut([{ key: 'workoutReminders', value: mine, updatedAt: BASE }])
  await service.export()
  const second = await ((URL.createObjectURL as ReturnType<typeof vi.fn>).mock.calls[1][0] as Blob).text()
  expect(JSON.parse(second).schemaVersion).toBe(1)
  expect(JSON.parse(second).settings.workoutReminders).toEqual(mine)

  await db.settings.clear()
  await service.confirmImport(await service.read(second))
  expect((await db.settings.get('workoutReminders'))?.value).toEqual(mine)
})

// --- E26-T9 O4: photos in the backup ----------------------------------------------------------

function storedPhoto(id: string, bytes: number[]): Photo {
  return {
    id,
    day: '2026-11-01',
    angle: 'side',
    data: new Uint8Array(bytes).buffer,
    type: 'image/jpeg',
    width: 30,
    height: 40,
    align: null,
    createdAt: BASE,
  }
}

async function photoExportedFile(options?: { includePhotos?: boolean }): Promise<BackupFile> {
  installDownloadFallback()
  await createBackupService(makeDeps()).export(options)
  const createObjectURL = URL.createObjectURL as ReturnType<typeof vi.fn>
  return JSON.parse(await (createObjectURL.mock.calls[0][0] as Blob).text()) as BackupFile
}

test('E26-T9 O4 export without the photos option leaves them out even when photos exist', async () => {
  await db.photos.clear()
  await db.photos.put(storedPhoto('p-1', [1, 2, 3, 255]))

  const file = await photoExportedFile()

  expect('photos' in file).toBe(false)
})

test('E26-T9 O4 export with includePhotos writes every photo with its bytes as base64', async () => {
  await db.photos.clear()
  await db.photos.put(storedPhoto('p-1', [1, 2, 3, 255]))

  const file = await photoExportedFile({ includePhotos: true })

  expect(file.photos).toEqual([
    {
      id: 'p-1',
      day: '2026-11-01',
      angle: 'side',
      data: 'AQID/w==',
      type: 'image/jpeg',
      width: 30,
      height: 40,
      align: null,
      createdAt: BASE,
    },
  ])
})

test('E26-T9 O4 confirmImport of a file with photos replaces the stored photos with the backup\'s', async () => {
  await db.photos.clear()
  await db.photos.put(storedPhoto('old', [9]))
  installDownloadFallback()
  const service = createBackupService(makeDeps())
  const file: BackupFile = {
    schemaVersion: BACKUP_SCHEMA_VERSION,
    exportedAt: BASE,
    sessions: [],
    photos: [
      { id: 'p-1', day: '2026-11-01', angle: 'side', data: 'AQID/w==', type: 'image/jpeg', width: 30, height: 40, align: null, createdAt: BASE },
    ],
    settings: { activeProgramId: 'assaf-ab-2026', lastExportedAt: null },
  }

  await service.confirmImport(await service.read(JSON.stringify(file)))

  const stored = await db.photos.toArray()
  expect(stored.map((p) => p.id)).toEqual(['p-1'])
  expect(Array.from(new Uint8Array(stored[0].data))).toEqual([1, 2, 3, 255])
  expect(stored[0].type).toBe('image/jpeg')
})

test('E26-T9 O4 confirmImport of a file without photos leaves the stored photos alone', async () => {
  await db.photos.clear()
  await db.photos.put(storedPhoto('keep', [7, 8]))
  installDownloadFallback()
  const service = createBackupService(makeDeps())
  const file: BackupFile = {
    schemaVersion: BACKUP_SCHEMA_VERSION,
    exportedAt: BASE,
    sessions: [],
    settings: { activeProgramId: 'assaf-ab-2026', lastExportedAt: null },
  }

  await service.confirmImport(await service.read(JSON.stringify(file)))

  expect((await db.photos.toArray()).map((p) => p.id)).toEqual(['keep'])
})

test('E26-T9 O4 hasPhotos is false with no photos and true once one is stored', async () => {
  await db.photos.clear()
  const service = createBackupService(makeDeps())
  await expect(service.hasPhotos()).resolves.toBe(false)

  await db.photos.put(storedPhoto('p-1', [1]))

  await expect(service.hasPhotos()).resolves.toBe(true)
})

test('E26-T9 O4 photos exported with includePhotos come back after a restore', async () => {
  await db.photos.clear()
  await db.photos.put(storedPhoto('p-1', [1, 2, 3, 255]))
  const text = JSON.stringify(await photoExportedFile({ includePhotos: true }))
  await db.photos.clear()
  const service = createBackupService(makeDeps())

  await service.confirmImport(await service.read(text))

  const stored = await db.photos.toArray()
  expect(stored.map((p) => p.id)).toEqual(['p-1'])
  expect(Array.from(new Uint8Array(stored[0].data))).toEqual([1, 2, 3, 255])
})

// --- User-chosen progression: the level, the overrides and the count state travel in the backup ---

const PROGRESSION_ROWS = [
  { key: 'progressionLevel', value: 'hard', updatedAt: BASE },
  { key: 'progressionOverrides', value: { squat: 'light' }, updatedAt: BASE },
  { key: 'progressionState', value: { baseline: BASE, since: { squat: BASE + 1 }, raises: { 'bench-press': 's1' } }, updatedAt: BASE },
] as const

test('B1 B2 the progression level, overrides and state survive export then import into an empty app', async () => {
  await db.settings.bulkPut(PROGRESSION_ROWS.map((row) => ({ ...row })))
  const file = await exportedFile()
  expect(file.schemaVersion).toBe(1)
  vi.restoreAllMocks()
  await db.settings.clear()
  installDownloadFallback()
  const service = createBackupService(makeDeps())

  await service.confirmImport(await service.read(JSON.stringify(file)))

  for (const row of PROGRESSION_ROWS) expect((await readRow(row.key))?.value).toEqual(row.value)
})

test('B1 a backup made before progression levels imports with none of them stored', async () => {
  await db.settings.bulkPut(PROGRESSION_ROWS.map((row) => ({ ...row })))
  installDownloadFallback()
  const old = {
    schemaVersion: 1,
    exportedAt: BASE,
    sessions: [],
    settings: { activeProgramId: 'assaf-ab-2026', lastExportedAt: null },
  }
  const service = createBackupService(makeDeps())

  await service.confirmImport(await service.read(JSON.stringify(old)))

  for (const row of PROGRESSION_ROWS) expect(await readRow(row.key)).toBeUndefined()
})

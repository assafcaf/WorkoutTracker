import type { BodyLog, CustomExercise, PlateInventory, Program, UserProgram, VolumeBaseline } from '../types'
import { validateBodyLog } from '../domain/bodyLog'
import { DEFAULT_PLATE_INVENTORY, validatePlateInventory } from '../domain/plates'
import { db, type SettingRow } from './db'

// --- whole rows for sync and backup (E11-T2) ------------------------------------------------

/** The stored row for `key`, as it stands, or undefined when there is none. */
export async function readRow(key: string): Promise<SettingRow | undefined> {
  return db.settings.get(key)
}

/** Writes each row as given, `updatedAt` included. */
export async function putRows(rows: SettingRow[]): Promise<void> {
  await db.settings.bulkPut(rows)
}

/** Deletes the rows stored under `keys`. */
export async function deleteKeys(keys: string[]): Promise<void> {
  await db.settings.bulkDelete(keys)
}

/**
 * The `settings` table key the active program id is stored under. Exported so the program
 * service can read the raw stored value itself to tell a genuine choice apart from a stale-id
 * fallback, which `getActiveProgramId` collapses to the same first-program id.
 */
export const ACTIVE_PROGRAM_ID_KEY = 'activeProgramId'

/**
 * The id of the program the trainee has chosen as active, read from the `settings` table, or
 * null when there is none yet (E9-T2).
 *
 * A stored id among `programs` is returned as is; a stored id no longer among them falls back
 * to the first program. With nothing stored the result is null: adopting the latest Session's
 * Program is the program service's job (E11-T15).
 */
export async function getActiveProgramId(programs: Program[]): Promise<string | null> {
  const row = await db.settings.get(ACTIVE_PROGRAM_ID_KEY)
  const stored = typeof row?.value === 'string' ? row.value : undefined
  if (stored === undefined) return null
  return programs.some((program) => program.id === stored) ? stored : programs[0].id
}

/**
 * Records `id` as the active program, so a later `getActiveProgramId` call — even after the
 * database is closed and reopened — returns it.
 */
export async function setActiveProgramId(id: string, now: number = Date.now()): Promise<void> {
  await db.settings.put({ key: ACTIVE_PROGRAM_ID_KEY, value: id, updatedAt: now })
}

/**
 * The `settings` table key the last successful export's timestamp is stored under. Exported so
 * `backup.ts` can read and write it, and so E2-T6's 14-day badge can read it directly.
 */
export const LAST_EXPORTED_AT_KEY = 'lastExportedAt'

/**
 * When the database was last exported, or null when it never has been.
 */
export async function getLastExportedAt(): Promise<number | null> {
  const row = await db.settings.get(LAST_EXPORTED_AT_KEY)
  return typeof row?.value === 'number' ? row.value : null
}

/**
 * Records `at` as the time of the most recent successful export, so a later
 * `getLastExportedAt` call — even after the database is closed and reopened — returns it.
 */
export async function setLastExportedAt(at: number, now?: number): Promise<void> {
  // Unstamped when no `now` is given, as it always was: the row is device-local, never synced.
  await db.settings.put(
    now === undefined
      ? { key: LAST_EXPORTED_AT_KEY, value: at }
      : { key: LAST_EXPORTED_AT_KEY, value: at, updatedAt: now },
  )
}

/**
 * The `settings` table key the gym's saved equipment list is stored under (E5-T11).
 */
export const GYM_EQUIPMENT_KEY = 'gymEquipment'

/**
 * The gym's saved equipment list, or null when it has never been set — meaning everything is
 * available.
 */
export async function getGymEquipment(): Promise<string[] | null> {
  const row = await db.settings.get(GYM_EQUIPMENT_KEY)
  return Array.isArray(row?.value) ? (row.value as string[]) : null
}

/**
 * Records `list` as the gym's equipment, so a later `getGymEquipment` call — even after the
 * database is closed and reopened — returns it.
 */
export async function setGymEquipment(list: string[], now: number = Date.now()): Promise<void> {
  await db.settings.put({ key: GYM_EQUIPMENT_KEY, value: list, updatedAt: now })
}

/** The `settings` table key every Exercise's stored weight step is kept under, in one row (E8). */
export const WEIGHT_STEPS_KEY = 'weightSteps'

/** The stored weight step for `exerciseId`, or null when none has been stored. */
export async function getWeightStep(exerciseId: string): Promise<number | null> {
  const steps = await getWeightSteps()
  return Object.prototype.hasOwnProperty.call(steps, exerciseId) ? steps[exerciseId] : null
}

/** Stores `step` as `exerciseId`'s weight step, keeping every other Exercise's step. */
export async function setWeightStep(
  exerciseId: string,
  step: number,
  now: number = Date.now(),
): Promise<void> {
  await db.transaction('rw', db.settings, async () => {
    const steps = await getWeightSteps()
    await setWeightSteps({ ...steps, [exerciseId]: step }, now)
  })
}

/** Every stored weight step, by Exercise id; `{}` when none has been stored. */
export async function getWeightSteps(): Promise<Record<string, number>> {
  const row = await db.settings.get(WEIGHT_STEPS_KEY)
  const value = row?.value
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return {}
  const steps: Record<string, number> = {}
  for (const [id, step] of Object.entries(value)) {
    if (typeof step === 'number') steps[id] = step
  }
  return steps
}

/**
 * Replaces every stored weight step with `steps`, in the one `weightSteps` row. Used by
 * `setWeightStep` and by a backup import, which restores the file's steps as a whole.
 */
export async function setWeightSteps(
  steps: Record<string, number>,
  now: number = Date.now(),
): Promise<void> {
  await db.settings.put({ key: WEIGHT_STEPS_KEY, value: steps, updatedAt: now })
}

/** The `settings` table key every Exercise's Bodyweight override is kept under, in one row (E16-T1). */
export const BODYWEIGHT_OVERRIDES_KEY = 'bodyweightOverrides'

/**
 * Every stored Bodyweight override, by Exercise id; `{}` when none is stored or the stored value
 * is not a record of booleans. An entry whose value is not a boolean is dropped.
 */
export async function getBodyweightOverrides(): Promise<Record<string, boolean>> {
  const value = (await db.settings.get(BODYWEIGHT_OVERRIDES_KEY))?.value
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return {}
  const overrides: Record<string, boolean> = {}
  for (const [id, flag] of Object.entries(value)) {
    if (typeof flag === 'boolean') overrides[id] = flag
  }
  return overrides
}

/**
 * Replaces every stored Bodyweight override with `overrides`, in the one `bodyweightOverrides` row.
 */
export async function setBodyweightOverrides(
  overrides: Record<string, boolean>,
  now: number = Date.now(),
): Promise<void> {
  await db.settings.put({ key: BODYWEIGHT_OVERRIDES_KEY, value: overrides, updatedAt: now })
}

/** The `settings` table key every Exercise note is kept under, in one row (E14-T3). */
export const EXERCISE_NOTES_KEY = 'exerciseNotes'

/** The longest note kept; a longer one is cut to its first characters. */
export const MAX_EXERCISE_NOTE_LENGTH = 500

/** Every Exercise note by Exercise id; `{}` when none has been stored. */
export async function getExerciseNotes(): Promise<Record<string, string>> {
  const value = (await db.settings.get(EXERCISE_NOTES_KEY))?.value
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return {}
  const notes: Record<string, string> = {}
  for (const [id, note] of Object.entries(value)) {
    if (typeof note === 'string') notes[id] = note
  }
  return notes
}

/**
 * Stores `text` as `exerciseId`'s note, keeping every other Exercise's note. An empty or
 * whitespace-only `text` removes the Exercise's key; a longer-than-500 one is cut to 500.
 */
export async function setExerciseNote(
  exerciseId: string,
  text: string,
  now: number = Date.now(),
): Promise<void> {
  await db.transaction('rw', db.settings, async () => {
    const notes = await getExerciseNotes()
    if (text.trim() === '') delete notes[exerciseId]
    else notes[exerciseId] = text.slice(0, MAX_EXERCISE_NOTE_LENGTH)
    await db.settings.put({ key: EXERCISE_NOTES_KEY, value: notes, updatedAt: now })
  })
}

/** The `settings` table key the Plate inventory is kept under, in one row (E15-T3). */
export const PLATE_INVENTORY_KEY = 'plateInventory'

/** The stored Plate inventory; the default when the row is absent or invalid. */
export async function getPlateInventory(): Promise<PlateInventory> {
  const verdict = validatePlateInventory((await db.settings.get(PLATE_INVENTORY_KEY))?.value)
  return verdict.ok ? verdict.inventory : DEFAULT_PLATE_INVENTORY
}

/** Stores `inventory`, plates heaviest first, in the one `plateInventory` row. */
export async function setPlateInventory(
  inventory: PlateInventory,
  now: number = Date.now(),
): Promise<void> {
  const plates = [...inventory.plates].sort((a, b) => b.kg - a.kg)
  await db.settings.put({
    key: PLATE_INVENTORY_KEY,
    value: { barKg: inventory.barKg, plates },
    updatedAt: now,
  })
}

/** The `settings` table key the workout reminders are kept under, in one row (E24-T2). */
export const WORKOUT_REMINDERS_KEY = 'workoutReminders'

/** The stored reminders object, or null when unset or turned off. Storage checks only object-or-null. */
export async function getWorkoutReminders(): Promise<Record<string, unknown> | null> {
  const value = (await db.settings.get(WORKOUT_REMINDERS_KEY))?.value
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null
  return value as Record<string, unknown>
}

/** Stores `value` (an object, or null for off) in the one `workoutReminders` row. */
export async function setWorkoutReminders(
  value: Record<string, unknown> | null,
  now: number = Date.now(),
): Promise<void> {
  await db.settings.put({ key: WORKOUT_REMINDERS_KEY, value, updatedAt: now })
}

/** The `settings` table key the body log is kept under, in one row (E22-T2). */
export const BODY_LOG_KEY = 'bodyLog'

/** The stored body log through `validateBodyLog`; `[]` when unset. */
export async function getBodyLog(): Promise<BodyLog> {
  return validateBodyLog((await db.settings.get(BODY_LOG_KEY))?.value)
}

/** The `settings` table key the body height in cm is kept under (E26-T5). */
export const HEIGHT_CM_KEY = 'heightCm'

/** The stored height in cm, or null unless a finite number in 100..250. */
export async function getHeightCm(): Promise<number | null> {
  const value = (await db.settings.get(HEIGHT_CM_KEY))?.value
  return typeof value === 'number' && Number.isFinite(value) && value >= 100 && value <= 250 ? value : null
}

/** Stores the height in cm; null deletes the row. */
export async function setHeightCm(cm: number | null, now: number = Date.now()): Promise<void> {
  if (cm === null) await db.settings.delete(HEIGHT_CM_KEY)
  else await db.settings.put({ key: HEIGHT_CM_KEY, value: cm, updatedAt: now })
}

/** Stores the whole `log` in the one `bodyLog` row. */
export async function setBodyLog(log: BodyLog, now: number = Date.now()): Promise<void> {
  await db.settings.put({ key: BODY_LOG_KEY, value: log, updatedAt: now })
}

/** The `settings` table key the first day of the week is kept under, an integer 0-6 (E19-T1). */
export const WEEK_START_KEY = 'weekStart'

/** The first day of the week, 0 = Sunday ... 6 = Saturday; 1 (Monday) when unset or invalid. */
export async function getWeekStart(): Promise<number> {
  const value = (await db.settings.get(WEEK_START_KEY))?.value
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= 6 ? value : 1
}

/** Stores `day` in the one `weekStart` row. */
export async function setWeekStart(day: number, now: number = Date.now()): Promise<void> {
  await db.settings.put({ key: WEEK_START_KEY, value: day, updatedAt: now })
}

/** The `settings` table key the deload week is kept under, an epoch-ms number (E21-T4). */
export const DELOAD_WEEK_KEY = 'deloadWeek'

/** The stored deload week (epoch ms), or null when unset or not a finite number. */
export async function getDeloadWeek(): Promise<number | null> {
  const value = (await db.settings.get(DELOAD_WEEK_KEY))?.value
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

/** Stores `ms` in the one `deloadWeek` row; null deletes the row. */
export async function setDeloadWeek(ms: number | null, now: number = Date.now()): Promise<void> {
  if (ms === null) await db.settings.delete(DELOAD_WEEK_KEY)
  else await db.settings.put({ key: DELOAD_WEEK_KEY, value: ms, updatedAt: now })
}

/** The `settings` table key the keep-screen-on-during-rest choice is kept under, a boolean (E19-T1). */
export const KEEP_SCREEN_ON_KEY = 'keepScreenOnDuringRest'

/** Whether the screen stays on during rest; `true` when unset. */
export async function getKeepScreenOnDuringRest(): Promise<boolean> {
  const value = (await db.settings.get(KEEP_SCREEN_ON_KEY))?.value
  return typeof value === 'boolean' ? value : true
}

/** Stores the keep-screen-on choice. */
export async function setKeepScreenOnDuringRest(on: boolean, now: number = Date.now()): Promise<void> {
  await db.settings.put({ key: KEEP_SCREEN_ON_KEY, value: on, updatedAt: now })
}

/** The `settings` table key every Custom Exercise is kept under, in one row (E19-T1). */
export const CUSTOM_EXERCISES_KEY = 'customExercises'

/** Every stored Custom Exercise; `[]` when none is stored or the stored value is not an array. */
export async function getCustomExercises(): Promise<CustomExercise[]> {
  const value = (await db.settings.get(CUSTOM_EXERCISES_KEY))?.value
  return Array.isArray(value) ? (value as CustomExercise[]) : []
}

/** Replaces every stored Custom Exercise with `list`, in the one `customExercises` row. */
export async function setCustomExercises(list: CustomExercise[], now: number = Date.now()): Promise<void> {
  await db.settings.put({ key: CUSTOM_EXERCISES_KEY, value: list, updatedAt: now })
}

/** The `settings` table key the volume baseline choice is stored under (E8). */
export const VOLUME_BASELINE_KEY = 'volumeBaseline'

/** The `settings` table key the Track effort choice is stored under, a `boolean` (E14-T10). */
export const EFFORT_TRACKING_KEY = 'effortTracking'

/** Whether Track effort is on; `false` when unset (E14-T10). */
export async function getTrackEffort(): Promise<boolean> {
  const row = await db.settings.get(EFFORT_TRACKING_KEY)
  return row?.value === true
}

/** Stores the Track effort choice (E14-T10). */
export async function setTrackEffort(on: boolean, now: number = Date.now()): Promise<void> {
  await db.settings.put({ key: EFFORT_TRACKING_KEY, value: on, updatedAt: now })
}

const DEFAULT_VOLUME_BASELINE: VolumeBaseline = { period: 'last' }

/** The stored volume baseline, or `{ period: 'last' }` when none has been chosen. */
export async function getVolumeBaseline(): Promise<VolumeBaseline> {
  const row = await db.settings.get(VOLUME_BASELINE_KEY)
  const value = row?.value as { period?: unknown } | undefined
  return typeof value === 'object' && value !== null && typeof value.period === 'string'
    ? (value as VolumeBaseline)
    : DEFAULT_VOLUME_BASELINE
}

/** Records `baseline` as the volume baseline. */
export async function setVolumeBaseline(
  baseline: VolumeBaseline,
  now: number = Date.now(),
): Promise<void> {
  await db.settings.put({ key: VOLUME_BASELINE_KEY, value: baseline, updatedAt: now })
}

/** The `settings` table key every User Program is kept under, in one row (E9). */
export const USER_PROGRAMS_KEY = 'userPrograms'

/** Every stored User Program; `[]` when none has been stored. */
export async function getUserPrograms(): Promise<UserProgram[]> {
  const row = await db.settings.get(USER_PROGRAMS_KEY)
  return Array.isArray(row?.value) ? (row.value as UserProgram[]) : []
}

/**
 * Replaces every stored User Program with `programs`, in the one `userPrograms` row. Used by the
 * writers below and by a backup import, which restores the file's Programs as a whole.
 */
export async function setUserPrograms(
  programs: UserProgram[],
  now: number = Date.now(),
): Promise<void> {
  await db.settings.put({ key: USER_PROGRAMS_KEY, value: programs, updatedAt: now })
}

/** Reads the stored User Programs, and stores what `change` makes of them, in one transaction. */
async function updateUserPrograms(
  change: (programs: UserProgram[]) => UserProgram[],
  now: number,
): Promise<void> {
  await db.transaction('rw', db.settings, async () => {
    await setUserPrograms(change(await getUserPrograms()), now)
  })
}

/** Stores `p`, replacing the stored User Program with its id, else appending it. */
export async function saveUserProgram(p: UserProgram, now: number = Date.now()): Promise<void> {
  await updateUserPrograms(
    (programs) =>
      programs.some((stored) => stored.id === p.id)
        ? programs.map((stored) => (stored.id === p.id ? p : stored))
        : [...programs, p],
    now,
  )
}

/** Removes the User Program with `id`, so a bundled Program of that id shows again. */
export async function resetProgram(id: string, now: number = Date.now()): Promise<void> {
  await updateUserPrograms((programs) => programs.filter((stored) => stored.id !== id), now)
}

/** Marks the User Program with `id` hidden, keeping it. */
export async function deleteProgram(id: string, now: number = Date.now()): Promise<void> {
  await updateUserPrograms(
    (programs) => programs.map((stored) => (stored.id === id ? { ...stored, hidden: true } : stored)),
    now,
  )
}

/** How eagerly the app suggests a progression: light, medium or hard. */
export type ProgressionLevel = 'light' | 'medium' | 'hard'

/** The progression bookkeeping: when it began, when each Exercise was last answered, and pending raises. */
export type ProgressionState = {
  baseline: number
  since: Record<string, number>
  /** The Session id each pending weight raise follows, by Exercise id. */
  raises: Record<string, string>
}

/** The `settings` table key the global progression level is kept under. */
export const PROGRESSION_LEVEL_KEY = 'progressionLevel'
/** The `settings` table key the per-Exercise progression levels are kept under, in one row. */
export const PROGRESSION_OVERRIDES_KEY = 'progressionOverrides'
/** The `settings` table key the progression state is kept under, in one row. */
export const PROGRESSION_STATE_KEY = 'progressionState'

function isLevel(value: unknown): value is ProgressionLevel {
  return value === 'light' || value === 'medium' || value === 'hard'
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** The stored global level; `'medium'` when unset or invalid. */
export async function getProgressionLevel(): Promise<ProgressionLevel> {
  const value = (await db.settings.get(PROGRESSION_LEVEL_KEY))?.value
  return isLevel(value) ? value : 'medium'
}

/** Stores the global progression level. */
export async function setProgressionLevel(level: ProgressionLevel, now: number = Date.now()): Promise<void> {
  await db.settings.put({ key: PROGRESSION_LEVEL_KEY, value: level, updatedAt: now })
}

/** Every stored per-Exercise level; entries that are not a level are dropped. */
export async function getProgressionOverrides(): Promise<Record<string, ProgressionLevel>> {
  const value = (await db.settings.get(PROGRESSION_OVERRIDES_KEY))?.value
  const overrides: Record<string, ProgressionLevel> = {}
  if (!isRecord(value)) return overrides
  for (const [id, level] of Object.entries(value)) {
    if (isLevel(level)) overrides[id] = level
  }
  return overrides
}

/** Replaces every stored per-Exercise level, in the one row. */
export async function setProgressionOverrides(
  overrides: Record<string, ProgressionLevel>,
  now: number = Date.now(),
): Promise<void> {
  await db.settings.put({ key: PROGRESSION_OVERRIDES_KEY, value: overrides, updatedAt: now })
}

/** The stored progression state, or null when absent or malformed. */
export async function getProgressionState(): Promise<ProgressionState | null> {
  const value = (await db.settings.get(PROGRESSION_STATE_KEY))?.value
  if (!isRecord(value) || typeof value.baseline !== 'number' || !Number.isFinite(value.baseline)) return null
  if (!isRecord(value.since) || !isRecord(value.raises)) return null
  const since: Record<string, number> = {}
  for (const [id, at] of Object.entries(value.since)) if (typeof at === 'number') since[id] = at
  const raises: Record<string, string> = {}
  for (const [id, session] of Object.entries(value.raises)) if (typeof session === 'string') raises[id] = session
  return { baseline: value.baseline, since, raises }
}

/** Stores the progression state in the one row. */
export async function setProgressionState(state: ProgressionState, now: number = Date.now()): Promise<void> {
  await db.settings.put({ key: PROGRESSION_STATE_KEY, value: state, updatedAt: now })
}

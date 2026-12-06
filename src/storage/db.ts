import Dexie, { type Table } from 'dexie'
import type { Session } from '../types'
import type { Photo } from './photoStore'

/**
 * A row of the `settings` table. E1-T6 owns what goes in it; `db.ts` only declares the table
 * so that task does not have to change the schema.
 */
export type SettingRow = {
  key: string
  value: unknown
  /** When this row was last written on this device (E7-T2). */
  updatedAt?: number
}

/**
 * The local database. `sessions` is keyed by `id` and indexed by `startedAt` and `finishedAt`,
 * so the store can walk finished sessions newest-first, and by `updatedAt` (version 2, E7-T2),
 * so a sync can find what changed since it last ran.
 */
export class WorkoutDb extends Dexie {
  sessions!: Table<Session, string>
  settings!: Table<SettingRow, string>
  photos!: Table<Photo, string>

  constructor() {
    super('workout-tracker')
    this.version(1).stores({
      sessions: 'id, startedAt, finishedAt',
      settings: 'key',
    })
    // Version 1 stays declared: it is the schema every pre-E7 install is upgraded from.
    this.version(2)
      .stores({
        sessions: 'id, startedAt, finishedAt, updatedAt',
        settings: 'key',
      })
      .upgrade((tx) =>
        tx
          .table<Session, string>('sessions')
          .toCollection()
          .modify((session) => {
            session.updatedAt = session.finishedAt ?? session.startedAt
          }),
      )
    // Version 3 (E26-T1): progress photos. Synced to the account since decision 0027, outside this schema.
    this.version(3).stores({
      sessions: 'id, startedAt, finishedAt, updatedAt',
      settings: 'key',
      photos: 'id, day',
    })
  }
}

export const db = new WorkoutDb()

/**
 * The database the probe below opens. A name of its own, so the probe never creates or
 * upgrades the real one, and nothing has to be deleted to find out whether storage works.
 */
const PROBE_DATABASE = 'workout-tracker-storage-probe'

/**
 * Whether IndexedDB can actually be opened in this context.
 *
 * Reads `globalThis.indexedDB` at call time and probes it, so a missing factory, a factory
 * whose `open` throws (Safari with storage blocked) and one whose open request errors
 * (Firefox private browsing) all resolve `false` instead of throwing at the call site.
 */
export async function isStorageAvailable(): Promise<boolean> {
  const factory: IDBFactory | undefined = globalThis.indexedDB
  if (!factory) return false

  return new Promise<boolean>((resolve) => {
    let request: IDBOpenDBRequest
    try {
      request = factory.open(PROBE_DATABASE)
    } catch {
      // Safari with storage blocked throws from `open` itself.
      resolve(false)
      return
    }
    request.onsuccess = () => {
      try {
        request.result.close()
      } catch {
        // Nothing to close; the probe still proved the factory works.
      }
      resolve(true)
    }
    request.onerror = () => resolve(false)
    request.onblocked = () => resolve(false)
  })
}

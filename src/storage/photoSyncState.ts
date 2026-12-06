import { db } from './db'
import type { Photo } from './photoStore'

/**
 * The photos this device still owes the account (decision 0027): ones added or restored here
 * that have not been uploaded, and ones deleted here whose delete has not reached the server.
 * A local bookkeeping row in `settings`; never synced itself. Call inside a transaction that
 * includes `db.settings`.
 */
export const PHOTO_SYNC_PENDING_KEY = 'photoSyncPending'

export type PhotoSyncPending = { uploads: string[]; deletes: string[] }

export async function readPhotoSyncPending(): Promise<PhotoSyncPending> {
  const value = (await db.settings.get(PHOTO_SYNC_PENDING_KEY))?.value as Partial<PhotoSyncPending> | undefined
  return {
    uploads: Array.isArray(value?.uploads) ? value.uploads.filter((id) => typeof id === 'string') : [],
    deletes: Array.isArray(value?.deletes) ? value.deletes.filter((id) => typeof id === 'string') : [],
  }
}

async function write(pending: PhotoSyncPending): Promise<void> {
  await db.settings.put({ key: PHOTO_SYNC_PENDING_KEY, value: pending })
}

/** These photos now exist here and should be uploaded. */
export async function markPhotoUploads(ids: string[]): Promise<void> {
  const pending = await readPhotoSyncPending()
  await write({
    uploads: [...new Set([...pending.uploads, ...ids])],
    deletes: pending.deletes.filter((id) => !ids.includes(id)),
  })
}

/** These photos were deleted here and the account should delete them too. */
export async function markPhotoDeletes(ids: string[]): Promise<void> {
  const pending = await readPhotoSyncPending()
  await write({
    uploads: pending.uploads.filter((id) => !ids.includes(id)),
    deletes: [...new Set([...pending.deletes, ...ids])],
  })
}

/** The account now has what this device owed for `id`, of the given kind. */
export async function settlePhoto(kind: keyof PhotoSyncPending, id: string): Promise<void> {
  const pending = await readPhotoSyncPending()
  await write({ ...pending, [kind]: pending[kind].filter((other) => other !== id) })
}

/** Every stored photo, for a sync. */
export function allPhotos(): Promise<Photo[]> {
  return db.photos.toArray()
}

/** The ids of every stored photo. */
export function storedPhotoIds(): Promise<string[]> {
  return db.photos.toCollection().primaryKeys()
}

/** Records, in its own transaction, that the account now has what was owed for `id`. */
export function settleOwedPhoto(kind: keyof PhotoSyncPending, id: string): Promise<void> {
  return db.transaction('rw', db.settings, () => settlePhoto(kind, id))
}

/** Removes a photo deleted elsewhere, unless this device owes the account an upload of it. */
export function removeSyncedPhoto(id: string): Promise<boolean> {
  return db.transaction('rw', db.photos, db.settings, async () => {
    if ((await readPhotoSyncPending()).uploads.includes(id)) return false
    await db.photos.delete(id)
    return true
  })
}

/** Stores a photo from the account, unless this device has deleted it since. */
export function storeSyncedPhoto(photo: Photo): Promise<boolean> {
  return db.transaction('rw', db.photos, db.settings, async () => {
    if ((await readPhotoSyncPending()).deletes.includes(photo.id)) return false
    await db.photos.put(photo)
    return true
  })
}

import {
  checkPhotoDataResponse,
  checkPhotoListResponse,
  type PhotoDeleteRequest,
  type PhotoPutRequest,
} from '../contract'
import { decodeBackupPhoto, encodeBackupPhoto, type BackupPhoto } from '../storage/backup'
import type { Photo } from '../storage/photoStore'
import {
  allPhotos,
  readPhotoSyncPending,
  removeSyncedPhoto,
  settleOwedPhoto,
  storeSyncedPhoto,
  storedPhotoIds,
} from '../storage/photoSyncState'

/** One API call: GET when `body` is undefined, POST otherwise. Rejects on any failure. */
export type PhotoApi = <T>(path: string, body?: unknown) => Promise<T>

export type PhotoSyncResult = { uploaded: number; downloaded: number; removed: number }

const ANGLES = ['front', 'side', 'back']

/** The fields of a photo other than its id and bytes, as the account stores them. */
function metaOf(photo: Photo): Record<string, unknown> {
  const { id: _id, data: _data, ...meta } = encodeBackupPhoto(photo)
  return meta
}

/** A stored entry back to a photo, or null when its meta is not one. */
function photoFrom(id: string, meta: Record<string, unknown>, data: string): Photo | null {
  const { day, angle, type, width, height, align, createdAt } = meta
  if (typeof day !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(day)) return null
  if (typeof angle !== 'string' || !ANGLES.includes(angle)) return null
  if (typeof type !== 'string' || typeof width !== 'number' || typeof height !== 'number') return null
  if (typeof createdAt !== 'number') return null
  if (align !== null && (typeof align !== 'object' || align === undefined)) return null
  return decodeBackupPhoto({ ...(meta as Omit<BackupPhoto, 'id' | 'data'>), id, data })
}

/**
 * Brings this device's progress photos and the account's into line (decision 0027): sends the
 * deletes and uploads this device owes, then downloads photos it lacks and removes the ones
 * deleted elsewhere. Rejects on the first failed request; what was settled stays settled.
 */
export async function syncPhotos(api: PhotoApi, now: () => number = Date.now): Promise<PhotoSyncResult> {
  const result: PhotoSyncResult = { uploaded: 0, downloaded: 0, removed: 0 }

  for (const id of (await readPhotoSyncPending()).deletes) {
    await api('/api/photos/delete', { id, updatedAt: now() } satisfies PhotoDeleteRequest)
    await settleOwedPhoto('deletes', id)
  }

  const list = checkPhotoListResponse(await api<unknown>('/api/photos'))
  if (list === null) throw new Error('/api/photos answered a body the app cannot read')
  const remote = new Map(list.photos.map((entry) => [entry.id, entry]))
  const pending = await readPhotoSyncPending()
  const owedUploads = new Set(pending.uploads)
  const owedDeletes = new Set(pending.deletes)

  for (const photo of await allPhotos()) {
    const entry = remote.get(photo.id)
    if (entry !== undefined && !owedUploads.has(photo.id)) continue
    const { data } = encodeBackupPhoto(photo)
    await api('/api/photos', { id: photo.id, updatedAt: now(), meta: metaOf(photo), data } satisfies PhotoPutRequest)
    await settleOwedPhoto('uploads', photo.id)
    remote.set(photo.id, { id: photo.id, updatedAt: now(), deleted: false, meta: metaOf(photo) })
    result.uploaded += 1
  }

  const localIds = new Set(await storedPhotoIds())
  for (const entry of remote.values()) {
    if (entry.deleted) {
      if (!localIds.has(entry.id)) continue
      if (await removeSyncedPhoto(entry.id)) result.removed += 1
      continue
    }
    if (localIds.has(entry.id) || owedDeletes.has(entry.id) || entry.meta === null) continue
    const answer = checkPhotoDataResponse(await api<unknown>(`/api/photos/data?id=${encodeURIComponent(entry.id)}`))
    if (answer === null) throw new Error('/api/photos/data answered a body the app cannot read')
    const photo = photoFrom(entry.id, entry.meta, answer.data)
    if (photo === null) continue
    if (await storeSyncedPhoto(photo)) result.downloaded += 1
  }

  return result
}

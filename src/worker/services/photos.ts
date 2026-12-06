import type { PhotoDeleteRequest, PhotoPutRequest, SyncedPhotoEntry } from '../../contract'
import type { D1Database } from '../d1'
import { deletePhoto, listPhotos, photoData, putPhoto } from '../repositories/photos'

export async function storePhoto(db: D1Database, email: string, photo: PhotoPutRequest): Promise<void> {
  await putPhoto(db, email, { id: photo.id, updatedAt: photo.updatedAt, meta: JSON.stringify(photo.meta), data: photo.data })
}

export async function removePhoto(db: D1Database, email: string, request: PhotoDeleteRequest): Promise<void> {
  await deletePhoto(db, email, request.id, request.updatedAt)
}

export async function photoEntries(db: D1Database, email: string): Promise<SyncedPhotoEntry[]> {
  return (await listPhotos(db, email)).map((row) => ({
    id: row.id,
    updatedAt: row.updated_at,
    deleted: row.deleted !== 0,
    meta: row.deleted !== 0 ? null : (JSON.parse(row.meta) as Record<string, unknown>),
  }))
}

export function photoBytes(db: D1Database, email: string, id: string): Promise<string | null> {
  return photoData(db, email, id)
}

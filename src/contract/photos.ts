import { HttpError } from './index'

/** One progress photo as the account stores it, without its bytes. `meta` is opaque to the Worker. */
export type SyncedPhotoEntry = {
  id: string
  updatedAt: number
  deleted: boolean
  /** The photo's fields other than `id` and `data`; null once deleted. */
  meta: Record<string, unknown> | null
}
export type PhotoListResponse = { photos: SyncedPhotoEntry[] }
export type PhotoDataResponse = { data: string }
export type PhotoPutRequest = { id: string; updatedAt: number; meta: Record<string, unknown>; data: string }
export type PhotoDeleteRequest = { id: string; updatedAt: number }

/** D1 keeps a row under 2 MB; a 1600 px JPEG as base64 is far smaller. */
export const MAX_PHOTO_DATA_CHARS = 1_800_000
const ID_PATTERN = /^[A-Za-z0-9-]{1,64}$/
const BASE64_PATTERN = /^[A-Za-z0-9+/]+={0,2}$/

export function checkPhotoId(id: unknown): string {
  if (typeof id !== 'string' || !ID_PATTERN.test(id)) throw new HttpError(400, 'id must be 1 to 64 letters, digits or dashes')
  return id
}

export function checkPhotoPutRequest(body: unknown): PhotoPutRequest {
  if (!isRecord(body)) throw new HttpError(400, 'body must be a JSON object')
  const id = checkPhotoId(body.id)
  const updatedAt = checkedUpdatedAt(body.updatedAt)
  if (!isRecord(body.meta)) throw new HttpError(400, 'meta must be an object')
  const { data } = body
  if (typeof data !== 'string' || data.length === 0 || data.length > MAX_PHOTO_DATA_CHARS || !BASE64_PATTERN.test(data)) {
    throw new HttpError(400, `data must be base64 of at most ${MAX_PHOTO_DATA_CHARS} characters`)
  }
  return { id, updatedAt, meta: body.meta, data }
}

export function checkPhotoDeleteRequest(body: unknown): PhotoDeleteRequest {
  if (!isRecord(body)) throw new HttpError(400, 'body must be a JSON object')
  return { id: checkPhotoId(body.id), updatedAt: checkedUpdatedAt(body.updatedAt) }
}

/** The answer of GET /api/photos, or null when it is not one. */
export function checkPhotoListResponse(body: unknown): PhotoListResponse | null {
  if (!isRecord(body) || !Array.isArray(body.photos)) return null
  const photos: SyncedPhotoEntry[] = []
  for (const entry of body.photos) {
    if (!isRecord(entry) || typeof entry.id !== 'string' || typeof entry.deleted !== 'boolean') return null
    if (typeof entry.updatedAt !== 'number' || !Number.isFinite(entry.updatedAt)) return null
    if (entry.meta !== null && !isRecord(entry.meta)) return null
    if (!entry.deleted && entry.meta === null) return null
    photos.push({ id: entry.id, updatedAt: entry.updatedAt, deleted: entry.deleted, meta: entry.meta as Record<string, unknown> | null })
  }
  return { photos }
}

/** The answer of GET /api/photos/data, or null when it is not one. */
export function checkPhotoDataResponse(body: unknown): PhotoDataResponse | null {
  if (!isRecord(body) || typeof body.data !== 'string' || body.data === '') return null
  return { data: body.data }
}

function checkedUpdatedAt(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
    throw new HttpError(400, 'updatedAt must be a non-negative number')
  }
  return value
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

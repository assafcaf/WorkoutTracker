import {
  HttpError,
  checkPhotoDeleteRequest,
  checkPhotoId,
  checkPhotoPutRequest,
  type PhotoDataResponse,
  type PhotoListResponse,
} from '../../contract'
import type { Env } from '../env'
import { json, readJsonBody } from '../http'
import { photoBytes, photoEntries, removePhoto, storePhoto } from '../services/photos'

async function answer(run: () => Promise<Response>): Promise<Response> {
  try {
    return await run()
  } catch (error) {
    if (error instanceof HttpError) return json({ error: error.message }, error.status)
    throw error
  }
}

/** GET /api/photos: every photo of the caller without bytes, deleted ones as tombstones. */
export function handleListPhotos(_request: Request, env: Env, email: string): Promise<Response> {
  return answer(async () => json({ photos: await photoEntries(env.DB, email) } satisfies PhotoListResponse))
}

/** GET /api/photos/data?id=…: one live photo's bytes as base64. */
export function handlePhotoData(request: Request, env: Env, email: string): Promise<Response> {
  return answer(async () => {
    const id = checkPhotoId(new URL(request.url).searchParams.get('id'))
    const data = await photoBytes(env.DB, email, id)
    if (data === null) return json({ error: 'not found' }, 404)
    return json({ data } satisfies PhotoDataResponse)
  })
}

/** POST /api/photos: store (or bring back) one photo. */
export function handlePutPhoto(request: Request, env: Env, email: string): Promise<Response> {
  return answer(async () => {
    await storePhoto(env.DB, email, checkPhotoPutRequest(await readJsonBody(request)))
    return json({})
  })
}

/** POST /api/photos/delete: delete one photo, leaving a tombstone. */
export function handleDeletePhoto(request: Request, env: Env, email: string): Promise<Response> {
  return answer(async () => {
    await removePhoto(env.DB, email, checkPhotoDeleteRequest(await readJsonBody(request)))
    return json({})
  })
}

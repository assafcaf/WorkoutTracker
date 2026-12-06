import type { Env } from './env'
import { handleLogin } from './handlers/login'
import { handleMe } from './handlers/me'
import { handleDeletePhoto, handleListPhotos, handlePhotoData, handlePutPhoto } from './handlers/photos'
import { handlePushKey, handleSubscribe, handleUnsubscribe } from './handlers/push'
import { handleCancelRest, handleScheduleRest } from './handlers/restPush'
import { handlePushTest } from './handlers/pushTest'
import { handleReplace } from './handlers/replace'
import { handleSync } from './handlers/sync'

/** Authenticated API routes, keyed `'<METHOD> <path>'`. */
export const apiRoutes: Record<string, (request: Request, env: Env, email: string) => Promise<Response>> = {
  'GET /api/login': handleLogin,
  'DELETE /api/push/rest': handleCancelRest,
  'DELETE /api/push/subscription': handleUnsubscribe,
  'GET /api/me': handleMe,
  'GET /api/photos': handleListPhotos,
  'GET /api/photos/data': handlePhotoData,
  'POST /api/photos': handlePutPhoto,
  'POST /api/photos/delete': handleDeletePhoto,
  'GET /api/push/key': handlePushKey,
  'POST /api/push/rest': handleScheduleRest,
  'POST /api/push/subscription': handleSubscribe,
  'POST /api/push/test': handlePushTest,
  'POST /api/replace': handleReplace,
  'POST /api/sync': handleSync,
}

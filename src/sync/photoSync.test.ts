// @vitest-environment node
import { beforeAll, beforeEach, expect, test } from 'vitest'
import { createHandler } from '../worker/index'
import type { Env } from '../worker/env'
import { CONTRACT_VERSION, VERSION_HEADER } from '../contract'
import { db } from '../storage/db'
import type { Photo } from '../storage/photoStore'
import * as photoStore from '../storage/photoStore'
import { readPhotoSyncPending } from '../storage/photoSyncState'
import { accessKeys, apiRequest, recordingAssets, type AccessKeys } from '../test/access'
import { createFakeD1 } from '../test/fakeD1'
import { syncPhotos, type PhotoApi } from './photoSync'

// `fake-indexeddb/auto` is installed globally in src/test/setup.ts. One IndexedDB stands in for
// every device: `newDevice()` empties it, as a second phone signed into the same account would be.

let access: AccessKeys
let worker: ReturnType<typeof createHandler>
let env: Env

beforeAll(async () => {
  access = await accessKeys()
  worker = createHandler({ keys: access.keys })
})

beforeEach(async () => {
  env = {
    DB: await createFakeD1(),
    ASSETS: recordingAssets(new Response('asset')).assets,
    ACCESS_AUD: '4f2c9a1b7e3d4c5a8b6e0f1d2c3b4a59',
    ACCESS_TEAM_DOMAIN: 'myteam.cloudflareaccess.com',
  }
  await newDevice()
})

async function newDevice(): Promise<void> {
  await db.photos.clear()
  await db.settings.clear()
}

function apiFor(email: string): PhotoApi {
  return async <T>(path: string, body?: unknown): Promise<T> => {
    const token = await access.sign({ email })
    const response = await worker.fetch(
      apiRequest(path, token, {
        method: body === undefined ? 'GET' : 'POST',
        headers: { [VERSION_HEADER]: String(CONTRACT_VERSION), 'content-type': 'application/json' },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      }),
      env,
    )
    if (!response.ok) throw new Error(`${path} answered ${response.status}`)
    return (await response.json()) as T
  }
}

const me = apiFor('me@example.com')

function photo(id: string, day: string, bytes = [0xff, 0xd8, 1, 2, 3]): Photo {
  return {
    id,
    day,
    angle: 'front',
    data: new Uint8Array(bytes).buffer,
    type: 'image/jpeg',
    width: 1200,
    height: 1600,
    align: null,
    createdAt: Date.parse(`${day}T12:00:00Z`),
    mode: 'mirror',
    camera: 'environment',
  }
}

const bytes = (p: Photo | undefined) => Array.from(new Uint8Array(p?.data ?? new ArrayBuffer(0)))

test('a photo taken on one phone reaches another phone signed into the same account', async () => {
  await photoStore.restore(photo('p1', '2026-07-09', [0xff, 0xd8, 9, 8, 7]))

  expect(await syncPhotos(me)).toEqual({ uploaded: 1, downloaded: 0, removed: 0 })
  expect((await readPhotoSyncPending()).uploads).toEqual([])

  await newDevice()
  expect(await syncPhotos(me)).toEqual({ uploaded: 0, downloaded: 1, removed: 0 })
  const arrived = await db.photos.get('p1')
  expect(arrived).toMatchObject({ day: '2026-07-09', angle: 'front', width: 1200, height: 1600, mode: 'mirror', camera: 'environment' })
  expect(bytes(arrived)).toEqual([0xff, 0xd8, 9, 8, 7])
})

test('photos from before sync existed are uploaded even though nothing marked them', async () => {
  await db.photos.put(photo('old', '2026-11-20'))

  expect(await syncPhotos(me)).toMatchObject({ uploaded: 1 })
  expect(await syncPhotos(me)).toEqual({ uploaded: 0, downloaded: 0, removed: 0 })
})

test('a photo deleted on one phone is removed from the account and from the other phone', async () => {
  await photoStore.restore(photo('p1', '2026-07-09'))
  await syncPhotos(me)
  const otherPhone = await db.photos.toArray()

  await photoStore.remove('p1')
  await syncPhotos(me)
  expect(await (await apiFor('me@example.com'))<{ photos: unknown[] }>('/api/photos')).toEqual({
    photos: [expect.objectContaining({ id: 'p1', deleted: true, meta: null })],
  })

  await newDevice()
  await db.photos.bulkPut(otherPhone)
  expect(await syncPhotos(me)).toEqual({ uploaded: 0, downloaded: 0, removed: 1 })
  expect(await db.photos.count()).toBe(0)
})

test('undoing a delete after it reached the account brings the photo back there', async () => {
  const p = photo('p1', '2026-07-09')
  await photoStore.restore(p)
  await syncPhotos(me)
  await photoStore.remove('p1')
  await syncPhotos(me)

  await photoStore.restore(p)
  expect(await syncPhotos(me)).toEqual({ uploaded: 1, downloaded: 0, removed: 0 })
  expect(await db.photos.count()).toBe(1)

  await newDevice()
  expect(await syncPhotos(me)).toMatchObject({ downloaded: 1 })
})

test("one account never sees another account's photos", async () => {
  await photoStore.restore(photo('p1', '2026-07-09'))
  await syncPhotos(me)

  await newDevice()
  expect(await syncPhotos(apiFor('someone@example.com'))).toEqual({ uploaded: 0, downloaded: 0, removed: 0 })
  await expect(apiFor('someone@example.com')('/api/photos/data?id=p1')).rejects.toThrow('404')
})

test('the Worker refuses a photo whose id or bytes are malformed', async () => {
  const put = (body: unknown) => me('/api/photos', body)
  await expect(put({ id: 'bad id!', updatedAt: 1, meta: {}, data: 'AAAA' })).rejects.toThrow('400')
  await expect(put({ id: 'p1', updatedAt: 1, meta: {}, data: 'not base64!' })).rejects.toThrow('400')
  await expect(put({ id: 'p1', updatedAt: 1, meta: [], data: 'AAAA' })).rejects.toThrow('400')
  await expect(me('/api/photos/data?id=')).rejects.toThrow('400')
})

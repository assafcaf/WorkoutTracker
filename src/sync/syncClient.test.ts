import { beforeEach, expect, test, vi } from 'vitest'
import { db, type SettingRow } from '../storage/db'
import { discardSession, getActiveSession, listSessions, logSet } from '../storage/sessionStore'
import {
  getCustomExercises,
  getUserPrograms,
  getWeightStep,
  saveUserProgram,
  setCustomExercises,
  setVolumeBaseline,
  setWeightStep,
} from '../storage/settingsStore'
import type { CustomExercise, Session, SetEntry, UserProgram } from '../types'
import {
  SYNCED_SETTING_KEYS,
  type ReplaceRequest,
  type SyncedSession,
  type SyncedSetting,
  type SyncRequest,
  type SyncResponse,
} from './protocol'
import { createChangeBus } from '../services/changes'
import { createPreferenceService } from '../services/preferences'
import { createSessionService } from '../services/sessions'
import { createSyncService, type SyncResult, type SyncService } from '../services/sync'

// E11-T7: every call below goes through `services.sync`, the only way the UI reaches sync. One
// service per test (built lazily over that test's fake server) so calls made while one runs share
// it; a call passing its own clock gets a service over that clock.
let service: SyncService | null = null
type CallDeps = { fetch: typeof fetch; now?: () => number }

function serviceFor(deps: CallDeps): SyncService {
  if (deps.now) {
    return createSyncService({ now: deps.now, bus: createChangeBus(), storageAvailable: true, fetch: deps.fetch })
  }
  service ??= createSyncService({
    now: () => Date.now(),
    bus: createChangeBus(),
    storageAvailable: true,
    fetch: deps.fetch,
  })
  return service
}

function syncNow(deps: CallDeps): Promise<SyncResult> {
  return serviceFor(deps).syncNow()
}

function replaceRemote(deps: CallDeps): Promise<SyncResult> {
  return serviceFor(deps).replaceRemote()
}

function adoptSignedInAccount(email: string): Promise<void> {
  return serviceFor({ fetch: server.fetch }).adoptAccount(email)
}

function getSyncState() {
  return serviceFor({ fetch: server.fetch }).state()
}

// fake-indexeddb is installed globally in src/test/setup.ts; the real Dexie `db` is used.
beforeEach(async () => {
  await db.open()
  await db.sessions.clear()
  await db.settings.clear()
})

// --- a fake Worker holding the protocol's semantics ------------------------------------------

type Failure = 'network-down' | 'opaqueredirect' | number
type RecordedRequest = { url: string; method: string; init: RequestInit | undefined; body: unknown }
type ServerAccount = {
  seq: number
  sessions: Map<string, { doc: SyncedSession; seq: number }>
  settings: Map<string, { doc: SyncedSetting; seq: number }>
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  })
}

/** What `fetch` hands back for a cross-origin redirect under `redirect: 'manual'`. */
function opaqueRedirectResponse(): Response {
  const response = new Response(null, { status: 200 })
  Object.defineProperties(response, {
    type: { value: 'opaqueredirect' },
    status: { value: 0 },
    ok: { value: false },
    statusText: { value: '' },
  })
  return response
}

class FakeSyncServer {
  /** The account Cloudflare Access has signed the browser into. */
  signedInEmail = 'a@x'
  requests: RecordedRequest[] = []
  /** path -> how that path fails. */
  failures = new Map<string, Failure>()
  /** Runs once, inside the next /api/sync, after the push is stored and before the answer. */
  duringNextSync: (() => Promise<void>) | null = null
  private accounts = new Map<string, ServerAccount>()

  private account(email: string): ServerAccount {
    let account = this.accounts.get(email)
    if (!account) {
      account = { seq: 0, sessions: new Map(), settings: new Map() }
      this.accounts.set(email, account)
    }
    return account
  }

  /** Stores `doc` only when it is newer than the stored copy; a tie keeps the stored copy. */
  private storeSession(account: ServerAccount, doc: SyncedSession): void {
    const stored = account.sessions.get(doc.id)
    if (stored && stored.doc.updatedAt >= doc.updatedAt) return
    account.seq += 1
    account.sessions.set(doc.id, { doc: structuredClone(doc), seq: account.seq })
  }

  private storeSetting(account: ServerAccount, doc: SyncedSetting): void {
    const stored = account.settings.get(doc.key)
    if (stored && stored.doc.updatedAt >= doc.updatedAt) return
    account.seq += 1
    account.settings.set(doc.key, { doc: structuredClone(doc), seq: account.seq })
  }

  seedSession(email: string, doc: SyncedSession): void {
    this.storeSession(this.account(email), doc)
  }

  seedSetting(email: string, doc: SyncedSetting): void {
    this.storeSetting(this.account(email), doc)
  }

  sessionsOf(email: string): SyncedSession[] {
    return [...this.account(email).sessions.values()]
      .map((row) => row.doc)
      .sort((one, other) => one.id.localeCompare(other.id))
  }

  settingsOf(email: string): SyncedSetting[] {
    return [...this.account(email).settings.values()]
      .map((row) => row.doc)
      .sort((one, other) => one.key.localeCompare(other.key))
  }

  syncRequests(): SyncRequest[] {
    return this.requests.filter((r) => r.url === '/api/sync').map((r) => r.body as SyncRequest)
  }

  fetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url =
      typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
    const method = (init?.method ?? 'GET').toUpperCase()
    const body = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined
    this.requests.push({ url, method, init, body })

    const failure = this.failures.get(url)
    if (failure === 'network-down') throw new TypeError('Failed to fetch')
    if (failure === 'opaqueredirect') return opaqueRedirectResponse()
    if (typeof failure === 'number') return jsonResponse({ error: `failed with ${failure}` }, failure)

    const account = this.account(this.signedInEmail)
    if (url === '/api/me') return jsonResponse({ email: this.signedInEmail })

    if (url === '/api/sync' && method === 'POST') {
      const request = body as SyncRequest
      for (const doc of request.sessions) this.storeSession(account, doc)
      for (const doc of request.settings) this.storeSetting(account, doc)
      const hook = this.duringNextSync
      this.duringNextSync = null
      if (hook) await hook()
      const answer: SyncResponse = {
        cursor: account.seq,
        sessions: [...account.sessions.values()]
          .filter((row) => row.seq > request.since)
          .map((row) => structuredClone(row.doc)),
        settings: [...account.settings.values()]
          .filter((row) => row.seq > request.since)
          .map((row) => structuredClone(row.doc)),
      }
      return jsonResponse(answer)
    }

    if (url === '/api/replace' && method === 'POST') {
      const request = body as ReplaceRequest
      account.sessions.clear()
      account.settings.clear()
      for (const doc of request.sessions) this.storeSession(account, doc)
      for (const doc of request.settings) this.storeSetting(account, doc)
      return jsonResponse({ cursor: account.seq })
    }

    return jsonResponse({ error: 'not found' }, 404)
  }
}

// --- fixtures --------------------------------------------------------------------------------

const T0 = 1_700_000_000_000
const HOUR = 60 * 60 * 1_000

function entry(exerciseId: string, setIndex: number, weightKg: number, reps: number): SetEntry {
  return { exerciseId, setIndex, weightKg, reps, loggedAt: T0 + setIndex * 1_000 }
}

function session(id: string, updatedAt: number, entries: SetEntry[] = []): SyncedSession {
  return {
    id,
    programId: 'assaf-ab-2026',
    workoutId: 'A',
    startedAt: T0,
    finishedAt: T0 + HOUR,
    entries,
    updatedAt,
  }
}

async function putLocalSession(doc: Session): Promise<void> {
  await db.sessions.put(doc)
}

async function putLocalSetting(row: SettingRow): Promise<void> {
  await db.settings.put(row)
}

async function localSessions(): Promise<Session[]> {
  return db.sessions.orderBy('id').toArray()
}

async function localSyncedSettings(): Promise<SettingRow[]> {
  const rows = await db.settings.toArray()
  return rows
    .filter((row) => row.key === 'activeProgramId' || row.key === 'gymEquipment')
    .sort((one, other) => one.key.localeCompare(other.key))
}

/** Lets the clock move on, so a write after this is strictly later than one before it. */
function laterTick(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 5))
}

let server: FakeSyncServer
beforeEach(() => {
  server = new FakeSyncServer()
  service = null
})

// --- O9: push local changes, pull newer server rows, keep the cursor ------------------------

test('O9 syncNow asks /api/me first, then posts to /api/sync, both relative, same-origin and with manual redirects', async () => {
  await putLocalSession(session('s1', T0 + 100))

  await syncNow({ fetch: server.fetch })

  expect(server.requests.map((r) => [r.url, r.method])).toEqual([
    ['/api/me', 'GET'],
    ['/api/sync', 'POST'],
    ['/api/photos', 'GET'],
  ])
  for (const request of server.requests) {
    expect(request.init?.credentials).toBe('same-origin')
    expect(request.init?.redirect).toBe('manual')
  }
})

test('O9 a first sync posts every local session and synced setting with since 0', async () => {
  await putLocalSession(session('s1', T0 + 100))
  await putLocalSession(session('s2', T0 + 200))
  await putLocalSetting({ key: 'activeProgramId', value: 'assaf-ab-2026', updatedAt: T0 + 300 })

  await syncNow({ fetch: server.fetch })

  const [request] = server.syncRequests()
  expect(request.since).toBe(0)
  expect(request.sessions.map((s) => s.id).sort()).toEqual(['s1', 's2'])
  expect(request.settings).toEqual([
    { key: 'activeProgramId', value: 'assaf-ab-2026', updatedAt: T0 + 300 },
  ])
  expect(server.sessionsOf('a@x')).toEqual([session('s1', T0 + 100), session('s2', T0 + 200)])
})

test('O9 only activeProgramId and gymEquipment are ever pushed, never bookkeeping or other settings', async () => {
  await putLocalSetting({ key: 'lastExportedAt', value: T0 })
  await putLocalSetting({ key: 'gymEquipment', value: ['barbell'], updatedAt: T0 + 100 })

  await syncNow({ fetch: server.fetch })
  await laterTick()
  await putLocalSetting({ key: 'activeProgramId', value: 'assaf-ab-2026', updatedAt: Date.now() })
  await syncNow({ fetch: server.fetch })

  const pushedKeys = server.syncRequests().flatMap((r) => r.settings.map((s) => s.key))
  expect(pushedKeys.length).toBeGreaterThan(0)
  for (const key of pushedKeys) expect(['activeProgramId', 'gymEquipment']).toContain(key)
})

test('O9 the next sync passes the cursor the last one returned as since', async () => {
  await putLocalSession(session('s1', T0 + 100))
  await putLocalSession(session('s2', T0 + 200))
  // An empty server stores s1 and s2 as seq 1 and 2, so the first answer's cursor is 2.
  await syncNow({ fetch: server.fetch })

  await syncNow({ fetch: server.fetch })

  expect(server.syncRequests().map((r) => r.since)).toEqual([0, 2])
})

test('O9 the next sync pushes only the sessions changed since the last one', async () => {
  await putLocalSession(session('s1', T0 + 100))
  await putLocalSession(session('s2', T0 + 200))
  await syncNow({ fetch: server.fetch })

  await laterTick()
  await logSet('s1', entry('bench', 0, 60, 8))
  await syncNow({ fetch: server.fetch })

  const second = server.syncRequests()[1]
  expect(second.sessions.map((s) => s.id)).toEqual(['s1'])
  expect(second.sessions[0].entries).toEqual([entry('bench', 0, 60, 8)])
})

test('O9 a session another device synced is stored locally as the server holds it', async () => {
  const fromOtherPhone = session('s9', T0 + 500, [entry('squat', 0, 100, 5)])
  server.seedSession('a@x', fromOtherPhone)

  await syncNow({ fetch: server.fetch })

  expect(await localSessions()).toEqual([fromOtherPhone])
})

test('O9 a pulled session newer than the local copy replaces it, keeping the server updatedAt', async () => {
  const newer = session('s1', T0 + 200, [entry('bench', 0, 70, 6)])
  server.seedSession('a@x', newer)
  await putLocalSession(session('s1', T0 + 100, [entry('bench', 0, 60, 8)]))

  await syncNow({ fetch: server.fetch })

  expect(await localSessions()).toEqual([newer])
})

test('O9 a pulled session with the same updatedAt as the local copy leaves the local copy', async () => {
  server.seedSession('a@x', session('s1', T0 + 200, [entry('bench', 0, 70, 6)]))
  const local = session('s1', T0 + 200, [entry('bench', 0, 60, 8)])
  await putLocalSession(local)

  await syncNow({ fetch: server.fetch })

  expect(await localSessions()).toEqual([local])
})

test('O9 a pulled setting newer than the local value replaces it, keeping the server updatedAt', async () => {
  server.seedSetting('a@x', { key: 'activeProgramId', value: 'full-body-starter', updatedAt: T0 + 200 })
  await putLocalSetting({ key: 'activeProgramId', value: 'assaf-ab-2026', updatedAt: T0 + 100 })

  await syncNow({ fetch: server.fetch })

  expect(await localSyncedSettings()).toEqual([
    { key: 'activeProgramId', value: 'full-body-starter', updatedAt: T0 + 200 },
  ])
})

test('O9 a pulled setting with the same updatedAt as the local value leaves the local value', async () => {
  server.seedSetting('a@x', { key: 'gymEquipment', value: ['cable'], updatedAt: T0 + 300 })
  await putLocalSetting({ key: 'gymEquipment', value: ['barbell'], updatedAt: T0 + 300 })

  await syncNow({ fetch: server.fetch })

  expect(await localSyncedSettings()).toEqual([
    { key: 'gymEquipment', value: ['barbell'], updatedAt: T0 + 300 },
  ])
})

test('O22 a Session with added Plans is pushed with them, and one pulled keeps them', async () => {
  const added = [{ exerciseId: 'deadlift', sets: 3, repRange: [8, 12] as [number, number], restSeconds: 90 }]
  await putLocalSession({ ...session('mine', T0 + 100), added })
  server.seedSession('a@x', { ...session('theirs', T0 + 200), added })

  await syncNow({ fetch: server.fetch })

  expect(server.syncRequests()[0].sessions.find((s) => s.id === 'mine')?.added).toEqual(added)
  expect((await localSessions()).find((s) => s.id === 'theirs')?.added).toEqual(added)
})

test('O9 a finished session without updatedAt is pushed and stamped locally with its finishedAt', async () => {
  const { updatedAt: _dropped, ...legacy } = session('old', T0 + 999)
  await putLocalSession(legacy)

  await syncNow({ fetch: server.fetch })

  const expected = { ...legacy, updatedAt: T0 + HOUR }
  expect(server.syncRequests()[0].sessions).toEqual([expected])
  expect(await localSessions()).toEqual([expected])
})

test('O9 an unfinished session without updatedAt is pushed and stamped locally with its startedAt', async () => {
  const { updatedAt: _dropped, ...legacy } = { ...session('open', T0 + 999), finishedAt: null }
  await putLocalSession(legacy)

  await syncNow({ fetch: server.fetch })

  const expected = { ...legacy, updatedAt: T0 }
  expect(server.syncRequests()[0].sessions).toEqual([expected])
  expect(await localSessions()).toEqual([expected])
})

test('O9 a set logged while a sync is in flight is not overwritten by the pulled copy', async () => {
  await putLocalSession(session('s1', T0 + 100))
  server.duringNextSync = async () => {
    await laterTick()
    await logSet('s1', entry('bench', 0, 60, 8))
  }

  await syncNow({ fetch: server.fetch })

  const [stored] = await localSessions()
  expect(stored.entries).toEqual([entry('bench', 0, 60, 8)])
})

test('O9 a set logged while a sync is in flight is pushed by the next sync', async () => {
  await putLocalSession(session('s1', T0 + 100))
  server.duringNextSync = async () => {
    await laterTick()
    await logSet('s1', entry('bench', 0, 60, 8))
  }
  await syncNow({ fetch: server.fetch })

  await syncNow({ fetch: server.fetch })

  expect(server.sessionsOf('a@x').map((s) => s.entries)).toEqual([[entry('bench', 0, 60, 8)]])
})

test('O9 a sync resolves ok at the time now() gives, and getSyncState reports it as lastSyncedAt', async () => {
  await putLocalSession(session('s1', T0 + 100))
  await putLocalSession(session('s2', T0 + 200))
  const at = T0 + 24 * HOUR

  const result = await syncNow({ fetch: server.fetch, now: () => at })

  expect(result).toMatchObject({ status: 'ok', at, pushed: 2 })
  expect((await getSyncState()).lastSyncedAt).toBe(at)
})

test('O9 a syncNow made while one is running shares it: one /api/sync request, one result', async () => {
  await putLocalSession(session('s1', T0 + 100))

  const [first, second] = await Promise.all([
    syncNow({ fetch: server.fetch }),
    syncNow({ fetch: server.fetch }),
  ])

  expect(server.syncRequests()).toHaveLength(1)
  expect(second).toEqual(first)
  expect(first.status).toBe('ok')
})

test('O9 a replaceRemote made while a sync is running returns the running sync', async () => {
  await putLocalSession(session('s1', T0 + 100))

  const [synced, replaced] = await Promise.all([
    syncNow({ fetch: server.fetch }),
    replaceRemote({ fetch: server.fetch }),
  ])

  expect(server.requests.filter((r) => r.url === '/api/replace')).toHaveLength(0)
  expect(replaced).toEqual(synced)
})

test('O9 replaceRemote leaves the server holding exactly the local sessions and synced settings', async () => {
  await syncNow({ fetch: server.fetch })
  server.seedSession('a@x', session('A', T0 + 100))
  server.seedSession('a@x', session('B', T0 + 200))
  await putLocalSession(session('C', T0 + 300))
  await putLocalSetting({ key: 'gymEquipment', value: ['barbell'], updatedAt: T0 + 400 })
  await putLocalSetting({ key: 'lastExportedAt', value: T0 })

  const result = await replaceRemote({ fetch: server.fetch })

  expect(result.status).toBe('ok')
  expect(server.sessionsOf('a@x')).toEqual([session('C', T0 + 300)])
  expect(server.settingsOf('a@x')).toEqual([
    { key: 'gymEquipment', value: ['barbell'], updatedAt: T0 + 400 },
  ])
})

test('O9 the sync after replaceRemote passes the cursor /api/replace returned as since', async () => {
  await syncNow({ fetch: server.fetch })
  await putLocalSession(session('C', T0 + 300))
  await putLocalSession(session('D', T0 + 400))
  // The replace stores C and D on a fresh count: seq 1 and 2, so its cursor is 2.
  await replaceRemote({ fetch: server.fetch })

  await syncNow({ fetch: server.fetch })

  expect(server.syncRequests().map((r) => r.since)).toEqual([0, 2])
})

// --- O10: offline, server errors and an expired sign-in -------------------------------------

async function seedLocalState(): Promise<void> {
  await putLocalSession({ ...session('s1', T0 + 100), finishedAt: null })
  await putLocalSetting({ key: 'activeProgramId', value: 'assaf-ab-2026', updatedAt: T0 + 100 })
  server.seedSession('a@x', session('s9', T0 + 500))
  server.seedSetting('a@x', { key: 'activeProgramId', value: 'full-body-starter', updatedAt: T0 + 600 })
}

test('O10 syncNow resolves offline when fetch rejects', async () => {
  server.failures.set('/api/me', 'network-down')

  expect(await syncNow({ fetch: server.fetch })).toEqual({ status: 'offline' })
})

test('O10 syncNow resolves offline when the network drops on /api/sync', async () => {
  server.failures.set('/api/sync', 'network-down')

  expect(await syncNow({ fetch: server.fetch })).toEqual({ status: 'offline' })
})

test('O10 an offline sync leaves local sessions and synced settings unchanged', async () => {
  await seedLocalState()
  const sessionsBefore = await localSessions()
  const settingsBefore = await localSyncedSettings()
  server.failures.set('/api/sync', 'network-down')

  await syncNow({ fetch: server.fetch })

  expect(await localSessions()).toEqual(sessionsBefore)
  expect(await localSyncedSettings()).toEqual(settingsBefore)
})

test('O10 a set can still be logged after an offline sync', async () => {
  await seedLocalState()
  server.failures.set('/api/me', 'network-down')
  await syncNow({ fetch: server.fetch })

  const updated = await logSet('s1', entry('bench', 0, 60, 8))

  expect(updated.entries).toEqual([entry('bench', 0, 60, 8)])
  expect((await db.sessions.get('s1'))?.entries).toEqual([entry('bench', 0, 60, 8)])
})

test('O10 a change an offline sync could not push is pushed by the next sync', async () => {
  await putLocalSession(session('s1', T0 + 100))
  await syncNow({ fetch: server.fetch })
  await laterTick()
  await logSet('s1', entry('bench', 0, 60, 8))
  server.failures.set('/api/sync', 'network-down')
  await syncNow({ fetch: server.fetch })

  server.failures.clear()
  await syncNow({ fetch: server.fetch })

  expect(server.sessionsOf('a@x').map((s) => s.entries)).toEqual([[entry('bench', 0, 60, 8)]])
})

test('O10 syncNow resolves error with a message when /api/sync answers 503', async () => {
  server.failures.set('/api/sync', 503)

  const result = await syncNow({ fetch: server.fetch })

  expect(result.status).toBe('error')
  expect(result.status === 'error' && result.message.length).toBeGreaterThan(0)
})

test('O10 syncNow resolves error with a message when /api/me answers 500', async () => {
  server.failures.set('/api/me', 500)

  const result = await syncNow({ fetch: server.fetch })

  expect(result.status).toBe('error')
  expect(result.status === 'error' && result.message.length).toBeGreaterThan(0)
  expect(server.syncRequests()).toHaveLength(0)
})

test('O10 a 5xx answer leaves local data unchanged and the next sync resends from the same cursor', async () => {
  await seedLocalState()
  await syncNow({ fetch: server.fetch })
  const sessionsBefore = await localSessions()
  const settingsBefore = await localSyncedSettings()
  const [first] = server.syncRequests()
  server.seedSession('a@x', session('s10', T0 + 700))
  server.failures.set('/api/sync', 502)

  await syncNow({ fetch: server.fetch })

  expect(await localSessions()).toEqual(sessionsBefore)
  expect(await localSyncedSettings()).toEqual(settingsBefore)
  server.failures.clear()
  await syncNow({ fetch: server.fetch })
  const sinces = server.syncRequests().map((r) => r.since)
  expect(first.since).toBe(0)
  expect(sinces[1]).toBe(sinces[2])
  expect(sinces[2]).toBeGreaterThan(0)
})

test('O10 syncNow resolves signed-out when /api/me answers 401', async () => {
  server.failures.set('/api/me', 401)

  expect(await syncNow({ fetch: server.fetch })).toEqual({ status: 'signed-out' })
})

test('O10 syncNow resolves signed-out when /api/sync answers 401', async () => {
  server.failures.set('/api/sync', 401)

  expect(await syncNow({ fetch: server.fetch })).toEqual({ status: 'signed-out' })
})

test('O10 syncNow resolves signed-out when /api/me answers an opaque redirect to the Access login', async () => {
  server.failures.set('/api/me', 'opaqueredirect')

  expect(await syncNow({ fetch: server.fetch })).toEqual({ status: 'signed-out' })
})

test('O10 syncNow resolves signed-out when /api/sync answers an opaque redirect to the Access login', async () => {
  server.failures.set('/api/sync', 'opaqueredirect')

  expect(await syncNow({ fetch: server.fetch })).toEqual({ status: 'signed-out' })
})

test('O10 a signed-out sync leaves local sessions and synced settings unchanged', async () => {
  await seedLocalState()
  const sessionsBefore = await localSessions()
  const settingsBefore = await localSyncedSettings()
  server.failures.set('/api/sync', 'opaqueredirect')

  await syncNow({ fetch: server.fetch })

  expect(await localSessions()).toEqual(sessionsBefore)
  expect(await localSyncedSettings()).toEqual(settingsBefore)
})

// --- O11: the account a device belongs to ---------------------------------------------------

/** Binds this device to a@x through a first sync, then signs the browser into b@x. */
async function deviceOfASignedInAsB(): Promise<void> {
  await putLocalSession(session('a-1', T0 + 100))
  await putLocalSetting({ key: 'gymEquipment', value: ['barbell'], updatedAt: T0 + 100 })
  await syncNow({ fetch: server.fetch })
  server.seedSession('b@x', session('b-1', T0 + 200, [entry('squat', 0, 100, 5)]))
  server.seedSetting('b@x', { key: 'activeProgramId', value: 'full-body-starter', updatedAt: T0 + 200 })
  server.signedInEmail = 'b@x'
  server.requests = []
}

test('O11 a device that has never synced has no accountEmail and no lastSyncedAt', async () => {
  expect(await getSyncState()).toEqual({ accountEmail: null, lastSyncedAt: null })
})

test('O11 a device with no account adopts the first email it sees and pushes what it holds', async () => {
  await putLocalSession(session('s1', T0 + 100))

  await syncNow({ fetch: server.fetch })

  expect((await getSyncState()).accountEmail).toBe('a@x')
  expect(server.sessionsOf('a@x')).toEqual([session('s1', T0 + 100)])
})

test('O11 a device bound to a@x signed in as b@x resolves account-mismatch naming both emails', async () => {
  await deviceOfASignedInAsB()

  expect(await syncNow({ fetch: server.fetch })).toEqual({
    status: 'account-mismatch',
    deviceEmail: 'a@x',
    signedInEmail: 'b@x',
  })
})

test('O11 an account mismatch pushes and pulls nothing', async () => {
  await deviceOfASignedInAsB()
  const sessionsBefore = await localSessions()
  const settingsBefore = await localSyncedSettings()

  await syncNow({ fetch: server.fetch })

  expect(server.requests.filter((r) => r.url !== '/api/me')).toEqual([])
  expect(server.sessionsOf('b@x').map((s) => s.id)).toEqual(['b-1'])
  expect(await localSessions()).toEqual(sessionsBefore)
  expect(await localSyncedSettings()).toEqual(settingsBefore)
})

test('O11 adoptSignedInAccount clears the local sessions and synced settings', async () => {
  await deviceOfASignedInAsB()
  await syncNow({ fetch: server.fetch })

  await adoptSignedInAccount('b@x')

  expect(await localSessions()).toEqual([])
  expect(await localSyncedSettings()).toEqual([])
})

test('O11 adoptSignedInAccount makes the adopted email the device accountEmail', async () => {
  await deviceOfASignedInAsB()
  await syncNow({ fetch: server.fetch })

  await adoptSignedInAccount('b@x')

  expect((await getSyncState()).accountEmail).toBe('b@x')
})

test('O11 the sync after adopting b@x pulls all of b@x data from since 0 and pushes none of a@x', async () => {
  await deviceOfASignedInAsB()
  await syncNow({ fetch: server.fetch })
  await adoptSignedInAccount('b@x')

  const result = await syncNow({ fetch: server.fetch })

  expect(result.status).toBe('ok')
  const [request] = server.syncRequests()
  expect(request).toEqual({ since: 0, sessions: [], settings: [] })
  expect(await localSessions()).toEqual([session('b-1', T0 + 200, [entry('squat', 0, 100, 5)])])
  expect(await localSyncedSettings()).toEqual([
    { key: 'activeProgramId', value: 'full-body-starter', updatedAt: T0 + 200 },
  ])
  expect(server.sessionsOf('b@x').map((s) => s.id)).toEqual(['b-1'])
})

// --- E8-T3 O3: weight steps and the volume baseline are synced settings ----------------------

test('O3 SYNCED_SETTING_KEYS holds weightSteps and volumeBaseline besides activeProgramId and gymEquipment', () => {
  expect([...SYNCED_SETTING_KEYS].sort()).toEqual([
    'activeProgramId',
    'bodyLog',
    'bodyweightOverrides',
    'customExercises',
    'deloadWeek',
    'effortTracking',
    'exerciseNotes',
    'gymEquipment',
    'keepScreenOnDuringRest',
    'plateInventory',
    'progressionLevel',
    'progressionOverrides',
    'progressionState',
    'userPrograms',
    'volumeBaseline',
    'weekStart',
    'weightSteps',
    'workoutReminders',
  ])
})

test('O3 a weight step stored with setWeightStep is pushed by the next syncNow, stamped with the time of the write', async () => {
  vi.spyOn(Date, 'now').mockReturnValue(T0 + 500)
  await setWeightStep('back-squat', 5)
  vi.restoreAllMocks()

  await syncNow({ fetch: server.fetch })

  const [request] = server.syncRequests()
  expect(request.settings).toContainEqual({
    key: 'weightSteps',
    value: { 'back-squat': 5 },
    updatedAt: T0 + 500,
  })
})

test('O3 a volume baseline stored with setVolumeBaseline is pushed by the next syncNow, stamped with the time of the write', async () => {
  vi.spyOn(Date, 'now').mockReturnValue(T0 + 700)
  await setVolumeBaseline({ period: '3m', aggregate: 'max' })
  vi.restoreAllMocks()

  await syncNow({ fetch: server.fetch })

  const [request] = server.syncRequests()
  expect(request.settings).toContainEqual({
    key: 'volumeBaseline',
    value: { period: '3m', aggregate: 'max' },
    updatedAt: T0 + 700,
  })
})

test('O3 a weight step another device synced is stored locally and read by getWeightStep', async () => {
  server.seedSetting('a@x', { key: 'weightSteps', value: { 'back-squat': 2.5 }, updatedAt: T0 + 900 })

  await syncNow({ fetch: server.fetch })

  expect(await getWeightStep('back-squat')).toBe(2.5)
})

// --- E9-T5 O6: User Programs are one synced setting --------------------------------------------

function userProgram(id: string, overrides: Partial<UserProgram> = {}): UserProgram {
  return {
    id,
    name: 'Push pull',
    units: 'kg',
    sessionsPerWeek: 2,
    createdAt: T0,
    workouts: [
      {
        id: 'push',
        name: 'Push',
        exercises: [{ exerciseId: 'bench', sets: 3, repRange: [8, 12], restSeconds: 90 }],
      },
    ],
    ...overrides,
  } as UserProgram
}

test('O6 SYNCED_SETTING_KEYS holds userPrograms', () => {
  expect(SYNCED_SETTING_KEYS).toContain('userPrograms')
})

test('O6 User Programs stored with saveUserProgram are pushed by the next syncNow as one setting, stamped with the time of the write', async () => {
  vi.spyOn(Date, 'now').mockReturnValue(T0 + 500)
  await saveUserProgram(userProgram('my-push-pull'))
  await saveUserProgram(userProgram('my-legs', { name: 'Legs' }))
  vi.restoreAllMocks()

  await syncNow({ fetch: server.fetch })

  const [request] = server.syncRequests()
  expect(request.settings.filter((s) => s.key === 'userPrograms')).toEqual([
    {
      key: 'userPrograms',
      value: [userProgram('my-push-pull'), userProgram('my-legs', { name: 'Legs' })],
      updatedAt: T0 + 500,
    },
  ])
})

test('O6 a second device syncing from 0 reads the same User Programs from getUserPrograms', async () => {
  await saveUserProgram(userProgram('my-push-pull'))
  await saveUserProgram(userProgram('my-hidden', { hidden: true }))
  await syncNow({ fetch: server.fetch })
  // The second device: a fresh store, same account, never synced.
  await db.sessions.clear()
  await db.settings.clear()

  await syncNow({ fetch: server.fetch })

  expect(server.syncRequests()[1].since).toBe(0)
  expect(await getUserPrograms()).toEqual([
    userProgram('my-push-pull'),
    userProgram('my-hidden', { hidden: true }),
  ])
})

test('O6 a newer userPrograms from another device replaces the whole local list, last write wins', async () => {
  await putLocalSetting({
    key: 'userPrograms',
    value: [userProgram('local-only')],
    updatedAt: T0 + 100,
  })
  server.seedSetting('a@x', {
    key: 'userPrograms',
    value: [userProgram('from-other-phone')],
    updatedAt: T0 + 900,
  })

  await syncNow({ fetch: server.fetch })

  expect(await getUserPrograms()).toEqual([userProgram('from-other-phone')])
})

test('O6 an older userPrograms from another device leaves the newer local list', async () => {
  await putLocalSetting({
    key: 'userPrograms',
    value: [userProgram('local-newer')],
    updatedAt: T0 + 900,
  })
  server.seedSetting('a@x', {
    key: 'userPrograms',
    value: [userProgram('from-other-phone')],
    updatedAt: T0 + 100,
  })

  await syncNow({ fetch: server.fetch })

  expect(await getUserPrograms()).toEqual([userProgram('local-newer')])
})

// --- E14-T3 O10: an Exercise note reaches the other device through sync -----------------------

function preferencesAt(now: number) {
  return createPreferenceService({ now: () => now, bus: createChangeBus(), storageAvailable: true })
}

test('O10 a note device A sets is answered by PreferenceService.exerciseNote on device B after A syncs and B syncs', async () => {
  await preferencesAt(T0 + 500).setExerciseNote('back-squat', 'pause at the bottom')
  await syncNow({ fetch: server.fetch })
  // Device B: a fresh store, same account, never synced.
  await db.sessions.clear()
  await db.settings.clear()

  await syncNow({ fetch: server.fetch })

  expect(await preferencesAt(T0 + 900).exerciseNote('back-squat')).toBe('pause at the bottom')
  expect(await preferencesAt(T0 + 900).exerciseNote('bench')).toBeNull()
})

test('O10 the note is pushed as one exerciseNotes setting stamped with the time of the write', async () => {
  await preferencesAt(T0 + 500).setExerciseNote('back-squat', 'pause at the bottom')

  await syncNow({ fetch: server.fetch })

  expect(server.syncRequests()[0].settings).toContainEqual({
    key: 'exerciseNotes',
    value: { 'back-squat': 'pause at the bottom' },
    updatedAt: T0 + 500,
  })
})

test('O10 a note emptied on device A removes the Exercise key on device B, keeping the other notes', async () => {
  const a = preferencesAt(T0 + 500)
  await a.setExerciseNote('back-squat', 'pause at the bottom')
  await a.setExerciseNote('bench', 'feet flat')
  await syncNow({ fetch: server.fetch })
  await preferencesAt(T0 + 600).setExerciseNote('back-squat', '')
  await syncNow({ fetch: server.fetch })
  await db.sessions.clear()
  await db.settings.clear()

  await syncNow({ fetch: server.fetch })

  expect(server.settingsOf('a@x').find((s) => s.key === 'exerciseNotes')?.value).toEqual({
    bench: 'feet flat',
  })
  expect(await preferencesAt(T0 + 900).exerciseNote('back-squat')).toBeNull()
  expect(await preferencesAt(T0 + 900).exerciseNote('bench')).toBe('feet flat')
})

// --- E12-T1 O6: a Session discarded on one device disappears from the other ------------------

/** One device's whole local store, so a test can play two phones over one fake IndexedDB. */
type DeviceStore = { sessions: Session[]; settings: SettingRow[] }

async function saveDevice(): Promise<DeviceStore> {
  return { sessions: await db.sessions.toArray(), settings: await db.settings.toArray() }
}

async function loadDevice(store: DeviceStore): Promise<void> {
  await db.sessions.clear()
  await db.settings.clear()
  await db.sessions.bulkPut(store.sessions)
  await db.settings.bulkPut(store.settings)
  service = null
}

/**
 * Device B holds `shared` and has synced it; device A then syncs from nothing, so both hold it.
 * Resolves with B's store, and leaves A loaded.
 */
async function bothDevicesHold(shared: Session): Promise<DeviceStore> {
  await putLocalSession(shared)
  await syncNow({ fetch: server.fetch })
  const deviceB = await saveDevice()
  await loadDevice({ sessions: [], settings: [] })
  await syncNow({ fetch: server.fetch })
  expect(await localSessions()).toEqual([shared])
  return deviceB
}

const DISCARDED_AT = T0 + 10 * HOUR

test('E12-T1 O6 a finished Session discarded on device A is no longer listed on device B after both sync', async () => {
  const deviceB = await bothDevicesHold(session('shared', T0 + 100, [entry('squat', 0, 100, 5)]))

  await discardSession('shared', DISCARDED_AT)
  await syncNow({ fetch: server.fetch })
  await loadDevice(deviceB)
  expect((await listSessions()).map((stored) => stored.id)).toEqual(['shared'])
  await syncNow({ fetch: server.fetch })

  expect(await listSessions()).toEqual([])
})

test('E12-T1 O6 a Session in progress discarded on device A is no longer active on device B after both sync', async () => {
  const inProgress: Session = { ...session('shared', T0 + 100), finishedAt: null }
  const deviceB = await bothDevicesHold(inProgress)

  await discardSession('shared', DISCARDED_AT)
  await syncNow({ fetch: server.fetch })
  await loadDevice(deviceB)
  expect(await getActiveSession()).toEqual(inProgress)
  await syncNow({ fetch: server.fetch })

  expect(await getActiveSession()).toBeNull()
})

test('E12-T1 O6 the server stores the discarded Session unchanged and device B stores it as sent', async () => {
  const shared = session('shared', T0 + 100, [entry('squat', 0, 100, 5)])
  const deviceB = await bothDevicesHold(shared)
  const discarded = { ...shared, deletedAt: DISCARDED_AT, updatedAt: DISCARDED_AT }

  await discardSession('shared', DISCARDED_AT)
  await syncNow({ fetch: server.fetch })
  expect(server.sessionsOf('a@x')).toEqual([discarded])
  await loadDevice(deviceB)
  await syncNow({ fetch: server.fetch })

  expect(await localSessions()).toEqual([discarded])
})

// --- E15-T3 O5: a Plate inventory reaches the other device through sync -----------------------

test('O5 a Plate inventory device A stores is answered by PreferenceService.plateInventory on device B after A syncs and B syncs', async () => {
  const mine = {
    barKg: 15,
    plates: [
      { kg: 20, pairs: 3 },
      { kg: 5, pairs: 2 },
    ],
  }
  await preferencesAt(T0 + 500).setPlateInventory(mine)
  await syncNow({ fetch: server.fetch })
  // Device B: a fresh store, same account, never synced.
  await db.sessions.clear()
  await db.settings.clear()

  await syncNow({ fetch: server.fetch })

  expect(server.syncRequests()[0].settings).toContainEqual({
    key: 'plateInventory',
    value: mine,
    updatedAt: T0 + 500,
  })
  expect(await preferencesAt(T0 + 900).plateInventory()).toEqual(mine)
})

// --- E16-T1 O3: a Bodyweight override reaches the other device through sync ------------------

test('E16-T1 O3 a Bodyweight override device A sets is answered by PreferenceService.bodyweightOverrides on device B after A syncs and B syncs', async () => {
  await preferencesAt(T0 + 500).setBodyweight('bench-press', true, false)
  await syncNow({ fetch: server.fetch })
  // Device B: a fresh store, same account, never synced.
  await db.sessions.clear()
  await db.settings.clear()

  await syncNow({ fetch: server.fetch })

  expect(server.syncRequests()[0].settings).toContainEqual({
    key: 'bodyweightOverrides',
    value: { 'bench-press': true },
    updatedAt: T0 + 500,
  })
  expect(await preferencesAt(T0 + 900).bodyweightOverrides()).toEqual({ 'bench-press': true })
})

// --- E19-T1 O1: three more settings reach the other device through sync -----------------------

test('E19-T1 O1 weekStart and keepScreenOnDuringRest device A sets are answered on device B after A syncs and B syncs', async () => {
  await preferencesAt(T0 + 500).setWeekStart(6)
  await preferencesAt(T0 + 600).setKeepScreenOnDuringRest(false)
  await syncNow({ fetch: server.fetch })
  await db.sessions.clear()
  await db.settings.clear()

  await syncNow({ fetch: server.fetch })

  const pushed = server.syncRequests()[0].settings
  expect(pushed).toContainEqual({ key: 'weekStart', value: 6, updatedAt: T0 + 500 })
  expect(pushed).toContainEqual({ key: 'keepScreenOnDuringRest', value: false, updatedAt: T0 + 600 })
  expect(await preferencesAt(T0 + 900).weekStart()).toBe(6)
  expect(await preferencesAt(T0 + 900).keepScreenOnDuringRest()).toBe(false)
})

test('E19-T1 O1 customExercises device A stores are read back on device B after A syncs and B syncs', async () => {
  const mine = [
    {
      id: 'custom-1',
      name: 'Cable Row',
      primaryMuscles: ['middle back'],
      secondaryMuscles: ['biceps'],
      equipment: 'cable',
      bodyweight: false,
      weightStep: 2.5,
      createdAt: T0,
    },
  ]
  await setCustomExercises(mine as CustomExercise[], T0 + 500)
  await syncNow({ fetch: server.fetch })
  await db.sessions.clear()
  await db.settings.clear()

  await syncNow({ fetch: server.fetch })

  expect(server.syncRequests()[0].settings).toContainEqual({
    key: 'customExercises',
    value: mine,
    updatedAt: T0 + 500,
  })
  expect(await getCustomExercises()).toEqual(mine)
})

// --- E18-T2 O3: the deload mark reaches the other device through sync -------------------------

test('O3 a deload mark device A sets arrives on device B after A syncs and B syncs, an unmarked one has no field', async () => {
  await putLocalSession(session('marked', T0 + 100))
  await putLocalSession(session('plain', T0 + 100))
  await createSessionService({ now: () => T0 + 200, bus: createChangeBus(), storageAvailable: true }).setDeload('marked', true)
  await syncNow({ fetch: server.fetch })
  await db.sessions.clear()
  await db.settings.clear()

  await syncNow({ fetch: server.fetch })

  const sessions = await localSessions()
  expect(sessions.find((s) => s.id === 'marked')?.deload).toBe(true)
  expect('deload' in (sessions.find((s) => s.id === 'plain') as Session)).toBe(false)
})

// --- E21-T4 O10: the deload week reaches the other device through sync ------------------------

test('E21-T4 O10 deloadWeek device A sets is answered on device B after A syncs and B syncs', async () => {
  await preferencesAt(T0 + 500).setDeloadWeek(1_700_000_000_000)
  await syncNow({ fetch: server.fetch })
  await db.sessions.clear()
  await db.settings.clear()

  await syncNow({ fetch: server.fetch })

  const pushed = server.syncRequests()[0].settings
  expect(pushed).toContainEqual({ key: 'deloadWeek', value: 1_700_000_000_000, updatedAt: T0 + 500 })
  expect(await preferencesAt(T0 + 900).deloadWeek()).toBe(1_700_000_000_000)
})

// --- E22-T2 O4: the body log reaches the other device through sync ----------------------------

test('E22-T2 O4 a body log device A stores is answered by PreferenceService.bodyLog on device B after A syncs and B syncs', async () => {
  const mine = [
    { day: '2023-10-01', weightKg: 80 },
    { day: '2023-10-15', weightKg: 78.5, waistCm: 84 },
  ]
  await preferencesAt(T0 + 500).saveBodyEntry(mine[0])
  await preferencesAt(T0 + 500).saveBodyEntry(mine[1])
  await syncNow({ fetch: server.fetch })
  await db.sessions.clear()
  await db.settings.clear()

  await syncNow({ fetch: server.fetch })

  expect(server.syncRequests()[0].settings).toContainEqual({
    key: 'bodyLog',
    value: mine,
    updatedAt: T0 + 500,
  })
  expect(await preferencesAt(T0 + 900).bodyLog()).toEqual(mine)
})

// --- E24-T2 O4: workout reminders reach the other device through sync -------------------------

test.each([
  ['an object', { time: '18:00', days: [1, 3, 5], timezone: 'Asia/Jerusalem' }],
  ['null (reminders off)', null],
])('E24-T2 O4 workoutReminders set to %s on device A is the value on device B after A syncs and B syncs', async (_n, mine) => {
  await db.settings.put({ key: 'workoutReminders', value: mine, updatedAt: T0 + 500 })
  await syncNow({ fetch: server.fetch })
  // Device B: a fresh store, same account, never synced.
  await db.sessions.clear()
  await db.settings.clear()

  await syncNow({ fetch: server.fetch })

  expect(server.syncRequests()[0].settings).toContainEqual({
    key: 'workoutReminders',
    value: mine,
    updatedAt: T0 + 500,
  })
  expect((await db.settings.get('workoutReminders'))?.value).toEqual(mine)
})

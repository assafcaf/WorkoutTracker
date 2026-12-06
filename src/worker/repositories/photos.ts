import type { D1Database } from '../d1'

export type PhotoRow = { id: string; meta: string; deleted: number; updated_at: number }

/** Stores a photo's bytes and meta, live again even if it was deleted before. */
export async function putPhoto(
  db: D1Database,
  email: string,
  photo: { id: string; updatedAt: number; meta: string; data: string },
): Promise<void> {
  await db
    .prepare(
      `INSERT INTO photos (user, id, meta, data, deleted, updated_at) VALUES (?1, ?2, ?3, ?4, 0, ?5)
       ON CONFLICT (user, id) DO UPDATE
         SET meta = excluded.meta, data = excluded.data, deleted = 0, updated_at = excluded.updated_at`,
    )
    .bind(email, photo.id, photo.meta, photo.data, photo.updatedAt)
    .run()
}

/** Drops a photo's bytes and leaves a tombstone, so other devices remove their copy. */
export async function deletePhoto(db: D1Database, email: string, id: string, updatedAt: number): Promise<void> {
  await db
    .prepare(
      `INSERT INTO photos (user, id, meta, data, deleted, updated_at) VALUES (?1, ?2, '{}', NULL, 1, ?3)
       ON CONFLICT (user, id) DO UPDATE SET data = NULL, deleted = 1, updated_at = excluded.updated_at`,
    )
    .bind(email, id, updatedAt)
    .run()
}

/** Every photo row of the caller, without bytes. */
export async function listPhotos(db: D1Database, email: string): Promise<PhotoRow[]> {
  const { results } = await db
    .prepare('SELECT id, meta, deleted, updated_at FROM photos WHERE user = ?1 ORDER BY id')
    .bind(email)
    .all<PhotoRow>()
  return results
}

/** One live photo's bytes as base64, or null. */
export async function photoData(db: D1Database, email: string, id: string): Promise<string | null> {
  const row = await db
    .prepare('SELECT data FROM photos WHERE user = ?1 AND id = ?2 AND deleted = 0')
    .bind(email, id)
    .first<{ data: string | null }>()
  return row?.data ?? null
}

# 0027. Progress photos sync to the account

Date: 2026-12-06 · Status: accepted · Supersedes the "photos stay on the phone" part of 0026

## Context
Decision 0026 kept progress photos on the phone only. The owner wants their photos in their
account: to add months of older photos from the computer, and so a lost or replaced phone does
not lose them. The account is one Worker and a D1 database behind Cloudflare Access (0007).

## Decision
- **Storage:** a D1 table `photos (user, id, meta, data, deleted, updated_at)`
  (`migrations/0003_photos.sql`). `data` is the phone's already re-encoded JPEG (at most 1600 px,
  no EXIF) as base64, well under D1's 2 MB row limit. `meta` is the photo's other fields as JSON,
  opaque to the Worker. A delete keeps a tombstone row (no bytes) so other devices learn of it.
- **API**, all behind Access like the rest of `/api/*`: `GET /api/photos` (every entry without
  bytes), `GET /api/photos/data?id=`, `POST /api/photos` (store or bring back), and
  `POST /api/photos/delete`.
- **Phone:** photos sync at the end of every successful sync (`src/sync/photoSync.ts`). The phone
  keeps a local bookkeeping row, `photoSyncPending`, of the uploads and deletes it owes; add and
  Undo mark an upload, delete marks a delete, a backup import marks both. A sync sends the owed
  deletes, uploads owed photos and any photo the account lacks, downloads photos it lacks, and
  removes photos deleted elsewhere unless it owes an upload for them. A photo failure never fails
  the sync of sessions and settings; it is retried next time.
- Photos stay out of the seq-cursor protocol of `/api/sync`: they are few, large and written once,
  so a full list each sync is cheap and keeps that protocol unchanged.

## Alternatives rejected
- **R2 for the bytes:** needs R2 turned on for the account; D1 holds a few hundred photos easily.
- **Photos inside `/api/sync`:** one 2 MB body limit for the whole sync, and every row's seq
  bookkeeping for data that never changes after it is taken.

## Consequences
- Photos live in the account as well as on the phone; 0026's privacy note no longer holds.
- Photos can be added from a computer by writing rows to D1; the phone downloads them on its next
  sync.

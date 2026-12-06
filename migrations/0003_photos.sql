-- Progress photos in the account (decision 0027). `meta` is the photo's JSON without its bytes;
-- `data` is the re-encoded JPEG as base64, NULL once the photo is deleted (a tombstone row stays,
-- so other devices learn of the delete).
CREATE TABLE photos (user TEXT NOT NULL, id TEXT NOT NULL, meta TEXT NOT NULL, data TEXT,
  deleted INTEGER NOT NULL DEFAULT 0, updated_at INTEGER NOT NULL, PRIMARY KEY (user, id));

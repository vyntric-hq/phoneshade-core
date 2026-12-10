-- Block lists for the phone's filter, refreshed daily. CI builds and signs them; this
-- server only stores and hands them out. Files are kept by their SHA-256, so a file can be
-- uploaded before the manifest that names it and is never changed in place.
CREATE TABLE shade.filter_list_files (
  sha256 text PRIMARY KEY CHECK (sha256 ~ '^[0-9a-f]{64}$'),
  bytes bytea NOT NULL,
  uploaded_at timestamptz NOT NULL DEFAULT now()
);

-- The one manifest in force: the exact text that was signed, and its signature.
CREATE TABLE shade.filter_list_manifest (
  only_row boolean PRIMARY KEY DEFAULT true CHECK (only_row),
  manifest text NOT NULL,
  signature text NOT NULL,
  issued_at timestamptz NOT NULL,
  published_at timestamptz NOT NULL DEFAULT now()
);

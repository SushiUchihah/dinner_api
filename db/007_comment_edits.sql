-- Comments on posts can be edited by their writer; show "(edited)" when updated_at is set.
ALTER TABLE post_comments ADD COLUMN IF NOT EXISTS updated_at DATETIME NULL;

-- Optional YouTube video for each meal (e.g. https://youtu.be/abc123XYZ_0)
ALTER TABLE recipes ADD COLUMN IF NOT EXISTS video_url VARCHAR(500) NULL;

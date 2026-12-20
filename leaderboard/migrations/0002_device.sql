-- Phones and tablets (typing on the on-screen keyboard) get their own leaderboard.
-- Every race from before this was on a real keyboard.
ALTER TABLE scores ADD COLUMN device TEXT NOT NULL DEFAULT 'desktop';  -- 'desktop' or 'mobile'
CREATE INDEX IF NOT EXISTS scores_top_device ON scores (device, secs, score DESC);
CREATE INDEX IF NOT EXISTS scores_who_device ON scores (initials, device, at DESC);

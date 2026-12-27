-- Professor-assigned course week for an uploaded material (0–30). Optional:
-- unassigned materials are week 0. Idempotent: re-applied every deploy.
ALTER TABLE material ADD COLUMN IF NOT EXISTS week INT NOT NULL DEFAULT 0;
DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'material_week_range') THEN
        ALTER TABLE material ADD CONSTRAINT material_week_range CHECK (week BETWEEN 0 AND 30);
    END IF;
END $$;

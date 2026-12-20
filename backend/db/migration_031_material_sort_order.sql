-- Professor-chosen display order for a course's uploaded materials (UX only).
-- NULL = never reordered; such rows list after ordered ones, oldest first.
-- Nothing graph-related reads this column. Idempotent: re-applied every deploy.
ALTER TABLE material ADD COLUMN IF NOT EXISTS sort_order INT;

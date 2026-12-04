ALTER TABLE cashier_shifts
  ADD COLUMN closing_notes VARCHAR(1000) NULL AFTER closing_actual,
  ADD COLUMN closed_by BIGINT UNSIGNED NULL AFTER closed_at,
  ADD COLUMN reviewed_by BIGINT UNSIGNED NULL AFTER closed_by,
  ADD COLUMN reviewed_at TIMESTAMP NULL AFTER reviewed_by,
  ADD COLUMN investigation_notes VARCHAR(2000) NULL AFTER reviewed_at,
  ADD CONSTRAINT fk_shift_closed_by FOREIGN KEY (closed_by) REFERENCES users(id),
  ADD CONSTRAINT fk_shift_reviewed_by FOREIGN KEY (reviewed_by) REFERENCES users(id);

UPDATE cashier_shifts SET closed_by = cashier_id WHERE status = 'closed' AND closed_by IS NULL;

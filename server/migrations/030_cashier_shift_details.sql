ALTER TABLE cashier_shifts
  ADD COLUMN opening_notes VARCHAR(1000) NULL AFTER opening_cash;

ALTER TABLE cash_movements
  ADD COLUMN reference VARCHAR(100) NULL AFTER description;

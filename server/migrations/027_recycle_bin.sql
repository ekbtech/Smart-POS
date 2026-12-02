ALTER TABLE products
  ADD COLUMN deleted_at DATETIME(3) NULL AFTER is_active,
  ADD COLUMN deleted_by BIGINT UNSIGNED NULL AFTER deleted_at,
  ADD COLUMN deleted_was_active BOOLEAN NULL AFTER deleted_by,
  ADD INDEX idx_products_deleted_at (deleted_at),
  ADD CONSTRAINT fk_products_deleted_by FOREIGN KEY (deleted_by) REFERENCES users(id);

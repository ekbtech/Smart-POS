ALTER TABLE mpesa_payment_requests
  MODIFY COLUMN status ENUM(
    'created', 'requesting', 'pending', 'verifying', 'paid_pending_confirmation', 'confirming',
    'succeeded', 'failed', 'unknown', 'cancelled'
  ) NOT NULL DEFAULT 'created',
  ADD COLUMN payment_method ENUM('stk_push', 'c2b_direct') NOT NULL DEFAULT 'stk_push' AFTER status,
  ADD COLUMN account_reference VARCHAR(20) NULL AFTER phone,
  ADD COLUMN confirmed_by BIGINT UNSIGNED NULL AFTER sale_id,
  ADD COLUMN confirmed_at DATETIME NULL AFTER confirmed_by,
  ADD UNIQUE KEY uq_mpesa_account_reference (account_reference),
  ADD INDEX idx_mpesa_branch_method_status (branch_id, payment_method, status, created_at),
  ADD CONSTRAINT fk_mpesa_confirmed_by FOREIGN KEY (confirmed_by) REFERENCES users(id);

CREATE TABLE mpesa_c2b_payments (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  transaction_code VARCHAR(32) NOT NULL,
  business_shortcode VARCHAR(20) NOT NULL,
  amount DECIMAL(12,2) NOT NULL,
  account_reference VARCHAR(32) NOT NULL DEFAULT '',
  phone VARCHAR(12) NULL,
  transaction_time CHAR(14) NULL,
  branch_id BIGINT UNSIGNED NULL,
  payment_request_id CHAR(36) NULL,
  status ENUM('unmatched', 'matched', 'confirmed') NOT NULL DEFAULT 'unmatched',
  matched_by BIGINT UNSIGNED NULL,
  matched_at DATETIME NULL,
  confirmed_at DATETIME NULL,
  received_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY uq_mpesa_c2b_transaction_code (transaction_code),
  UNIQUE KEY uq_mpesa_c2b_payment_request (payment_request_id),
  INDEX idx_mpesa_c2b_branch_status (branch_id, status, received_at),
  INDEX idx_mpesa_c2b_reference (account_reference, amount),
  CONSTRAINT fk_mpesa_c2b_branch FOREIGN KEY (branch_id) REFERENCES branches(id),
  CONSTRAINT fk_mpesa_c2b_payment_request FOREIGN KEY (payment_request_id) REFERENCES mpesa_payment_requests(id),
  CONSTRAINT fk_mpesa_c2b_matched_by FOREIGN KEY (matched_by) REFERENCES users(id),
  CONSTRAINT chk_mpesa_c2b_amount CHECK (amount > 0)
) ENGINE=InnoDB;

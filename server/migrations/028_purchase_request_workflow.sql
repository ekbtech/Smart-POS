CREATE TABLE purchase_requests (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  request_number VARCHAR(40) NOT NULL UNIQUE,
  branch_id BIGINT UNSIGNED NOT NULL,
  supplier_id BIGINT UNSIGNED NOT NULL,
  requested_by BIGINT UNSIGNED NOT NULL,
  status ENUM('draft', 'pending_approval', 'approved', 'rejected', 'ordered', 'partially_received', 'fully_received', 'cancelled')
    NOT NULL DEFAULT 'draft',
  notes VARCHAR(1000) NULL,
  subtotal DECIMAL(12,2) NOT NULL DEFAULT 0,
  discount DECIMAL(12,2) NOT NULL DEFAULT 0,
  tax DECIMAL(12,2) NOT NULL DEFAULT 0,
  total DECIMAL(12,2) NOT NULL DEFAULT 0,
  submitted_at DATETIME(3) NULL,
  reviewed_by BIGINT UNSIGNED NULL,
  reviewed_at DATETIME(3) NULL,
  rejection_reason VARCHAR(1000) NULL,
  admin_comments VARCHAR(1000) NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  INDEX idx_purchase_requests_branch_status (branch_id, status, created_at),
  INDEX idx_purchase_requests_requester (requested_by, created_at),
  CONSTRAINT fk_purchase_requests_branch FOREIGN KEY (branch_id) REFERENCES branches(id),
  CONSTRAINT fk_purchase_requests_supplier FOREIGN KEY (supplier_id) REFERENCES suppliers(id),
  CONSTRAINT fk_purchase_requests_requester FOREIGN KEY (requested_by) REFERENCES users(id),
  CONSTRAINT fk_purchase_requests_reviewer FOREIGN KEY (reviewed_by) REFERENCES users(id),
  CONSTRAINT chk_purchase_requests_amounts CHECK (subtotal >= 0 AND discount >= 0 AND tax >= 0 AND total >= 0)
) ENGINE=InnoDB;

CREATE TABLE purchase_request_items (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  request_id BIGINT UNSIGNED NOT NULL,
  product_id BIGINT UNSIGNED NULL,
  sku_snapshot VARCHAR(80) NOT NULL,
  name_snapshot VARCHAR(180) NOT NULL,
  unit_snapshot VARCHAR(30) NOT NULL,
  requested_quantity DECIMAL(12,3) NOT NULL,
  unit_cost DECIMAL(12,2) NOT NULL,
  tax_rate DECIMAL(5,2) NOT NULL DEFAULT 0,
  line_subtotal DECIMAL(12,2) NOT NULL,
  discount_amount DECIMAL(12,2) NOT NULL DEFAULT 0,
  tax_amount DECIMAL(12,2) NOT NULL DEFAULT 0,
  line_total DECIMAL(12,2) NOT NULL,
  UNIQUE KEY uq_purchase_request_product (request_id, product_id),
  INDEX idx_purchase_request_items_product (product_id),
  CONSTRAINT fk_purchase_request_items_request FOREIGN KEY (request_id) REFERENCES purchase_requests(id),
  CONSTRAINT fk_purchase_request_items_product FOREIGN KEY (product_id) REFERENCES products(id) ON DELETE SET NULL,
  CONSTRAINT chk_purchase_request_items_quantity CHECK (requested_quantity > 0),
  CONSTRAINT chk_purchase_request_items_cost CHECK (unit_cost >= 0),
  CONSTRAINT chk_purchase_request_items_tax CHECK (tax_rate >= 0 AND tax_rate <= 100),
  CONSTRAINT chk_purchase_request_items_amounts CHECK (
    line_subtotal >= 0 AND discount_amount >= 0 AND discount_amount <= line_subtotal
    AND tax_amount >= 0 AND line_total >= 0
  )
) ENGINE=InnoDB;

ALTER TABLE purchase_orders
  MODIFY status ENUM('draft', 'ordered', 'partially_received', 'received', 'fully_received', 'cancelled')
    NOT NULL DEFAULT 'draft',
  ADD COLUMN purchase_request_id BIGINT UNSIGNED NULL AFTER created_by,
  ADD UNIQUE KEY uq_purchase_orders_request (purchase_request_id),
  ADD CONSTRAINT fk_purchase_orders_request FOREIGN KEY (purchase_request_id) REFERENCES purchase_requests(id);

ALTER TABLE goods_received_notes
  ADD COLUMN idempotency_key VARCHAR(80) NULL AFTER reference,
  ADD COLUMN payload_hash CHAR(64) NULL AFTER idempotency_key,
  ADD UNIQUE KEY uq_grn_order_idempotency (purchase_order_id, idempotency_key);

CREATE TABLE purchase_approvals (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  request_id BIGINT UNSIGNED NOT NULL,
  purchase_order_id BIGINT UNSIGNED NULL,
  approver_id BIGINT UNSIGNED NOT NULL,
  decision ENUM('approved', 'rejected') NOT NULL,
  comments VARCHAR(1000) NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY uq_purchase_approval_request (request_id),
  CONSTRAINT fk_purchase_approvals_request FOREIGN KEY (request_id) REFERENCES purchase_requests(id),
  CONSTRAINT fk_purchase_approvals_order FOREIGN KEY (purchase_order_id) REFERENCES purchase_orders(id),
  CONSTRAINT fk_purchase_approvals_approver FOREIGN KEY (approver_id) REFERENCES users(id)
) ENGINE=InnoDB;

CREATE TABLE purchase_audit_logs (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  request_id BIGINT UNSIGNED NULL,
  purchase_order_id BIGINT UNSIGNED NULL,
  goods_received_note_id BIGINT UNSIGNED NULL,
  actor_id BIGINT UNSIGNED NOT NULL,
  action VARCHAR(60) NOT NULL,
  details JSON NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  INDEX idx_purchase_audit_request (request_id, created_at),
  INDEX idx_purchase_audit_order (purchase_order_id, created_at),
  CONSTRAINT fk_purchase_audit_request FOREIGN KEY (request_id) REFERENCES purchase_requests(id),
  CONSTRAINT fk_purchase_audit_order FOREIGN KEY (purchase_order_id) REFERENCES purchase_orders(id),
  CONSTRAINT fk_purchase_audit_grn FOREIGN KEY (goods_received_note_id) REFERENCES goods_received_notes(id),
  CONSTRAINT fk_purchase_audit_actor FOREIGN KEY (actor_id) REFERENCES users(id)
) ENGINE=InnoDB;

CREATE TABLE purchase_request_notifications (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  recipient_user_id BIGINT UNSIGNED NOT NULL,
  request_id BIGINT UNSIGNED NOT NULL,
  event_type ENUM('submitted', 'edited', 'approved', 'rejected', 'order_ready', 'received') NOT NULL,
  message VARCHAR(500) NOT NULL,
  read_at DATETIME(3) NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  INDEX idx_purchase_notifications_recipient (recipient_user_id, read_at, created_at),
  CONSTRAINT fk_purchase_notifications_user FOREIGN KEY (recipient_user_id) REFERENCES users(id),
  CONSTRAINT fk_purchase_notifications_request FOREIGN KEY (request_id) REFERENCES purchase_requests(id)
) ENGINE=InnoDB;

INSERT INTO modules (id, name, route, sort_order)
VALUES ('stock_receiving', 'Stock Receiving', '/purchases', 61)
ON DUPLICATE KEY UPDATE name=VALUES(name), route=VALUES(route), sort_order=VALUES(sort_order);

INSERT INTO role_permissions (role_id, module_id, allowed)
SELECT r.id, 'stock_receiving', TRUE
FROM roles r WHERE r.name IN ('admin', 'manager', 'inventory_manager', 'procurement_officer')
ON DUPLICATE KEY UPDATE allowed=TRUE;

INSERT INTO role_permissions (role_id, module_id, allowed)
SELECT r.id, 'purchases', TRUE
FROM roles r WHERE r.name='cashier'
ON DUPLICATE KEY UPDATE allowed=TRUE;

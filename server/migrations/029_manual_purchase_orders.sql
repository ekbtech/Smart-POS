ALTER TABLE purchase_requests
  MODIFY supplier_id BIGINT UNSIGNED NULL,
  ADD COLUMN request_type ENUM('purchase_request', 'manual_order') NOT NULL DEFAULT 'purchase_request'
    AFTER request_number;

ALTER TABLE purchase_orders
  MODIFY supplier_id BIGINT UNSIGNED NULL,
  MODIFY status ENUM(
    'draft', 'pending_approval', 'approved', 'rejected', 'ordered',
    'partially_received', 'received', 'fully_received', 'cancelled'
  ) NOT NULL DEFAULT 'draft';

ALTER TABLE purchase_request_notifications
  MODIFY event_type ENUM('submitted', 'edited', 'approved', 'rejected', 'order_ready', 'received', 'completed')
    NOT NULL;

CREATE TABLE idle_screen_settings (
  id TINYINT UNSIGNED NOT NULL PRIMARY KEY,
  company_name VARCHAR(150) NOT NULL DEFAULT 'Smart POS',
  logo_data_url MEDIUMTEXT NULL,
  idle_timeout_seconds SMALLINT UNSIGNED NOT NULL DEFAULT 300,
  background ENUM('evergreen', 'midnight', 'ocean', 'warm') NOT NULL DEFAULT 'evergreen',
  updated_by BIGINT UNSIGNED NULL,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  CONSTRAINT fk_idle_screen_settings_updated_by FOREIGN KEY (updated_by) REFERENCES users(id),
  CONSTRAINT chk_idle_screen_settings_singleton CHECK (id = 1),
  CONSTRAINT chk_idle_screen_timeout CHECK (idle_timeout_seconds BETWEEN 30 AND 3600)
) ENGINE=InnoDB;

INSERT INTO idle_screen_settings (id, company_name, idle_timeout_seconds) VALUES (1, 'Smart POS', 300);

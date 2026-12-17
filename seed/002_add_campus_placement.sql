-- Adds Campus Placement module tables to an already-deployed database.
-- Run once via phpMyAdmin (SQL tab) or: mysql -u <user> -p <db> < seed/migrations/002_add_campus_placement.sql

SET NAMES utf8mb4;

-- ------------------------------------------------------------
-- 11. placement_companies
-- Companies willing to hold campus placement drives, added by the
-- Directorate (Placement Cell / Director). Visible to targeted JDs/ITIs.
-- ------------------------------------------------------------
CREATE TABLE IF NOT EXISTS placement_companies (
    id                  VARCHAR(100)  NOT NULL PRIMARY KEY,
    company_name        VARCHAR(500)  NOT NULL,
    sector              VARCHAR(200)  DEFAULT NULL,
    location            VARCHAR(500)  DEFAULT NULL,
    contact_person      VARCHAR(255)  DEFAULT NULL,
    contact_phone       VARCHAR(50)   DEFAULT NULL,
    contact_email       VARCHAR(255)  DEFAULT NULL,
    trades_required     JSON          DEFAULT NULL,
    vacancies           INT           DEFAULT NULL,
    eligibility         TEXT          DEFAULT NULL,
    salary_package      VARCHAR(255)  DEFAULT NULL,
    drive_mode          VARCHAR(30)   DEFAULT 'CAMPUS',
    drive_from          DATE          DEFAULT NULL,
    drive_to            DATE          DEFAULT NULL,
    data_deadline       DATE          DEFAULT NULL,
    remarks             TEXT          DEFAULT NULL,
    target_scope        VARCHAR(20)   NOT NULL DEFAULT 'ALL',
    target_zones        JSON          DEFAULT NULL,
    target_unit_ids     JSON          DEFAULT NULL,
    status              VARCHAR(20)   NOT NULL DEFAULT 'OPEN',
    created_by          VARCHAR(255)  DEFAULT NULL,
    created_at          DATETIME      DEFAULT CURRENT_TIMESTAMP,
    updated_at          DATETIME      DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    KEY idx_pc_status (status)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- ------------------------------------------------------------
-- 12. placement_submissions
-- Placement data from an ITI for one company: drive date, trainees
-- appeared, offer letters issued. One row per (company, ITI); re-save updates it.
-- ------------------------------------------------------------
CREATE TABLE IF NOT EXISTS placement_submissions (
    id                      VARCHAR(150)  NOT NULL PRIMARY KEY,
    company_id              VARCHAR(100)  NOT NULL,
    field_unit_id           VARCHAR(50)   NOT NULL,
    field_unit_name         VARCHAR(500)  DEFAULT NULL,
    zone                    VARCHAR(100)  DEFAULT NULL,
    district                VARCHAR(100)  DEFAULT NULL,
    drive_date              DATE          DEFAULT NULL,
    trainees_appeared       INT           NOT NULL DEFAULT 0,
    offer_letters_issued    INT           NOT NULL DEFAULT 0,
    submitted_by            VARCHAR(255)  DEFAULT NULL,
    created_at              DATETIME      DEFAULT CURRENT_TIMESTAMP,
    updated_at              DATETIME      DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    UNIQUE KEY uq_ps_company_unit (company_id, field_unit_id),
    KEY idx_ps_unit (field_unit_id),
    CONSTRAINT fk_ps_company FOREIGN KEY (company_id) REFERENCES placement_companies(id)
        ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT fk_ps_field_unit FOREIGN KEY (field_unit_id) REFERENCES field_units(id)
        ON DELETE CASCADE ON UPDATE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

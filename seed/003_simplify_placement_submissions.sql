-- Run ONLY if you already ran the first version of 002_add_campus_placement.sql.
-- Simplifies placement_submissions to: drive date, trainees appeared, offer letters issued.
-- (Any trainee-wise data entered earlier is discarded.)

ALTER TABLE placement_submissions
    DROP COLUMN drive_held,
    DROP COLUMN trainees,
    DROP COLUMN remarks,
    CHANGE COLUMN trainees_participated trainees_appeared INT NOT NULL DEFAULT 0,
    ADD COLUMN offer_letters_issued INT NOT NULL DEFAULT 0 AFTER trainees_appeared;

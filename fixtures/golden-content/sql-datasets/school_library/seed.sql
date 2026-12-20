-- Deterministic seed data for school_library
INSERT INTO students (student_id, name, class_code, form_level) VALUES
  ('S001', 'Chan Tai Man', '5A', 5),
  ('S002', 'Wong Siu Ling', '5A', 5),
  ('S003', 'Lee Ka Ho', '5B', 5),
  ('S004', 'Cheung Wing Yan', '6A', 6),
  ('S005', 'Ho Chun Kit', '6B', 6);

INSERT INTO books (book_id, title, category, publish_year) VALUES
  ('B01', 'Relational Database Design', 'Computing', 2023),
  ('B02', 'Discrete Mathematics Basics', 'Mathematics', 2021),
  ('B03', 'Modern Web Architecture', 'Computing', 2024),
  ('B04', 'Hong Kong History Readings', 'Humanities', 2020),
  ('B05', 'Algorithms in Practice', 'Computing', 2022);

INSERT INTO loans (loan_id, student_id, book_id, loan_date, return_date) VALUES
  (1, 'S001', 'B01', '2026-09-02', '2026-09-12'),
  (2, 'S001', 'B03', '2026-09-15', NULL),
  (3, 'S002', 'B01', '2026-09-18', '2026-09-25'),
  (4, 'S002', 'B02', '2026-10-01', NULL),
  (5, 'S004', 'B04', '2026-10-03', '2026-10-10'),
  (6, 'S004', 'B05', '2026-10-11', NULL);

-- School Library 3-Table Dataset (HKDSE ICT E-2A SQL Practice)
PRAGMA foreign_keys = ON;

CREATE TABLE students (
  student_id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  class_code TEXT NOT NULL,
  form_level INTEGER NOT NULL CHECK (form_level BETWEEN 1 AND 6)
);

CREATE TABLE books (
  book_id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  category TEXT NOT NULL,
  publish_year INTEGER NOT NULL
);

CREATE TABLE loans (
  loan_id INTEGER PRIMARY KEY,
  student_id TEXT NOT NULL,
  book_id TEXT NOT NULL,
  loan_date TEXT NOT NULL,
  return_date TEXT,
  FOREIGN KEY (student_id) REFERENCES students(student_id),
  FOREIGN KEY (book_id) REFERENCES books(book_id)
);

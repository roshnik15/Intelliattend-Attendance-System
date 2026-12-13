-- IntelliAttend schema for Supabase (PostgreSQL).
-- Run this in Supabase: SQL Editor -> New query -> paste -> Run.
-- (The Flask backend also creates these tables automatically on first start.)

create table if not exists users (
    id serial primary key,
    name varchar(120) not null,
    email varchar(200) not null unique,
    password_hash varchar(300) not null,
    role varchar(10) not null check (role in ('teacher', 'student')),
    roll_no varchar(50),
    created_at timestamp default now()
);

create table if not exists courses (
    id serial primary key,
    name varchar(150) not null,
    code varchar(30) not null,
    join_code varchar(12) not null unique,
    teacher_id integer not null references users(id),
    created_at timestamp default now()
);

create table if not exists enrollments (
    id serial primary key,
    course_id integer not null references courses(id),
    student_id integer not null references users(id),
    joined_at timestamp default now(),
    unique (course_id, student_id)
);

-- Embeddings only (JSON arrays). Never store raw face photos or voice recordings.
create table if not exists biometrics (
    id serial primary key,
    student_id integer not null unique references users(id),
    face_embedding text,
    voice_embedding text,
    updated_at timestamp default now()
);

create table if not exists class_sessions (
    id serial primary key,
    course_id integer not null references courses(id),
    started_at timestamp default now(),
    ended_at timestamp,
    is_active boolean default true
);

create table if not exists attendance (
    id serial primary key,
    session_id integer not null references class_sessions(id),
    student_id integer not null references users(id),
    status varchar(10) not null check (status in ('present', 'absent')),
    confidence double precision,
    method varchar(20),
    marked_at timestamp default now(),
    unique (session_id, student_id)  -- prevents duplicate attendance
);

create index if not exists idx_attendance_student on attendance(student_id);
create index if not exists idx_sessions_course on class_sessions(course_id);

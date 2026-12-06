-- The website server's store: each enquiry from the website, kept until someone has been told of it and after.

create table enquiries (
  id               text primary key,
  received_at      text not null,
  name             text not null check (length(name) between 1 and 200),
  email            text not null check (length(email) between 3 and 320),
  company          text not null check (length(company) between 1 and 200),
  role             text check (role is null or length(role) <= 200),
  interest         text not null check (interest in ('demonstration', 'pilot', 'other')),
  message          text check (message is null or length(message) <= 4000),
  -- Whether, and when, the team was told by email; how many tries, and the last failure's kind (never its content).
  notified_at      text,
  notify_attempts  integer not null default 0,
  last_error       text
);

create index enquiries_pending on enquiries (notified_at, received_at);

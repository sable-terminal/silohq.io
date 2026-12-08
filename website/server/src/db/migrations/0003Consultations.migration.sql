-- Complimentary consultations booked from the website (8 Dec 2026): who booked, about what, from where, and the booking
-- the scheduling provider (Cal.com) made. One consultation per email address at a time: a cancelled one frees it.

create table consultations (
  id                 text primary key,
  received_at        text not null,
  name               text not null check (length(name) between 1 and 200),
  email              text not null check (length(email) between 3 and 320),
  company            text not null check (length(company) between 1 and 200),
  job_title          text not null check (length(job_title) between 1 and 200),
  topic              text not null check (length(topic) between 1 and 60),
  message            text not null check (length(message) between 1 and 2000),
  industry           text check (industry is null or length(industry) <= 60),
  origin_page        text check (origin_page is null or length(origin_page) <= 200),
  -- The campaign tags the person arrived with (utm_source and the rest), as JSON; null when there were none.
  campaign           text check (campaign is null or length(campaign) <= 1000),
  marketing_consent  integer not null default 0 check (marketing_consent in (0, 1)),
  attendee_time_zone text not null check (length(attendee_time_zone) between 1 and 64),
  start_at           text not null,
  end_at             text,
  -- reserving: held while the provider is asked; booked and rescheduled: the provider confirmed it; unconfirmed: the
  -- provider took it but has not confirmed it; cancelled: no longer happening.
  status             text not null check (status in ('reserving', 'booked', 'rescheduled', 'unconfirmed', 'cancelled')),
  provider_uid       text,
  -- Which of the team's hosts it is with (their key in CALCOM_HOSTS), for sharing consultations between them.
  host_key           text check (host_key is null or length(host_key) <= 40),
  host_name          text,
  host_email         text,
  updated_at         text not null,
  notified_at        text,
  notify_attempts    integer not null default 0,
  last_error         text
);

create unique index consultations_one_per_email on consultations (lower(email)) where status <> 'cancelled';
create unique index consultations_provider_uid on consultations (provider_uid) where provider_uid is not null;
create index consultations_pending on consultations (notified_at, received_at);

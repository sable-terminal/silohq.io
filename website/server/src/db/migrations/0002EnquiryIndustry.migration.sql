-- The industry an enquiry came from (8 Dec 2026): the industry page the person started on, or the one they chose in the
-- form; null when none was given. Kept so enquiries can be counted by industry, never for anything else.

alter table enquiries add column industry text check (industry is null or length(industry) <= 60);

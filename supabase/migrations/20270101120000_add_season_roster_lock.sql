-- A locked roster is closed to player signups. The route enforces that; admins edit a locked roster.
alter table public.seasons add column roster_locked boolean not null default false;

-- The window in which a roster can change at all: an UPCOMING season, or a live one whose regular
-- season has no played match.
create or replace function public.enforce_season_players_upcoming()
returns trigger
language plpgsql
set search_path = public
as $function$
declare
  v_status season_status_type;
  v_season_id integer;
begin
  v_season_id := coalesce(new.season_id, old.season_id);
  -- The season row is the lock every season-wide write takes.
  perform 1 from public.seasons where id = v_season_id for update;
  select status into v_status from public.season_phases where season_id = v_season_id and phase = 'regular';
  if v_status is distinct from 'UPCOMING' and (
    v_status is distinct from 'ACTIVE'
    or exists (
      select 1 from public.matches m
      join public.weeks w on w.id = m.week_id
      where w.season_id = v_season_id and w.phase = 'regular' and m.final_score is not null
    )
  ) then
    raise exception 'Roster can only be edited until the season''s first match is played';
  end if;
  return coalesce(new, old);
end;
$function$;

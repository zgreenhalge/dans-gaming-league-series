-- A league match's `is_playoff_game` says the same as its week's phase: the leaderboard view and the
-- gauntlet reads select matches by the flag, and the schedule reads select weeks by the phase. A write
-- that would make them disagree is refused. A scrim match has no week (`matches_scrim_not_playoff`
-- covers its flag).
create function public.enforce_match_playoff_flag()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if new.week_id is not null
    and new.is_playoff_game is distinct from (select phase = 'playoffs' from weeks where id = new.week_id)
  then
    raise exception 'match-playoff-flag-mismatch: is_playoff_game disagrees with the phase of week %', new.week_id
      using errcode = '23514';
  end if;
  return new;
end;
$$;

create trigger matches_enforce_playoff_flag
before insert or update of week_id, is_playoff_game on public.matches
for each row execute function public.enforce_match_playoff_flag();

create function public.enforce_week_phase_matches()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if exists (
    select 1 from matches
    where week_id = new.id and is_playoff_game is distinct from (new.phase = 'playoffs')
  ) then
    raise exception 'week-phase-mismatch: week % has matches flagged for the other phase', new.id
      using errcode = '23514';
  end if;
  return new;
end;
$$;

create trigger weeks_enforce_phase_matches
before update of phase on public.weeks
for each row execute function public.enforce_week_phase_matches();

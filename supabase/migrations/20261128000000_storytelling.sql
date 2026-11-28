create extension if not exists pg_cron;

create table if not exists public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  username text not null check (username ~ '^[A-Za-z0-9_]{3,24}$'),
  avatar_url text,
  created_at timestamptz not null default now()
);

create unique index if not exists profiles_username_ci_unique on public.profiles (lower(username));

create table if not exists public.rooms (
  id uuid primary key default gen_random_uuid(),
  title text not null check (length(btrim(title)) between 1 and 64),
  description text check (description is null or length(description) <= 240),
  invite_code text not null unique,
  turn_hours integer not null default 24 check (turn_hours between 1 and 168),
  contribution_mode text not null default 'both' check (contribution_mode in ('write', 'draw', 'both')),
  status text not null default 'in_progress' check (status in ('in_progress', 'completed')),
  current_turn_number integer not null default 1,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.room_members (
  room_id uuid not null references public.rooms(id) on delete cascade,
  user_id uuid not null references public.profiles(id) on delete cascade,
  turn_position integer not null check (turn_position > 0),
  role text not null default 'member' check (role in ('owner', 'member')),
  is_active boolean not null default true,
  joined_at timestamptz not null default now(),
  primary key (room_id, user_id),
  unique (room_id, turn_position)
);

create index if not exists room_members_user_active on public.room_members(user_id, room_id) where is_active;

create table if not exists public.turns (
  id uuid primary key default gen_random_uuid(),
  room_id uuid not null references public.rooms(id) on delete cascade,
  turn_number integer not null check (turn_number > 0),
  user_id uuid not null references public.profiles(id),
  mode text not null check (mode in ('write', 'draw')),
  status text not null default 'active' check (status in ('active', 'completed', 'skipped')),
  started_at timestamptz not null default now(),
  deadline_at timestamptz not null,
  deadline_warning_sent boolean not null default false,
  unique (room_id, turn_number)
);

create unique index if not exists turns_one_active_per_room on public.turns(room_id) where status = 'active';
create index if not exists turns_active_deadline on public.turns(deadline_at) where status = 'active';

create table if not exists public.contributions (
  id uuid primary key default gen_random_uuid(),
  room_id uuid not null references public.rooms(id) on delete cascade,
  turn_number integer not null,
  user_id uuid not null references public.profiles(id),
  kind text not null check (kind in ('write', 'draw')),
  body text,
  image_path text,
  created_at timestamptz not null default now(),
  unique (room_id, turn_number),
  check (
    (kind = 'write' and body is not null and length(btrim(body)) between 1 and 4000 and image_path is null)
    or (kind = 'draw' and image_path is not null and body is null)
  )
);

create table if not exists public.story_drafts (
  room_id uuid not null references public.rooms(id) on delete cascade,
  user_id uuid not null references public.profiles(id) on delete cascade,
  content jsonb not null default '""'::jsonb,
  updated_at timestamptz not null default now(),
  primary key (room_id, user_id)
);

create table if not exists public.room_events (
  id uuid primary key default gen_random_uuid(),
  room_id uuid not null references public.rooms(id) on delete cascade,
  user_id uuid references public.profiles(id) on delete set null,
  event_type text not null check (event_type in ('contribution', 'drawing', 'turn_skipped', 'member_joined', 'story_completed', 'story_reopened')),
  turn_number integer,
  created_at timestamptz not null default now()
);

create index if not exists room_events_recent on public.room_events(room_id, created_at desc);

create table if not exists public.notifications (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles(id) on delete cascade,
  room_id uuid references public.rooms(id) on delete cascade,
  event_type text not null,
  message text not null,
  created_at timestamptz not null default now(),
  read_at timestamptz
);

create index if not exists notifications_user_recent on public.notifications(user_id, created_at desc);

create or replace function public.set_updated_at()
returns trigger language plpgsql set search_path = public, pg_temp as $$
begin
  new.updated_at := now();
  return new;
end;
$$;

drop trigger if exists rooms_set_updated_at on public.rooms;
create trigger rooms_set_updated_at before update on public.rooms
for each row execute function public.set_updated_at();

create or replace function public.create_profile_for_new_user()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
declare
  chosen_username text;
begin
  chosen_username := coalesce(new.raw_user_meta_data ->> 'username', 'storyteller_' || left(new.id::text, 8));
  if chosen_username !~ '^[A-Za-z0-9_]{3,24}$' then
    chosen_username := 'storyteller_' || left(new.id::text, 8);
  end if;
  insert into public.profiles(id, username) values (new.id, chosen_username);
  return new;
end;
$$;

drop trigger if exists auth_user_profile_created on auth.users;
create trigger auth_user_profile_created after insert on auth.users
for each row execute function public.create_profile_for_new_user();

create or replace function public.is_room_member(p_room_id uuid)
returns boolean language sql stable security definer set search_path = public, pg_temp as $$
  select exists (
    select 1 from public.room_members
    where room_id = p_room_id and user_id = auth.uid() and is_active
  );
$$;

create or replace function public.is_room_owner(p_room_id uuid)
returns boolean language sql stable security definer set search_path = public, pg_temp as $$
  select exists (
    select 1 from public.room_members
    where room_id = p_room_id and user_id = auth.uid() and is_active and role = 'owner'
  );
$$;

create or replace function public.advance_story_turn(p_room_id uuid, p_from_turn integer)
returns void language plpgsql security definer set search_path = public, pg_temp as $$
declare
  room_row public.rooms%rowtype;
  current_position integer;
  next_user uuid;
  next_number integer := p_from_turn + 1;
  next_mode text;
begin
  select * into room_row from public.rooms where id = p_room_id for update;
  if not found or room_row.status <> 'in_progress' then return; end if;

  select turn_position into current_position
  from public.room_members where room_id = p_room_id and user_id = (
    select user_id from public.turns where room_id = p_room_id and turn_number = p_from_turn
  );

  select user_id into next_user
  from public.room_members
  where room_id = p_room_id and is_active and turn_position > coalesce(current_position, 0)
  order by turn_position limit 1;

  if next_user is null then
    select user_id into next_user from public.room_members
    where room_id = p_room_id and is_active order by turn_position limit 1;
  end if;

  if next_user is null then
    update public.rooms set status = 'completed' where id = p_room_id;
    return;
  end if;

  next_mode := case
    when room_row.contribution_mode = 'both' and next_number % 2 = 0 then 'draw'
    when room_row.contribution_mode = 'both' then 'write'
    else room_row.contribution_mode
  end;
  update public.rooms set current_turn_number = next_number where id = p_room_id;
  insert into public.turns(room_id, turn_number, user_id, mode, started_at, deadline_at)
  values (p_room_id, next_number, next_user, next_mode, now(), now() + make_interval(hours => room_row.turn_hours));
  insert into public.notifications(user_id, room_id, event_type, message)
  values (next_user, p_room_id, 'your_turn', 'It’s your turn in “' || room_row.title || '”.');
end;
$$;

create or replace function public.create_story_room(
  p_title text,
  p_description text default null,
  p_turn_hours integer default 24,
  p_contribution_mode text default 'both'
)
returns uuid language plpgsql security definer set search_path = public, pg_temp as $$
declare
  new_room uuid;
  code text;
begin
  if auth.uid() is null then raise exception 'Sign in to create a story.'; end if;
  if length(btrim(coalesce(p_title, ''))) not between 1 and 64 then raise exception 'Story titles must be 1–64 characters.'; end if;
  if p_turn_hours not between 1 and 168 then raise exception 'Turn length must be between 1 and 168 hours.'; end if;
  if p_contribution_mode not in ('write', 'draw', 'both') then raise exception 'Choose writing, drawing, or both.'; end if;

  loop
    code := upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 8));
    exit when not exists (select 1 from public.rooms where invite_code = code);
  end loop;

  insert into public.rooms(title, description, invite_code, turn_hours, contribution_mode)
  values (btrim(p_title), nullif(btrim(p_description), ''), code, p_turn_hours, p_contribution_mode)
  returning id into new_room;
  insert into public.room_members(room_id, user_id, turn_position, role)
  values (new_room, auth.uid(), 1, 'owner');
  insert into public.turns(room_id, turn_number, user_id, mode, deadline_at)
  values (new_room, 1, auth.uid(), case when p_contribution_mode = 'draw' then 'draw' else 'write' end, now() + make_interval(hours => p_turn_hours));
  update public.rooms set updated_at = now() where id = new_room;
  insert into public.notifications(user_id, room_id, event_type, message)
  values (auth.uid(), new_room, 'your_turn', 'Your new story is ready. It’s your turn to begin.');
  return new_room;
end;
$$;

create or replace function public.join_story_room(p_invite_code text)
returns uuid language plpgsql security definer set search_path = public, pg_temp as $$
declare
  room_row public.rooms%rowtype;
  next_position integer;
begin
  if auth.uid() is null then raise exception 'Sign in to join a story.'; end if;
  select * into room_row from public.rooms where invite_code = upper(btrim(p_invite_code)) for update;
  if not found then raise exception 'That invite code wasn’t found. Double-check it and try again.'; end if;
  if room_row.status = 'completed' then raise exception 'This story is complete and no longer accepting storytellers.'; end if;

  if exists (select 1 from public.room_members where room_id = room_row.id and user_id = auth.uid()) then
    update public.room_members set is_active = true where room_id = room_row.id and user_id = auth.uid();
    return room_row.id;
  end if;

  select coalesce(max(turn_position), 0) + 1 into next_position from public.room_members where room_id = room_row.id;
  insert into public.room_members(room_id, user_id, turn_position, role)
  values (room_row.id, auth.uid(), next_position, 'member');
  insert into public.room_events(room_id, user_id, event_type)
  values (room_row.id, auth.uid(), 'member_joined');
  insert into public.notifications(user_id, room_id, event_type, message)
  select user_id, room_row.id, 'member_joined', (select username from public.profiles where id = auth.uid()) || ' joined “' || room_row.title || '”.'
  from public.room_members where room_id = room_row.id and is_active and user_id <> auth.uid();
  return room_row.id;
end;
$$;

create or replace function public.save_story_draft(p_room_id uuid, p_content jsonb)
returns void language plpgsql security definer set search_path = public, pg_temp as $$
declare
  active_turn public.turns%rowtype;
begin
  if auth.uid() is null or not public.is_room_member(p_room_id) then raise exception 'You are not a member of this story.'; end if;
  select * into active_turn from public.turns where room_id = p_room_id and status = 'active' for update;
  if not found or active_turn.user_id <> auth.uid() then raise exception 'Only the current storyteller can save a draft.'; end if;
  if active_turn.deadline_at <= now() then raise exception 'Your turn has expired. The story is moving to the next storyteller.'; end if;
  if active_turn.mode = 'write' and (jsonb_typeof(p_content) <> 'string' or length(p_content #>> '{}') > 4000) then
    raise exception 'Writing drafts must be text under 4,000 characters.';
  end if;
  if active_turn.mode = 'draw' and jsonb_typeof(p_content) <> 'object' then raise exception 'Drawing drafts must reference a saved image.'; end if;
  if active_turn.mode = 'draw' and (
    p_content ->> 'image_path' is null
    or split_part(p_content ->> 'image_path', '/', 1) <> p_room_id::text
    or split_part(p_content ->> 'image_path', '/', 2) <> auth.uid()::text
  ) then raise exception 'A drawing draft must belong to you and this story.'; end if;
  insert into public.story_drafts(room_id, user_id, content, updated_at)
  values (p_room_id, auth.uid(), p_content, now())
  on conflict (room_id, user_id) do update set content = excluded.content, updated_at = now();
end;
$$;

create or replace function public.submit_story_contribution(
  p_room_id uuid,
  p_kind text,
  p_body text default null,
  p_image_path text default null
)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare
  active_turn public.turns%rowtype;
  room_row public.rooms%rowtype;
begin
  if auth.uid() is null then raise exception 'Sign in to submit a contribution.'; end if;
  select * into room_row from public.rooms where id = p_room_id for update;
  if not found or room_row.status <> 'in_progress' then raise exception 'This story is not currently accepting contributions.'; end if;
  select * into active_turn from public.turns where room_id = p_room_id and status = 'active' for update;
  if not found then raise exception 'There is no active turn in this story.'; end if;
  if active_turn.user_id <> auth.uid() then raise exception 'It isn’t your turn yet. Your draft will stay private until your turn starts.'; end if;

  if active_turn.deadline_at <= now() then
    update public.turns set status = 'skipped' where id = active_turn.id;
    insert into public.room_events(room_id, user_id, event_type, turn_number)
    values (p_room_id, auth.uid(), 'turn_skipped', active_turn.turn_number);
    insert into public.notifications(user_id, room_id, event_type, message)
    select user_id, p_room_id, 'turn_skipped', (select username from public.profiles where id = auth.uid()) || '’s turn was skipped. The story has moved on.'
    from public.room_members where room_id = p_room_id and is_active;
    perform public.advance_story_turn(p_room_id, active_turn.turn_number);
    return jsonb_build_object('skipped', true);
  end if;

  if p_kind <> active_turn.mode then raise exception 'This turn is for %.', active_turn.mode; end if;
  if p_kind = 'write' and (length(btrim(coalesce(p_body, ''))) not between 1 and 4000 or p_image_path is not null) then
    raise exception 'Add a paragraph between 1 and 4,000 characters.';
  end if;
  if p_kind = 'draw' and (p_image_path is null or p_body is not null) then raise exception 'Save your drawing before submitting it.'; end if;
  if p_kind not in ('write', 'draw') then raise exception 'Contribution type is not supported.'; end if;
  if p_kind = 'draw' and (
    split_part(p_image_path, '/', 1) <> p_room_id::text
    or split_part(p_image_path, '/', 2) <> auth.uid()::text
  ) then raise exception 'Drawing must belong to you and this story room.'; end if;
  if p_kind = 'draw' and not exists (
    select 1 from storage.objects
    where bucket_id = 'story-drawings' and name = p_image_path and owner_id = auth.uid()::text
  ) then raise exception 'Upload your drawing before submitting it.'; end if;

  insert into public.contributions(room_id, turn_number, user_id, kind, body, image_path)
  values (p_room_id, active_turn.turn_number, auth.uid(), p_kind, case when p_kind = 'write' then btrim(p_body) else null end, p_image_path);
  update public.turns set status = 'completed' where id = active_turn.id;
  delete from public.story_drafts where room_id = p_room_id and user_id = auth.uid();
  insert into public.room_events(room_id, user_id, event_type, turn_number)
  values (p_room_id, auth.uid(), case when p_kind = 'draw' then 'drawing' else 'contribution' end, active_turn.turn_number);
  insert into public.notifications(user_id, room_id, event_type, message)
  select user_id, p_room_id, 'contribution', (select username from public.profiles where id = auth.uid()) || ' added to “' || room_row.title || '”.'
  from public.room_members where room_id = p_room_id and is_active and user_id <> auth.uid();
  perform public.advance_story_turn(p_room_id, active_turn.turn_number);
  update public.rooms set updated_at = now() where id = p_room_id;
  return jsonb_build_object('skipped', false);
end;
$$;

create or replace function public.expire_due_story_turns()
returns integer language plpgsql security definer set search_path = public, pg_temp as $$
declare
  expired record;
  active_turn public.turns%rowtype;
  warning record;
  processed integer := 0;
begin
  for expired in
    select t.id, t.room_id
    from public.rooms r join public.turns t on t.room_id = r.id
    where t.status = 'active' and t.deadline_at <= now() and r.status = 'in_progress'
    order by t.deadline_at for update of r skip locked
  loop
    select * into active_turn from public.turns where id = expired.id and status = 'active' for update;
    if found and active_turn.deadline_at <= now() then
      update public.turns set status = 'skipped' where id = active_turn.id;
      insert into public.room_events(room_id, user_id, event_type, turn_number)
      values (active_turn.room_id, active_turn.user_id, 'turn_skipped', active_turn.turn_number);
      insert into public.notifications(user_id, room_id, event_type, message)
      select user_id, active_turn.room_id, 'turn_skipped', (select username from public.profiles where id = active_turn.user_id) || '’s turn was skipped in “' || (select title from public.rooms where id = active_turn.room_id) || '”.'
      from public.room_members where room_id = active_turn.room_id and is_active;
      perform public.advance_story_turn(active_turn.room_id, active_turn.turn_number);
      processed := processed + 1;
    end if;
  end loop;

  for warning in
    select t.id, t.room_id, t.user_id, r.title
    from public.turns t join public.rooms r on r.id = t.room_id
    where t.status = 'active' and not t.deadline_warning_sent
      and t.deadline_at > now() and t.deadline_at <= now() + interval '1 hour'
      and r.status = 'in_progress'
    order by t.deadline_at for update of t skip locked
  loop
    update public.turns set deadline_warning_sent = true where id = warning.id;
    insert into public.notifications(user_id, room_id, event_type, message)
    values (warning.user_id, warning.room_id, 'deadline_approaching', 'Your turn in “' || warning.title || '” expires in less than an hour.');
  end loop;
  return processed;
end;
$$;

create or replace function public.set_story_status(p_room_id uuid, p_status text)
returns void language plpgsql security definer set search_path = public, pg_temp as $$
declare
  story_title text;
begin
  if not public.is_room_owner(p_room_id) then raise exception 'Only the story creator can change its status.'; end if;
  if p_status not in ('in_progress', 'completed') then raise exception 'Choose a valid story status.'; end if;
  update public.rooms set status = p_status where id = p_room_id returning title into story_title;
  if not found then raise exception 'Story room not found.'; end if;
  insert into public.room_events(room_id, user_id, event_type)
  values (p_room_id, auth.uid(), case when p_status = 'completed' then 'story_completed' else 'story_reopened' end);
end;
$$;

create or replace function public.update_story_settings(
  p_room_id uuid,
  p_title text,
  p_description text,
  p_turn_hours integer,
  p_contribution_mode text
)
returns void language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if not public.is_room_owner(p_room_id) then raise exception 'Only the story creator can edit room settings.'; end if;
  if length(btrim(coalesce(p_title, ''))) not between 1 and 64 then raise exception 'Story titles must be 1–64 characters.'; end if;
  if p_turn_hours not between 1 and 168 then raise exception 'Turn length must be between 1 and 168 hours.'; end if;
  if p_contribution_mode not in ('write', 'draw', 'both') then raise exception 'Choose writing, drawing, or both.'; end if;
  update public.rooms set title = btrim(p_title), description = nullif(btrim(p_description), ''),
    turn_hours = p_turn_hours, contribution_mode = p_contribution_mode
  where id = p_room_id;
  if not found then raise exception 'Story room not found.'; end if;
end;
$$;

create or replace function public.remove_story_member(p_room_id uuid, p_user_id uuid)
returns void language plpgsql security definer set search_path = public, pg_temp as $$
declare
  room_row public.rooms%rowtype;
  active_turn public.turns%rowtype;
begin
  select * into room_row from public.rooms where id = p_room_id for update;
  if not found then raise exception 'Story room not found.'; end if;
  if not public.is_room_owner(p_room_id) then raise exception 'Only the story creator can manage storytellers.'; end if;
  if p_user_id = auth.uid() then raise exception 'The story creator cannot remove themselves.'; end if;
  update public.room_members set is_active = false where room_id = p_room_id and user_id = p_user_id and is_active;
  if not found then raise exception 'That storyteller is no longer in this room.'; end if;
  select * into active_turn from public.turns where room_id = p_room_id and status = 'active' for update;
  if found and active_turn.user_id = p_user_id then
    update public.turns set status = 'skipped' where id = active_turn.id;
    insert into public.room_events(room_id, user_id, event_type, turn_number)
    values (p_room_id, p_user_id, 'turn_skipped', active_turn.turn_number);
    perform public.advance_story_turn(p_room_id, active_turn.turn_number);
  end if;
end;
$$;

create or replace function public.leave_story_room(p_room_id uuid)
returns void language plpgsql security definer set search_path = public, pg_temp as $$
declare
  room_row public.rooms%rowtype;
  active_turn public.turns%rowtype;
  next_owner uuid;
begin
  select * into room_row from public.rooms where id = p_room_id for update;
  if not found then raise exception 'Story room not found.'; end if;
  update public.room_members set is_active = false where room_id = p_room_id and user_id = auth.uid() and is_active;
  if not found then raise exception 'You are not an active member of this room.'; end if;
  if exists (select 1 from public.room_members where room_id = p_room_id and user_id = auth.uid() and role = 'owner') then
    select user_id into next_owner from public.room_members where room_id = p_room_id and is_active order by turn_position limit 1;
    if next_owner is not null then
      update public.room_members set role = 'member' where room_id = p_room_id and user_id = auth.uid();
      update public.room_members set role = 'owner' where room_id = p_room_id and user_id = next_owner;
    end if;
  end if;
  select * into active_turn from public.turns where room_id = p_room_id and status = 'active' for update;
  if found and active_turn.user_id = auth.uid() then
    update public.turns set status = 'skipped' where id = active_turn.id;
    insert into public.room_events(room_id, user_id, event_type, turn_number)
    values (p_room_id, auth.uid(), 'turn_skipped', active_turn.turn_number);
    perform public.advance_story_turn(p_room_id, active_turn.turn_number);
  end if;
end;
$$;

alter table public.profiles enable row level security;
alter table public.rooms enable row level security;
alter table public.room_members enable row level security;
alter table public.turns enable row level security;
alter table public.contributions enable row level security;
alter table public.story_drafts enable row level security;
alter table public.room_events enable row level security;
alter table public.notifications enable row level security;

drop policy if exists "Authenticated users can view profiles" on public.profiles;
create policy "Authenticated users can view profiles" on public.profiles for select to authenticated using (true);
drop policy if exists "Users can update their profile" on public.profiles;
create policy "Users can update their profile" on public.profiles for update to authenticated using (id = auth.uid()) with check (id = auth.uid());

drop policy if exists "Room members can view rooms" on public.rooms;
create policy "Room members can view rooms" on public.rooms for select to authenticated using (public.is_room_member(id));
drop policy if exists "Room members can view members" on public.room_members;
create policy "Room members can view members" on public.room_members for select to authenticated using (public.is_room_member(room_id));
drop policy if exists "Room members can view turns" on public.turns;
create policy "Room members can view turns" on public.turns for select to authenticated using (public.is_room_member(room_id));
drop policy if exists "Room members can view contributions" on public.contributions;
create policy "Room members can view contributions" on public.contributions for select to authenticated using (public.is_room_member(room_id));
drop policy if exists "Users can view their story draft" on public.story_drafts;
create policy "Users can view their story draft" on public.story_drafts for select to authenticated using (user_id = auth.uid() and public.is_room_member(room_id));
drop policy if exists "Room members can view activity" on public.room_events;
create policy "Room members can view activity" on public.room_events for select to authenticated using (public.is_room_member(room_id));
drop policy if exists "Users can view their notifications" on public.notifications;
create policy "Users can view their notifications" on public.notifications for select to authenticated using (user_id = auth.uid());
drop policy if exists "Users can mark their notifications read" on public.notifications;
create policy "Users can mark their notifications read" on public.notifications for update to authenticated using (user_id = auth.uid()) with check (user_id = auth.uid());

grant select on public.profiles to authenticated;
grant update (username, avatar_url) on public.profiles to authenticated;
grant select on public.rooms, public.room_members, public.turns, public.contributions, public.story_drafts, public.room_events, public.notifications to authenticated;
grant update (read_at) on public.notifications to authenticated;
revoke all on function public.create_profile_for_new_user() from public, anon, authenticated;
revoke all on function public.set_updated_at() from public, anon, authenticated;
revoke all on function public.create_story_room(text, text, integer, text) from public, anon;
revoke all on function public.join_story_room(text) from public, anon;
revoke all on function public.save_story_draft(uuid, jsonb) from public, anon;
revoke all on function public.submit_story_contribution(uuid, text, text, text) from public, anon;
revoke all on function public.set_story_status(uuid, text) from public, anon;
revoke all on function public.update_story_settings(uuid, text, text, integer, text) from public, anon;
revoke all on function public.remove_story_member(uuid, uuid) from public, anon;
revoke all on function public.leave_story_room(uuid) from public, anon;
grant execute on function public.create_story_room(text, text, integer, text) to authenticated;
grant execute on function public.join_story_room(text) to authenticated;
grant execute on function public.save_story_draft(uuid, jsonb) to authenticated;
grant execute on function public.submit_story_contribution(uuid, text, text, text) to authenticated;
grant execute on function public.set_story_status(uuid, text) to authenticated;
grant execute on function public.update_story_settings(uuid, text, text, integer, text) to authenticated;
grant execute on function public.remove_story_member(uuid, uuid) to authenticated;
grant execute on function public.leave_story_room(uuid) to authenticated;
revoke all on function public.expire_due_story_turns() from public, anon, authenticated;
revoke all on function public.advance_story_turn(uuid, integer) from public, anon, authenticated;
revoke all on function public.is_room_member(uuid) from public, anon;
revoke all on function public.is_room_owner(uuid) from public, anon;
grant execute on function public.is_room_member(uuid), public.is_room_owner(uuid) to authenticated;

insert into storage.buckets(id, name, public, file_size_limit, allowed_mime_types)
values ('profile-avatars', 'profile-avatars', true, 3145728, array['image/jpeg', 'image/png', 'image/webp', 'image/gif'])
on conflict (id) do update set public = true, file_size_limit = 3145728;
insert into storage.buckets(id, name, public, file_size_limit, allowed_mime_types)
values ('story-drawings', 'story-drawings', false, 5242880, array['image/png'])
on conflict (id) do update set public = false, file_size_limit = 5242880;

drop policy if exists "Anyone can view profile avatars" on storage.objects;
create policy "Anyone can view profile avatars" on storage.objects for select using (bucket_id = 'profile-avatars');
drop policy if exists "Users can upload their own profile avatar" on storage.objects;
create policy "Users can upload their own profile avatar" on storage.objects for insert to authenticated
with check (bucket_id = 'profile-avatars' and (storage.foldername(name))[1] = auth.uid()::text);
drop policy if exists "Users can replace their own profile avatar" on storage.objects;
create policy "Users can replace their own profile avatar" on storage.objects for update to authenticated
using (bucket_id = 'profile-avatars' and (storage.foldername(name))[1] = auth.uid()::text)
with check (bucket_id = 'profile-avatars' and (storage.foldername(name))[1] = auth.uid()::text);
drop policy if exists "Room members can view story drawings" on storage.objects;
create policy "Room members can view story drawings" on storage.objects for select to authenticated
using (bucket_id = 'story-drawings' and public.is_room_member(((storage.foldername(name))[1])::uuid));
drop policy if exists "Room members can upload their own story drawings" on storage.objects;
create policy "Room members can upload their own story drawings" on storage.objects for insert to authenticated
with check (
  bucket_id = 'story-drawings'
  and (storage.foldername(name))[2] = auth.uid()::text
  and public.is_room_member(((storage.foldername(name))[1])::uuid)
);
drop policy if exists "Users can update their own story drawings" on storage.objects;
create policy "Users can update their own story drawings" on storage.objects for update to authenticated
using (bucket_id = 'story-drawings' and (storage.foldername(name))[2] = auth.uid()::text)
with check (bucket_id = 'story-drawings' and (storage.foldername(name))[2] = auth.uid()::text and public.is_room_member(((storage.foldername(name))[1])::uuid));

do $$
begin
  if not exists (select 1 from cron.job where jobname = 'expire-story-turns') then
    perform cron.schedule('expire-story-turns', '* * * * *', 'select public.expire_due_story_turns()');
  end if;
end;
$$;

do $$
declare
  table_name text;
begin
  foreach table_name in array array['rooms', 'turns', 'contributions', 'room_members', 'room_events', 'notifications'] loop
    if not exists (
      select 1 from pg_publication_tables
      where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = table_name
    ) then
      execute format('alter publication supabase_realtime add table public.%I', table_name);
    end if;
  end loop;
end;
$$;

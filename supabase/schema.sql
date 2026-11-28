-- Run once in the SQL Editor of the Supabase project for Private Universe.
begin;

create schema private_universe;
revoke all on schema private_universe from public;
grant usage on schema private_universe to authenticated;

create table public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  display_name text not null check (char_length(btrim(display_name)) between 1 and 60),
  identity_color text not null unique check (identity_color in ('purple', 'green')),
  created_at timestamptz not null default now()
);

create table public.spaces (
  id uuid primary key,
  name text not null,
  created_at timestamptz not null default now()
);

insert into public.spaces (id, name)
values ('2af21200-d120-4ebc-a649-7073b62728a4', '一隅春天');

create table public.space_members (
  space_id uuid not null references public.spaces(id),
  user_id uuid not null unique references public.profiles(id) on delete cascade,
  joined_at timestamptz not null default now(),
  primary key (space_id, user_id)
);

-- The ribbon photograph and its description/date are one record in V1.
create table public.photos (
  id uuid primary key,
  space_id uuid not null references public.spaces(id),
  storage_path text not null unique,
  caption text not null default '' check (char_length(caption) <= 2000),
  alt text not null default '' check (char_length(alt) <= 500),
  photo_date date,
  created_by uuid not null references auth.users(id),
  updated_by uuid not null references auth.users(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (storage_path ~ ('^' || space_id || '/' || id || '/[0-9a-f-]{36}[.](jpg|png|webp|gif|avif)$'))
);

create table public.letters (
  id uuid primary key,
  space_id uuid not null references public.spaces(id),
  title text not null default '' check (char_length(title) <= 200),
  content text not null check (char_length(btrim(content)) between 1 and 100000),
  signature text not null default '' check (char_length(signature) <= 120),
  letter_date date,
  envelope_style text not null check (envelope_style in ('purple', 'green')),
  created_by uuid not null references auth.users(id),
  recipient_id uuid not null references auth.users(id),
  updated_by uuid not null references auth.users(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (created_by <> recipient_id)
);

create table public.todos (
  id uuid primary key,
  space_id uuid not null references public.spaces(id),
  content text not null check (char_length(btrim(content)) between 1 and 300),
  completed boolean not null default false,
  created_by uuid not null references auth.users(id),
  updated_by uuid not null references auth.users(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table public.surprises (
  id uuid primary key,
  space_id uuid not null references public.spaces(id),
  kind text not null check (kind in ('note', 'question', 'box')),
  title text not null default '' check (char_length(title) <= 160),
  content text not null check (char_length(btrim(content)) between 1 and 12000),
  answer text not null default '' check (char_length(answer) <= 4000),
  balloon_color text not null check (balloon_color ~ '^#[0-9a-fA-F]{6}$'),
  identity_color text not null check (identity_color in ('purple', 'green')),
  x double precision not null check (x between -200 and 200),
  z double precision not null check (z between -200 and 200),
  status text not null default 'active' check (status in ('active', 'archived')),
  completed_at timestamptz,
  purple_bookmark boolean not null default false,
  green_bookmark boolean not null default false,
  purple_note text not null default '' check (char_length(purple_note) <= 2000),
  green_note text not null default '' check (char_length(green_note) <= 2000),
  created_by uuid not null references auth.users(id),
  updated_by uuid not null references auth.users(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check ((status = 'archived') = (completed_at is not null))
);

create table public.notifications (
  id uuid primary key default gen_random_uuid(),
  space_id uuid not null references public.spaces(id),
  sender_id uuid not null references auth.users(id),
  recipient_id uuid not null references auth.users(id),
  kind text not null check (kind in ('letter', 'photo', 'todo_added', 'todo_completed', 'scene')),
  record_id uuid,
  scene jsonb,
  status text check (status in ('pending', 'accepted', 'ignored')),
  created_at timestamptz not null default now(),
  expires_at timestamptz,
  play_at timestamptz,
  read_at timestamptz,
  check (sender_id <> recipient_id),
  check (
    (kind = 'scene' and scene is not null and status is not null and expires_at is not null and record_id is null)
    or (kind <> 'scene' and scene is null and status is null and expires_at is null and record_id is not null)
  )
);

create table public.photo_retirements (
  storage_path text primary key,
  space_id uuid not null references public.spaces(id)
);

create index photos_space_created on public.photos (space_id, created_at, id);
create index letters_space_created on public.letters (space_id, created_at, id);
create index todos_space_created on public.todos (space_id, created_at, id);
create index surprises_space_created on public.surprises (space_id, created_at, id);
create index notices_recipient_created on public.notifications (recipient_id, created_at desc);
create index notices_sender_created on public.notifications (sender_id, created_at desc);
create index photo_retirements_space on public.photo_retirements (space_id);

create function private_universe.is_member(target uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.space_members where space_id = target and user_id = (select auth.uid()))
$$;

create function private_universe.member_path(path text)
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.space_members
    where user_id = (select auth.uid()) and space_id::text = split_part(path, '/', 1))
$$;

create function private_universe.object_exists(path text)
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (select 1 from storage.objects where bucket_id = 'garden-photos' and name = path)
$$;

create function private_universe.stamp_record()
returns trigger language plpgsql set search_path = '' as $$
begin
  if tg_op = 'INSERT' then
    new.created_by := auth.uid();
  end if;
  new.updated_by := auth.uid();
  new.updated_at := clock_timestamp();
  return new;
end;
$$;

create function private_universe.address_letter()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  select user_id into new.recipient_id from public.space_members
    where space_id = new.space_id and user_id <> auth.uid();
  if new.recipient_id is null then
    raise exception 'The other garden member is missing' using errcode = '23514';
  end if;
  return new;
end;
$$;

create function private_universe.check_photo_file()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  perform 1 from storage.objects where bucket_id = 'garden-photos' and name = new.storage_path for key share;
  if not found or exists (select 1 from public.photo_retirements where storage_path = new.storage_path) then
    raise exception 'Photo file is unavailable' using errcode = '23514';
  end if;
  return new;
end;
$$;

create function private_universe.retire_photo_file()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if tg_op = 'DELETE' or old.storage_path is distinct from new.storage_path then
    insert into public.photo_retirements (storage_path, space_id) values (old.storage_path, old.space_id)
      on conflict do nothing;
  end if;
  return null;
end;
$$;

create function private_universe.protect_archive()
returns trigger language plpgsql set search_path = '' as $$
begin
  if old.status = 'archived' and (old.kind, old.title, old.content, old.answer, old.balloon_color, old.identity_color, old.x, old.z)
    is distinct from (new.kind, new.title, new.content, new.answer, new.balloon_color, new.identity_color, new.x, new.z) then
    raise exception 'Archived surprise content cannot be rewritten' using errcode = '23514';
  end if;
  return new;
end;
$$;

create function private_universe.notify_partner()
returns trigger language plpgsql security definer set search_path = '' as $$
declare
  notice_kind text;
  actor uuid := new.updated_by;
begin
  if tg_table_name = 'photos' then notice_kind := 'photo';
  elsif tg_table_name = 'letters' then notice_kind := 'letter';
  elsif tg_op = 'INSERT' then notice_kind := 'todo_added';
  elsif new.completed and not old.completed then notice_kind := 'todo_completed';
  else return null;
  end if;
  insert into public.notifications (space_id, sender_id, recipient_id, kind, record_id)
    select new.space_id, actor, user_id, notice_kind, new.id
    from public.space_members where space_id = new.space_id and user_id <> actor;
  return null;
end;
$$;

-- Broadcast only the affected table. The clients read the current RLS-protected
-- rows, including after a hard DELETE or a missed message while disconnected.
create function private_universe.broadcast_change()
returns trigger language plpgsql security definer set search_path = '' as $$
declare
  room uuid := case when tg_op = 'DELETE' then old.space_id else new.space_id end;
begin
  perform realtime.send(jsonb_build_object('table', tg_table_name), 'change', 'garden:' || room, true);
  return null;
end;
$$;

create function public.garden_notifications(p_space uuid)
returns jsonb language sql security invoker set search_path = '' as $$
  select jsonb_build_object('now', clock_timestamp(), 'rows', coalesce(jsonb_agg(to_jsonb(n) order by n.created_at, n.id), '[]'::jsonb))
  from (
    select * from public.notifications
    where space_id = p_space and (
      (recipient_id = (select auth.uid()) and kind <> 'scene' and read_at is null)
      or (kind = 'scene' and (
        (status = 'pending' and expires_at > now())
        or (status = 'accepted' and play_at > now() - interval '2 minutes')
      ))
    )
    order by created_at desc, id desc limit 100
  ) n
$$;

create function public.mark_garden_notice(p_id uuid)
returns void language sql security definer set search_path = '' as $$
  update public.notifications set read_at = clock_timestamp()
  where id = p_id and kind <> 'scene' and read_at is null and recipient_id = (select auth.uid())
    and private_universe.is_member(space_id)
$$;

create function public.invite_garden_scene(p_id uuid, p_scene jsonb)
returns void language plpgsql security definer set search_path = '' as $$
declare
  room uuid;
  partner uuid;
  actor uuid := auth.uid();
begin
  select a.space_id, b.user_id into room, partner from public.space_members a
    join public.space_members b on a.space_id = b.space_id and b.user_id <> a.user_id where a.user_id = actor;
  if room is null then raise exception 'Garden membership required' using errcode = '42501'; end if;
  if jsonb_typeof(p_scene) is distinct from 'object' or not coalesce(
    p_scene->>'kind' in ('view', 'fireworks', 'meteor') and p_scene->>'atmosphere' in ('dawn', 'day', 'sunset', 'night')
    and p_scene->>'season' in ('spring', 'summer', 'autumn', 'winter') and p_scene->>'snow' in ('light', 'deep')
    and jsonb_typeof(p_scene->'blizzard') = 'boolean'
    and (p_scene->>'kind' = 'view' or p_scene->>'atmosphere' = 'night')
    and (p_scene->>'season' = 'winter' or p_scene->>'snow' = 'light')
    and (p_scene->>'blizzard' = 'false' or p_scene->>'season' = 'winter' and p_scene->>'snow' = 'deep'), false
  ) then raise exception 'Invalid garden scene' using errcode = '22023'; end if;
  insert into public.notifications (id, space_id, sender_id, recipient_id, kind, scene, status, expires_at)
  values (p_id, room, actor, partner, 'scene',
    jsonb_build_object('kind', p_scene->'kind', 'atmosphere', p_scene->'atmosphere', 'season', p_scene->'season',
      'snow', p_scene->'snow', 'blizzard', p_scene->'blizzard'), 'pending', clock_timestamp() + interval '3 minutes')
  on conflict (id) do nothing;
end;
$$;

create function public.decide_garden_scene(p_id uuid, p_accept boolean)
returns boolean language plpgsql security definer set search_path = '' as $$
begin
  if p_accept is null then return false; end if;
  update public.notifications set status = case when p_accept then 'accepted' else 'ignored' end,
    read_at = clock_timestamp(),
    play_at = case when not p_accept then null when scene->>'kind' = 'view' then clock_timestamp()
      else clock_timestamp() + interval '5 seconds' end
  where id = p_id and kind = 'scene' and status = 'pending' and expires_at > clock_timestamp()
    and recipient_id = (select auth.uid()) and private_universe.is_member(space_id);
  return found;
end;
$$;

create function public.archive_garden_surprise(p_id uuid)
returns boolean language plpgsql security definer set search_path = '' as $$
begin
  update public.surprises set status = 'archived', completed_at = clock_timestamp()
    where id = p_id and status = 'active' and private_universe.is_member(space_id);
  if found then return true; end if;
  if exists (select 1 from public.surprises where id = p_id and private_universe.is_member(space_id)) then return false; end if;
  raise exception 'Surprise is unavailable' using errcode = 'P0002';
end;
$$;

create trigger address_letter before insert on public.letters for each row execute function private_universe.address_letter();
create trigger check_photo_file before insert or update of storage_path on public.photos for each row execute function private_universe.check_photo_file();
create trigger retire_photo_file after update of storage_path or delete on public.photos for each row execute function private_universe.retire_photo_file();
create trigger protect_archive before update on public.surprises for each row execute function private_universe.protect_archive();
create trigger photo_notice after insert on public.photos for each row execute function private_universe.notify_partner();
create trigger letter_notice after insert on public.letters for each row execute function private_universe.notify_partner();
create trigger todo_notice after insert or update of completed on public.todos for each row execute function private_universe.notify_partner();

do $$
declare name text;
begin
  foreach name in array array['photos','letters','todos','surprises'] loop
    execute format('create trigger stamp_record before insert or update on public.%I for each row execute function private_universe.stamp_record()', name);
  end loop;
  foreach name in array array['photos','letters','todos','surprises','notifications'] loop
    execute format('create trigger garden_changed after insert or update or delete on public.%I for each row execute function private_universe.broadcast_change()', name);
  end loop;
  foreach name in array array['profiles','spaces','space_members','photos','letters','todos','surprises','notifications','photo_retirements'] loop
    execute format('alter table public.%I enable row level security', name);
    execute format('revoke all on public.%I from public, anon, authenticated', name);
    execute format('grant select on public.%I to authenticated', name);
  end loop;
  foreach name in array array['photos','letters','todos'] loop
    execute format('create policy garden_members on public.%I for all to authenticated using (private_universe.is_member(space_id)) with check (private_universe.is_member(space_id))', name);
  end loop;
end;
$$;

create policy garden_space on public.spaces for select to authenticated using (private_universe.is_member(id));
create policy garden_members on public.space_members for select to authenticated using (private_universe.is_member(space_id));
create policy garden_profiles on public.profiles for select to authenticated using (
  exists (select 1 from public.space_members where user_id = profiles.id and private_universe.is_member(space_id))
);
create policy garden_surprises on public.surprises for select to authenticated using (private_universe.is_member(space_id));
create policy garden_surprise_insert on public.surprises for insert to authenticated with check (private_universe.is_member(space_id));
create policy garden_surprise_update on public.surprises for update to authenticated using (private_universe.is_member(space_id)) with check (private_universe.is_member(space_id));
create policy garden_surprise_remove on public.surprises for delete to authenticated using (private_universe.is_member(space_id) and status = 'active');
create policy garden_notice on public.notifications for select to authenticated using (
  private_universe.is_member(space_id) and (sender_id = (select auth.uid()) or recipient_id = (select auth.uid()))
);
create policy garden_retirements on public.photo_retirements for select to authenticated using (private_universe.is_member(space_id));
create policy garden_retired_cleanup on public.photo_retirements for delete to authenticated using (
  private_universe.is_member(space_id) and not private_universe.object_exists(storage_path)
);

grant delete on public.photos, public.letters, public.todos, public.surprises, public.photo_retirements to authenticated;
grant insert (id, space_id, storage_path, caption, alt, photo_date), update (storage_path, caption, alt, photo_date) on public.photos to authenticated;
grant insert (id, space_id, title, content, signature, letter_date, envelope_style), update (title, content, signature, letter_date, envelope_style) on public.letters to authenticated;
grant insert (id, space_id, content), update (content, completed) on public.todos to authenticated;
grant insert (id, space_id, kind, title, content, answer, balloon_color, identity_color, x, z),
  update (kind, title, content, answer, balloon_color, identity_color, x, z, purple_bookmark, green_bookmark, purple_note, green_note) on public.surprises to authenticated;

revoke execute on all functions in schema private_universe from public, anon, authenticated;
grant execute on function private_universe.is_member(uuid), private_universe.member_path(text), private_universe.object_exists(text) to authenticated;
revoke execute on function public.garden_notifications(uuid), public.mark_garden_notice(uuid), public.invite_garden_scene(uuid, jsonb),
  public.decide_garden_scene(uuid, boolean), public.archive_garden_surprise(uuid) from public, anon;
grant execute on function public.garden_notifications(uuid), public.mark_garden_notice(uuid), public.invite_garden_scene(uuid, jsonb),
  public.decide_garden_scene(uuid, boolean), public.archive_garden_surprise(uuid) to authenticated;

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('garden-photos', 'garden-photos', false, 20971520, array['image/jpeg','image/png','image/webp','image/gif','image/avif']);

create policy garden_photo_read on storage.objects for select to authenticated using (
  bucket_id = 'garden-photos' and private_universe.member_path(name)
);
create policy garden_photo_upload on storage.objects for insert to authenticated with check (
  bucket_id = 'garden-photos' and private_universe.member_path(name)
  and name ~ '^[0-9a-f-]{36}/[0-9a-f-]{36}/[0-9a-f-]{36}[.](jpg|png|webp|gif|avif)$'
);
create policy garden_photo_cleanup on storage.objects for delete to authenticated using (
  bucket_id = 'garden-photos' and private_universe.member_path(name)
  and not exists (select 1 from public.photos where storage_path = storage.objects.name)
);

create policy garden_broadcast on realtime.messages for select to authenticated using (
  extension = 'broadcast' and topic = (select realtime.topic()) and exists (select 1 from public.space_members
    where user_id = (select auth.uid()) and 'garden:' || space_id = (select realtime.topic()))
);

commit;

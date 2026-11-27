-- Модуль ОРИТ: синхронизация между устройствами. Миграция icu_sync_v1.
-- Проект Supabase zaunkcdfafctqmyqmnhv (общий с наркозной картой). Таблицы наркозной карты (public.cases, public.records) НЕ затрагиваются.
-- Всё с префиксом icu_. Повторный запуск безопасен.
-- Модель: записи только добавляются и сливаются по (tbl, id); при расхождении побеждает более поздняя правка (updated_at, затем device_id).
-- Удалений нет: ни политики delete, ни права delete. Запись только через функцию icu_sync_push (клиент не пишет в таблицу напрямую).
-- Доступ: только вошедшие пользователи (роль authenticated). Анонимный ключ без входа не видит и не пишет ничего.

create table if not exists public.icu_records (
  tbl               text not null check (tbl in ('patients','days','prescriptions','events','edits','normSets','refSets','outcomes','infEvents')),
  id                text not null,
  data              jsonb not null,
  updated_at        timestamptz not null,
  device_id         text not null default '',
  server_updated_at timestamptz not null default clock_timestamp(),
  primary key (tbl, id)
);
create index if not exists icu_records_server_updated_idx on public.icu_records (server_updated_at);

-- Курсор забора всегда ставит сервер, а не устройство.
create or replace function public.icu_touch_server_updated_at() returns trigger
language plpgsql set search_path = public as $$
begin
  new.server_updated_at := clock_timestamp();
  return new;
end $$;
drop trigger if exists icu_records_touch on public.icu_records;
create trigger icu_records_touch before insert or update on public.icu_records
  for each row execute function public.icu_touch_server_updated_at();

-- Отправка пачки строк. Принимает строку, только если её версия новее серверной. Возвращает «tbl:id» отклонённых (на сервере новее).
-- security definer: клиент не имеет прямого права записи, пишет только через эту функцию; проверка входа — внутри.
create or replace function public.icu_sync_push(p_rows jsonb) returns text[]
language plpgsql security definer set search_path = public as $$
declare
  r jsonb; rejected text[] := '{}';
  v_tbl text; v_id text; v_upd timestamptz; v_dev text;
  cur record;
begin
  if auth.role() is distinct from 'authenticated' then raise exception 'not authenticated'; end if;
  if jsonb_typeof(p_rows) <> 'array' then raise exception 'p_rows must be an array'; end if;
  for r in select * from jsonb_array_elements(p_rows) loop
    v_tbl := r->>'tbl'; v_id := r->>'id';
    v_upd := (r->>'updated_at')::timestamptz; v_dev := coalesce(r->>'device_id', '');
    if v_id is null or v_id = '' or jsonb_typeof(r->'data') <> 'object' then raise exception 'bad row'; end if;
    select updated_at, device_id into cur from public.icu_records where tbl = v_tbl and id = v_id for update;
    if found and (cur.updated_at, cur.device_id collate "C") >= (v_upd, v_dev collate "C") then
      if (cur.updated_at, cur.device_id collate "C") > (v_upd, v_dev collate "C") then rejected := rejected || (v_tbl || ':' || v_id); end if;
      continue;
    end if;
    insert into public.icu_records (tbl, id, data, updated_at, device_id)
    values (v_tbl, v_id, r->'data', v_upd, v_dev)
    on conflict (tbl, id) do update set data = excluded.data, updated_at = excluded.updated_at, device_id = excluded.device_id;
  end loop;
  return rejected;
end $$;

-- Row Level Security: чтение только вошедшим; прямой записи и удаления нет вообще.
alter table public.icu_records enable row level security;
drop policy if exists "icu read" on public.icu_records;
create policy "icu read" on public.icu_records for select to authenticated using (true);

revoke all on public.icu_records from anon, authenticated, public;
grant select on public.icu_records to authenticated;
revoke execute on function public.icu_sync_push(jsonb) from public, anon;
grant execute on function public.icu_sync_push(jsonb) to authenticated;
revoke execute on function public.icu_touch_server_updated_at() from public, anon, authenticated;

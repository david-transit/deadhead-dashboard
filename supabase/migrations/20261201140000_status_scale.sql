-- manual rows get a colour scale: opening the page makes the row green (David 1.12). The figures also carry the size of
-- the stored files (1GB free).
create or replace function public.platform_status_mark(p_key text) returns void
  language plpgsql security definer set search_path = '' as $$
begin
  perform private.status_guard();
  update private.status_manual set checked_on = (now() at time zone 'Asia/Jerusalem')::date, checked_by = auth.uid()
    where key = p_key;
  if not found then raise exception 'bad_key' using errcode = '22023'; end if;
  -- the row in the snapshot shows the new date at once (the hourly run recomputes it the same way)
  update private.status_items
    set level = 'ok', reading = 'נפתח לבדיקה: ' || to_char((now() at time zone 'Asia/Jerusalem')::date, 'FMDD.FMMM'), unknown_since = null
    where key = p_key;
end $$;

create or replace function public.status_figures() returns jsonb language sql stable security definer set search_path to '' as $$
  select jsonb_build_object(
    'wa_spend', public.support_month_spend(),
    'wa_cap', (select monthly_cap_ils from public.support_settings where id = 1),
    'g_month', coalesce((select n from public.google_usage where period = to_char(now() at time zone 'utc', 'YYYY-MM')), 0),
    'g_day', coalesce((select n from public.google_usage where period = to_char(now() at time zone 'utc', 'YYYY-MM-DD')), 0),
    'mail_day', public.support_mail_sent_today(),
    'mail_month', public.support_mail_sent_month(),
    'mail_cap', coalesce((select mail_daily_cap from public.support_settings where id = 1), 100),
    'db_bytes', pg_database_size(current_database()),
    'storage_bytes', coalesce((select sum((metadata->>'size')::bigint) from storage.objects), 0),
    'alert_channel', coalesce((select alert_channel from public.support_settings where id = 1), 'off'),
    'manual', coalesce((select jsonb_agg(jsonb_build_object('key', key, 'checked_on', checked_on, 'opened', checked_by is not null)) from private.status_manual), '[]'::jsonb)) $$;

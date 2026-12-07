begin;

create schema photon_private;
revoke all on schema photon_private from public, anon, authenticated;
grant usage on schema photon_private to service_role;

create table photon_private.admins (
  user_id uuid primary key references auth.users(id) on delete cascade
);

create table photon_private.qik (
  id uuid primary key default '71000000-0000-4000-8000-000000000001'
    check (id = '71000000-0000-4000-8000-000000000001'),
  holder text not null check (char_length(holder) between 1 and 120),
  account_type text not null check (char_length(account_type) between 1 and 80),
  account_number text not null check (account_number ~ '^[0-9]{4,36}$'),
  national_id text not null check (national_id ~ '^[0-9]{11}$'),
  iban text not null check (iban ~ '^DO[0-9]{2}[A-Z]{4}[0-9]{20}$'),
  note text check (char_length(note) <= 500)
);

create table photon_private.plans (
  id uuid primary key default gen_random_uuid(),
  name text not null check (char_length(name) between 1 and 100),
  kind text not null check (kind in ('permanent', 'subscription', 'enterprise')),
  price_minor integer not null check (price_minor > 0),
  currency text not null check (currency ~ '^[A-Z]{3}$'),
  duration_days integer check (duration_days between 1 and 36500),
  device_limit integer not null check (device_limit between 1 and 10000),
  offline_hours integer not null check (offline_hours between 1 and 2160),
  enabled boolean not null default false,
  check (kind <> 'permanent' or duration_days is null),
  check (kind <> 'subscription' or duration_days is not null)
);

create table photon_private.payments (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id),
  plan_id uuid not null references photon_private.plans(id),
  terms jsonb not null,
  destination jsonb not null,
  provider text not null default 'qik',
  reference text,
  state text not null default 'pending' check (state in ('pending', 'confirmed', 'rejected', 'applied')),
  created_at timestamptz not null default now(),
  confirmed_at timestamptz,
  confirmed_by uuid references auth.users(id),
  check (reference is null or char_length(reference) between 1 and 100)
);

create unique index photon_one_open_payment on photon_private.payments(user_id) where state in ('pending', 'confirmed');
create unique index photon_confirmed_reference on photon_private.payments(provider, lower(reference))
  where state in ('confirmed', 'applied');
create index photon_payments_recent on photon_private.payments(created_at desc, id desc);

create table photon_private.proofs (
  payment_id uuid primary key references photon_private.payments(id) on delete cascade,
  mime text not null check (mime in ('application/pdf', 'image/png', 'image/jpeg', 'image/webp')),
  contents text not null check (octet_length(contents) between 1 and 2796204)
);

create table photon_private.licenses (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null unique references auth.users(id),
  plan_id uuid not null references photon_private.plans(id),
  state text not null check (state in ('active', 'suspended', 'revoked')),
  starts_at timestamptz not null default now(),
  ends_at timestamptz,
  device_limit integer not null check (device_limit between 1 and 10000),
  offline_hours integer not null check (offline_hours between 1 and 2160)
);

create table photon_private.devices (
  id uuid primary key default gen_random_uuid(),
  license_id uuid not null references photon_private.licenses(id),
  thumbprint text not null check (thumbprint ~ '^[A-Za-z0-9_-]{43}$'),
  label text not null check (char_length(label) between 1 and 100),
  created_at timestamptz not null default now(),
  seen_at timestamptz not null default now(),
  revoked_at timestamptz,
  unique (license_id, thumbprint)
);
create index photon_devices_recent on photon_private.devices(seen_at desc, id desc);

create table photon_private.challenges (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  session_id uuid not null,
  thumbprint text not null check (thumbprint ~ '^[A-Za-z0-9_-]{43}$'),
  expires_at timestamptz not null default (now() + interval '3 minutes'),
  unique (user_id, session_id, thumbprint)
);
create index photon_challenges_expiry on photon_private.challenges(expires_at);

create table photon_private.audit (
  id bigint generated always as identity primary key,
  actor_id uuid not null references auth.users(id),
  operation text not null,
  target_id uuid not null,
  happened_at timestamptz not null default now()
);

alter table photon_private.admins enable row level security;
alter table photon_private.qik enable row level security;
alter table photon_private.plans enable row level security;
alter table photon_private.payments enable row level security;
alter table photon_private.proofs enable row level security;
alter table photon_private.licenses enable row level security;
alter table photon_private.devices enable row level security;
alter table photon_private.challenges enable row level security;
alter table photon_private.audit enable row level security;
revoke all on all tables in schema photon_private from public, anon, authenticated;

-- Only the application server may invoke this entry point. The private
-- function checks the live Auth session and the database-backed admin grant.
create function photon_private.dispatch(actor uuid, session uuid, action text, args jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  moment timestamptz := clock_timestamp();
  administrator boolean;
  target uuid;
  plan photon_private.plans;
  payment photon_private.payments;
  license photon_private.licenses;
  device photon_private.devices;
  rows jsonb;
  current_currencies jsonb;
  page_offset integer;
  audit_action text := action;
  window_end timestamptz;
begin
  if not exists (
    select 1 from auth.sessions s join auth.users u on u.id = s.user_id
    where s.id = session and s.user_id = actor and u.email_confirmed_at is not null
      and (s.not_after is null or s.not_after > moment)
      and (u.banned_until is null or u.banned_until <= moment) and u.deleted_at is null
  ) then
    return '{"error":"session"}'::jsonb;
  end if;
  select exists(select 1 from photon_private.admins a where a.user_id = actor) into administrator;
  if left(action, 6) = 'admin_' and not administrator then
    return '{"error":"forbidden"}'::jsonb;
  end if;

  case action
  when 'overview' then
    return jsonb_build_object(
      'admin', administrator,
      'qik_ready', exists(select 1 from photon_private.qik),
      'qik', case when administrator then (select to_jsonb(q) - 'id' from photon_private.qik q)
        else (select p.destination from photon_private.payments p where p.user_id = actor and p.state = 'pending') end,
      'plans', coalesce((select jsonb_agg(to_jsonb(p) order by p.name) from photon_private.plans p where enabled), '[]'::jsonb),
      'payments', coalesce((select jsonb_agg(to_jsonb(p) - 'confirmed_by' - 'destination' order by p.created_at desc) from
        (select * from photon_private.payments where user_id = actor order by created_at desc limit 20) p), '[]'::jsonb),
      'license', (select to_jsonb(l) || jsonb_build_object('state',
        case when l.state = 'active' and l.ends_at <= moment then 'expired' else l.state end)
        from photon_private.licenses l where l.user_id = actor),
      'devices', coalesce((select jsonb_agg(to_jsonb(d) - 'thumbprint' order by d.seen_at desc)
        from photon_private.devices d join photon_private.licenses l on l.id = d.license_id where l.user_id = actor), '[]'::jsonb)
    );

  when 'request' then
    perform 1 from auth.users u where u.id = actor for no key update;
    select to_jsonb(q) - 'id' into rows from photon_private.qik q;
    if rows is null then return '{"error":"qik"}'::jsonb; end if;
    select * into plan from photon_private.plans where id = (args->>'id')::uuid and enabled;
    if not found then return '{"error":"plan"}'::jsonb; end if;
    select * into license from photon_private.licenses where user_id = actor;
    if license.state in ('suspended', 'revoked') or (license.state = 'active' and license.ends_at is null) then
      return '{"error":"license_conflict"}'::jsonb;
    end if;
    insert into photon_private.payments(user_id, plan_id, terms, destination)
      values (actor, plan.id, to_jsonb(plan) - 'enabled', rows)
      on conflict (user_id) where state in ('pending', 'confirmed') do nothing returning id into target;
    if target is null then return '{"error":"open_payment"}'::jsonb; end if;
    return jsonb_build_object('id', target);

  when 'report' then
    select * into payment from photon_private.payments
      where id = (args->>'id')::uuid and user_id = actor and state = 'pending' for update;
    if not found then return '{"error":"pending"}'::jsonb; end if;
    update photon_private.payments set reference = args->>'reference' where id = payment.id;
    insert into photon_private.proofs(payment_id, mime, contents) values (payment.id, args->>'mime', args->>'proof')
      on conflict (payment_id) do update set mime = excluded.mime, contents = excluded.contents;
    return jsonb_build_object('id', payment.id);

  when 'challenge' then
    delete from photon_private.challenges where expires_at <= moment;
    -- Bound recovery/read operations per authenticated session.
    if (select count(*) from photon_private.challenges where user_id = actor and session_id = session) >= 12 then
      return '{"error":"busy"}'::jsonb;
    end if;
    insert into photon_private.challenges(user_id, session_id, thumbprint)
      values(actor, session, args->>'key')
      on conflict (user_id, session_id, thumbprint) do update set id = gen_random_uuid(), expires_at = moment + interval '3 minutes'
      returning id into target;
    return jsonb_build_object('challenge', target);

  when 'challenge_read' then
    if not exists (select 1 from photon_private.challenges where id = (args->>'challenge')::uuid
      and user_id = actor and session_id = session and thumbprint = args->>'key' and expires_at > moment) then
      return '{"error":"challenge"}'::jsonb;
    end if;
    return '{"ok":true}'::jsonb;

  when 'lease' then
    delete from photon_private.challenges where id = (args->>'challenge')::uuid and user_id = actor
      and session_id = session and thumbprint = args->>'key' and expires_at > moment returning id into target;
    if target is null then return '{"error":"challenge"}'::jsonb; end if;
    select * into license from photon_private.licenses where user_id = actor for update;
    if not found or license.state <> 'active' or license.ends_at <= moment then
      return '{"error":"license"}'::jsonb;
    end if;
    select * into device from photon_private.devices where license_id = license.id and thumbprint = args->>'key';
    if not found then
      if args->>'label' is null then return '{"error":"device"}'::jsonb; end if;
      if (select count(*) from photon_private.devices where license_id = license.id and revoked_at is null) >= license.device_limit then
        return '{"error":"device_limit"}'::jsonb;
      end if;
      insert into photon_private.devices(license_id, thumbprint, label)
        values(license.id, args->>'key', args->>'label') returning * into device;
    elsif device.revoked_at is not null then
      return '{"error":"device"}'::jsonb;
    else
      update photon_private.devices set seen_at = moment where id = device.id;
    end if;
    window_end := least(license.ends_at, moment + make_interval(hours => license.offline_hours));
    return jsonb_build_object('license', license.id, 'device', device.id,
      'iat', floor(extract(epoch from moment) * 1000)::bigint,
      'exp', floor(extract(epoch from window_end) * 1000)::bigint);

  when 'revoke_device', 'admin_revoke_device' then
    select l.* into license from photon_private.licenses l join photon_private.devices d on d.license_id = l.id
      where d.id = (args->>'id')::uuid and (action = 'admin_revoke_device' or l.user_id = actor) for update of l;
    if not found then return '{"error":"device"}'::jsonb; end if;
    update photon_private.devices set revoked_at = moment where id = (args->>'id')::uuid
      and revoked_at is null returning id into target;
    if target is null then return '{"error":"device"}'::jsonb; end if;
    if action = 'revoke_device' then return '{"ok":true}'::jsonb; end if;

  when 'admin_restore_device' then
    select l.* into license from photon_private.licenses l join photon_private.devices d on d.license_id=l.id
      where d.id=(args->>'id')::uuid for update of l;
    if not found or license.state <> 'active' or license.ends_at <= moment then return '{"error":"license"}'::jsonb; end if;
    if (select count(*) from photon_private.devices where license_id = license.id and revoked_at is null) >= license.device_limit then
      return '{"error":"device_limit"}'::jsonb;
    end if;
    update photon_private.devices set revoked_at=null, seen_at=moment where id=(args->>'id')::uuid
      and revoked_at is not null returning id into target;
    if target is null then return '{"error":"device"}'::jsonb; end if;

  when 'admin_proof' then
    select jsonb_build_object('mime', p.mime, 'contents', p.contents) into rows
      from photon_private.proofs p where p.payment_id = (args->>'id')::uuid;
    if rows is null then return '{"error":"proof"}'::jsonb; end if;
    insert into photon_private.audit(actor_id, operation, target_id) values(actor, action, (args->>'id')::uuid);
    return rows;

  when 'admin_confirm', 'admin_reject' then
    select * into payment from photon_private.payments where id = (args->>'id')::uuid and state = 'pending' for update;
    if not found or payment.reference is null or not exists (select 1 from photon_private.proofs p where p.payment_id = payment.id) then
      return '{"error":"pending"}'::jsonb;
    end if;
    update photon_private.payments set state = case when action = 'admin_confirm' then 'confirmed' else 'rejected' end,
      confirmed_at = case when action = 'admin_confirm' then moment end, confirmed_by = actor where id = payment.id;
    target := payment.id;

  when 'admin_activate' then
    select * into payment from photon_private.payments where id = (args->>'id')::uuid and state = 'confirmed' for update;
    if not found then return '{"error":"confirmed"}'::jsonb; end if;
    select * into license from photon_private.licenses where user_id = payment.user_id for update;
    if license.state in ('suspended', 'revoked') or (license.state = 'active' and license.ends_at is null) then
      return '{"error":"license_conflict"}'::jsonb;
    end if;
    if license.id is not null and
      (select count(*) from photon_private.devices where license_id = license.id and revoked_at is null) > (payment.terms->>'device_limit')::integer then
      return '{"error":"device_limit"}'::jsonb;
    end if;
    window_end := greatest(moment, license.ends_at) + make_interval(days => (payment.terms->>'duration_days')::integer);
    if license.id is not null then audit_action := 'admin_renew'; end if;
    insert into photon_private.licenses(user_id, plan_id, state, ends_at, device_limit, offline_hours)
      values(payment.user_id, payment.plan_id, 'active', window_end,
        (payment.terms->>'device_limit')::integer, (payment.terms->>'offline_hours')::integer)
      on conflict (user_id) do update set plan_id = excluded.plan_id, state = 'active', ends_at = excluded.ends_at,
        device_limit = excluded.device_limit, offline_hours = excluded.offline_hours returning id into target;
    update photon_private.payments set state = 'applied' where id = payment.id;

  when 'admin_issue' then
    select * into plan from photon_private.plans where id = (args->>'plan_id')::uuid;
    if not found then return '{"error":"plan"}'::jsonb; end if;
    perform 1 from auth.users u where u.id = (args->>'id')::uuid
      and u.email_confirmed_at is not null and u.deleted_at is null
      and (u.banned_until is null or u.banned_until <= moment) for no key update;
    if not found then return '{"error":"user"}'::jsonb; end if;
    if exists (select 1 from photon_private.payments p where p.user_id = (args->>'id')::uuid
      and p.state in ('pending','confirmed')) then return '{"error":"open_payment"}'::jsonb; end if;
    insert into photon_private.licenses(user_id, plan_id, state, ends_at, device_limit, offline_hours)
      values ((args->>'id')::uuid,plan.id,'active',moment + make_interval(days => plan.duration_days),
        plan.device_limit,plan.offline_hours)
      on conflict (user_id) do nothing returning id into target;
    if target is null then return '{"error":"license_conflict"}'::jsonb; end if;

  when 'admin_suspend', 'admin_resume', 'admin_revoke' then
    update photon_private.licenses set state = case action when 'admin_suspend' then 'suspended'
      when 'admin_resume' then 'active' else 'revoked' end
      where id = (args->>'id')::uuid and (
        (action = 'admin_suspend' and state = 'active') or
        (action = 'admin_resume' and state = 'suspended') or
        (action = 'admin_revoke' and state <> 'revoked')
      ) returning id into target;
    if target is null then return '{"error":"license"}'::jsonb; end if;

  when 'admin_qik' then
    insert into photon_private.qik(holder,account_type,account_number,national_id,iban,note)
      values(args->>'holder',args->>'account_type',args->>'account_number',args->>'national_id',args->>'iban',args->>'note')
      on conflict (id) do update set holder=excluded.holder,account_type=excluded.account_type,
        account_number=excluded.account_number,national_id=excluded.national_id,iban=excluded.iban,
        note=excluded.note returning id into target;

  when 'admin_plan' then
    insert into photon_private.plans(id, name, kind, price_minor, currency, duration_days, device_limit, offline_hours, enabled)
    values (coalesce((args->>'id')::uuid, gen_random_uuid()), args->>'name', args->>'kind', (args->>'price_minor')::integer,
      args->>'currency', (args->>'duration_days')::integer, (args->>'device_limit')::integer,
      (args->>'offline_hours')::integer, (args->>'enabled')::boolean)
    on conflict (id) do update set name = excluded.name, kind = excluded.kind, price_minor = excluded.price_minor,
      currency = excluded.currency, duration_days = excluded.duration_days, device_limit = excluded.device_limit,
      offline_hours = excluded.offline_hours, enabled = excluded.enabled returning id into target;

  when 'admin_list' then
    page_offset := greatest(0, least(coalesce((args->>'offset')::integer,0),1000000));
    case args->>'view'
    when 'users' then
      select jsonb_agg(to_jsonb(x)) into rows from (
        select u.id,u.email,u.created_at,u.email_confirmed_at from auth.users u
        order by u.created_at desc,u.id limit 51 offset page_offset) x;
    when 'payments' then
      select jsonb_agg(to_jsonb(x) - 'destination') into rows from (
        select p.*, u.email, exists(select 1 from photon_private.proofs s where s.payment_id=p.id) as has_proof
        from photon_private.payments p join auth.users u on u.id=p.user_id
        order by p.created_at desc,p.id desc limit 51 offset page_offset) x;
    when 'licenses' then
      select jsonb_agg(to_jsonb(x)) into rows from (
        select l.id,case when l.state = 'active' and l.ends_at <= moment then 'expired' else l.state end as state,
          l.ends_at,l.device_limit,l.offline_hours,u.email from photon_private.licenses l
        join auth.users u on u.id=l.user_id order by l.starts_at desc,l.id limit 51 offset page_offset) x;
    when 'devices' then
      select jsonb_agg(to_jsonb(x)) into rows from (
        select d.id,d.label,d.seen_at,d.revoked_at,u.email from photon_private.devices d
        join photon_private.licenses l on l.id=d.license_id join auth.users u on u.id=l.user_id
        order by d.seen_at desc,d.id desc limit 51 offset page_offset) x;
    when 'plans' then
      select jsonb_agg(to_jsonb(x)) into rows from (
        select * from photon_private.plans order by name,id limit 51 offset page_offset) x;
    when 'audit' then
      select jsonb_agg(to_jsonb(x)) into rows from (
        select a.*,u.email from photon_private.audit a join auth.users u on u.id=a.actor_id
        order by a.id desc limit 51 offset page_offset) x;
    when 'income' then
      select jsonb_agg(to_jsonb(x)) into current_currencies from (
        select terms->>'currency' as currency, sum((terms->>'price_minor')::bigint) as total_minor, count(*) as payments
        from photon_private.payments where state in ('confirmed','applied') group by terms->>'currency') x;
      rows := current_currencies;
    else
      return '{"error":"invalid"}'::jsonb;
    end case;
    return jsonb_build_object('rows', coalesce(rows, '[]'::jsonb));

  else
    return '{"error":"invalid"}'::jsonb;
  end case;

  insert into photon_private.audit(actor_id, operation, target_id) values (actor, audit_action, target);
  return jsonb_build_object('id', target);
exception
  when unique_violation then return '{"error":"duplicate"}'::jsonb;
  when invalid_text_representation or check_violation or not_null_violation or numeric_value_out_of_range then
    return '{"error":"invalid"}'::jsonb;
end;
$$;
revoke all on function photon_private.dispatch(uuid,uuid,text,jsonb) from public, anon, authenticated;
grant execute on function photon_private.dispatch(uuid,uuid,text,jsonb) to service_role;

create function public.photon_dispatch(actor uuid, session uuid, action text, args jsonb)
returns jsonb language sql security invoker set search_path = ''
as $$ select photon_private.dispatch(actor, session, action, args) $$;
revoke all on function public.photon_dispatch(uuid,uuid,text,jsonb) from public, anon, authenticated;
grant execute on function public.photon_dispatch(uuid,uuid,text,jsonb) to service_role;
commit;

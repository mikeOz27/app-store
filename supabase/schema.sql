-- =========================================================
--  App Store - esquema de base de datos para Supabase
--  Pega todo este archivo en: Supabase > SQL Editor > New query > Run
--  Se puede ejecutar varias veces sin perder datos.
-- =========================================================

-- ---------- Tablas ----------
create table if not exists public.pan_perfiles (
  user_id  uuid primary key references auth.users(id) on delete cascade,
  nombre   text not null check (char_length(nombre) between 1 and 60),
  telefono text not null default '' check (char_length(telefono) <= 20)
);

-- cliente: compra (todos empiezan asi). superadmin: crea tiendas y entra a cualquiera.
-- Ser dueno no es un rol guardado: lo es quien aparece en pan_tiendas.dueno.
-- El primer superadmin se pone desde el SQL Editor (ver README.md)
alter table public.pan_perfiles add column if not exists rol text not null default 'cliente'
  check (rol in ('cliente', 'admin', 'superadmin')); -- 'admin' se convierte en tienda mas abajo

-- Nickname en su forma simple: "Laura Gómez" y " laura  gomez" dan "laura.gomez".
-- Debe dar lo mismo que la funcion slug() de app.js.
create or replace function public.pan_nick(p text)
returns text language sql immutable set search_path = public as $$
  select btrim(regexp_replace(lower(regexp_replace(normalize(p, NFD), '[\u0300-\u036f]', '', 'g')), '[^a-z0-9]+', '.', 'g'), '.');
$$;
drop index if exists public.pan_perfiles_nombre_unico;
-- Anotado: cliente que una tienda registro solo con su nombre. No tiene cuenta ni entra a la app,
-- asi que su nombre puede repetirse en otra tienda. El nickname de las cuentas si es unico
alter table public.pan_perfiles add column if not exists anotado boolean not null default false;
create unique index if not exists pan_perfiles_nick_cuenta on public.pan_perfiles (public.pan_nick(nombre)) where not anotado;
drop index if exists public.pan_perfiles_nick_unico;

-- Cada tienda es independiente: su enlace, sus productos, sus pedidos y sus deudas
create table if not exists public.pan_tiendas (
  id     uuid primary key default gen_random_uuid(),
  nombre text not null check (char_length(nombre) between 2 and 40),
  slug   text not null unique check (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
  dueno  uuid unique references public.pan_perfiles(user_id),
  activa boolean not null default true,
  pago   date, -- un dia de pago cualquiera; los demas son cada 14 dias
  creada timestamptz not null default now()
);

-- Se crea primero la tienda y despues se le asigna quien la administra
alter table public.pan_tiendas alter column dueno drop not null;

-- Si la tienda cambia de nombre, su enlace cambia y los enlaces anteriores siguen sirviendo
alter table public.pan_tiendas add column if not exists anteriores text[] not null default '{}';

-- Clientes de cada tienda. Una misma cuenta puede estar en varias
create table if not exists public.pan_clientes (
  tienda_id uuid not null references public.pan_tiendas(id) on delete cascade,
  user_id   uuid not null references public.pan_perfiles(user_id) on delete cascade,
  primary key (tienda_id, user_id)
);
create index if not exists pan_clientes_user on public.pan_clientes (user_id);

-- stock: panes que hay fisicamente. apartado: los de pedidos que aun no se entregan.
-- Disponible para pedir = stock - apartado
create table if not exists public.pan_panes (
  id       uuid primary key default gen_random_uuid(),
  nombre   text not null check (char_length(nombre) between 1 and 60),
  precio   integer not null check (precio between 1 and 10000000),
  stock    integer not null default 0 check (stock between 0 and 100000),
  apartado integer not null default 0 check (apartado >= 0),
  foto     text check (char_length(foto) <= 200),
  activo   boolean not null default true,
  creado   timestamptz not null default now(),
  constraint pan_apartado_cabe check (apartado <= stock)
);

-- Un pedido entregado ES la deuda. Al pagarse se borra.
-- Sin "on delete cascade": no se puede borrar por accidente a alguien que debe.
create table if not exists public.pan_pedidos (
  id        uuid primary key default gen_random_uuid(),
  user_id   uuid not null references public.pan_perfiles(user_id),
  estado    text not null default 'pendiente' check (estado in ('pendiente', 'entregado')),
  total     bigint not null check (total > 0),
  abonado   bigint not null default 0,
  creado    timestamptz not null default now(),
  entregado timestamptz,
  constraint pan_abono_valido check (abonado >= 0 and abonado < total)
);
create index if not exists pan_pedidos_user on public.pan_pedidos (user_id, estado);

-- Guarda nombre y precio del momento del pedido
create table if not exists public.pan_items (
  id        bigint generated always as identity primary key,
  pedido_id uuid not null references public.pan_pedidos(id) on delete cascade,
  pan_id    uuid references public.pan_panes(id) on delete set null,
  nombre    text not null,
  precio    integer not null,
  cantidad  integer not null check (cantidad between 1 and 100)
);
create index if not exists pan_items_pedido on public.pan_items (pedido_id);

-- Version anterior, con una sola tienda: lo que habia pasa a la tienda de quien administraba
alter table public.pan_panes   add column if not exists tienda_id uuid references public.pan_tiendas(id);
alter table public.pan_pedidos add column if not exists tienda_id uuid references public.pan_tiendas(id);
do $$
declare v_tienda uuid;
begin
  if exists (select 1 from information_schema.tables where table_schema = 'public' and table_name = 'pan_admins') then
    update pan_perfiles set rol = 'admin' where user_id in (select user_id from pan_admins);
    drop table pan_admins;
  end if;
  insert into pan_tiendas (nombre, slug, dueno)
  select left('Tienda de ' || nombre, 40), replace(pan_nick(nombre), '.', '-'), user_id from pan_perfiles where rol = 'admin'
  on conflict (dueno) do nothing;
  select id into v_tienda from pan_tiendas order by creada, id limit 1;
  update pan_panes   set tienda_id = v_tienda where tienda_id is null;
  update pan_pedidos set tienda_id = v_tienda where tienda_id is null;
  insert into pan_clientes select distinct tienda_id, user_id from pan_pedidos on conflict do nothing;
  alter table pan_perfiles drop constraint if exists pan_perfiles_rol_check;
  update pan_perfiles set rol = 'cliente' where rol = 'admin';
  alter table pan_perfiles add constraint pan_perfiles_rol_check check (rol in ('cliente', 'superadmin'));
end $$;
alter table public.pan_panes   alter column tienda_id set not null;
alter table public.pan_pedidos alter column tienda_id set not null;
create index if not exists pan_panes_tienda   on public.pan_panes (tienda_id);
create index if not exists pan_pedidos_tienda on public.pan_pedidos (tienda_id, estado);

-- Lo pagado ya no se borra: queda como 'pagado' para el historial de quien compro
alter table public.pan_pedidos add column if not exists pagado timestamptz;
alter table public.pan_pedidos drop constraint if exists pan_pedidos_estado_check;
alter table public.pan_pedidos add constraint pan_pedidos_estado_check check (estado in ('pendiente', 'entregado', 'pagado'));
alter table public.pan_pedidos drop constraint if exists pan_abono_valido;
alter table public.pan_pedidos add constraint pan_abono_valido
  check (abonado >= 0 and (abonado < total or (estado = 'pagado' and abonado = total)));

-- ---------- Seguridad (Row Level Security) ----------
-- Desde la app solo se puede LEER lo permitido; todo cambio pasa por las funciones de abajo.
-- A donde se le envian sus datos de acceso. No sirve para entrar
alter table public.pan_perfiles add column if not exists correo text not null default '';

-- Correos enviados por tienda en la ultima hora, para no gastar el cupo diario de Brevo. Nadie la lee directo
create table if not exists public.pan_correos (
  tienda_id uuid primary key references public.pan_tiendas(id) on delete cascade,
  desde     timestamptz not null default now(),
  enviados  int not null default 1
);
alter table public.pan_correos  enable row level security;
revoke all on public.pan_correos from anon, authenticated;
alter table public.pan_perfiles enable row level security;
alter table public.pan_tiendas  enable row level security;
alter table public.pan_clientes enable row level security;
alter table public.pan_panes    enable row level security;
alter table public.pan_pedidos  enable row level security;
alter table public.pan_items    enable row level security;

revoke all on public.pan_tiendas, public.pan_clientes, public.pan_perfiles, public.pan_panes,
              public.pan_pedidos, public.pan_items from anon, authenticated;
grant select on public.pan_panes to anon, authenticated;
grant select on public.pan_perfiles, public.pan_pedidos, public.pan_items to authenticated;

create or replace function public.pan_es_super()
returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from pan_perfiles where user_id = auth.uid() and rol = 'superadmin');
$$;

-- Maneja una tienda su dueno o el superadmin
create or replace function public.pan_maneja(p_tienda uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select pan_es_super() or exists (select 1 from pan_tiendas where id = p_tienda and dueno = auth.uid());
$$;

-- Las fotos se guardan en una carpeta por tienda
create or replace function public.pan_maneja_carpeta(p_carpeta text)
returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from pan_tiendas where id::text = p_carpeta and pan_maneja(id));
$$;

-- El dueno solo conoce a quienes han entrado a su tienda
create or replace function public.pan_es_mi_cliente(p_user uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from pan_clientes c join pan_tiendas t on t.id = c.tienda_id
                  where c.user_id = p_user and t.dueno = auth.uid());
$$;

drop policy if exists "pan: catalogo publico" on public.pan_panes;
create policy "pan: catalogo publico" on public.pan_panes
  for select to anon using (activo);

drop policy if exists "pan: catalogo con cuenta" on public.pan_panes;
create policy "pan: catalogo con cuenta" on public.pan_panes
  for select to authenticated using (activo or public.pan_maneja(tienda_id));

drop policy if exists "pan: ver perfil" on public.pan_perfiles;
create policy "pan: ver perfil" on public.pan_perfiles
  for select to authenticated using (
    user_id = (select auth.uid()) or (select public.pan_es_super()) or public.pan_es_mi_cliente(user_id));

drop policy if exists "pan: ver pedidos" on public.pan_pedidos;
create policy "pan: ver pedidos" on public.pan_pedidos
  for select to authenticated using (user_id = (select auth.uid()) or public.pan_maneja(tienda_id));

-- Hereda el permiso del pedido (la subconsulta tambien pasa por RLS)
drop policy if exists "pan: ver items" on public.pan_items;
create policy "pan: ver items" on public.pan_items
  for select to authenticated using (exists (select 1 from public.pan_pedidos p where p.id = pedido_id));

-- ---------- Funciones del comprador ----------
-- Para avisar antes de crear la cuenta. Es lo unico que puede ejecutar un visitante.
create or replace function public.pan_nick_libre(p_nombre text)
returns boolean language sql stable security definer set search_path = public as $$
  select not exists (select 1 from pan_perfiles where pan_nick(nombre) = pan_nick(p_nombre) and not anotado);
$$;

-- El nickname se elige una sola vez, porque con el se entra. Despues solo cambia el telefono.
create or replace function public.pan_guardar_perfil(p_nombre text, p_telefono text default '')
returns void language plpgsql security definer set search_path = public as $$
declare v_correo text;
begin
  if auth.uid() is null then raise exception 'Debes iniciar sesión'; end if;
  update pan_perfiles set telefono = coalesce(trim(p_telefono), '') where user_id = auth.uid();
  if found then return; end if;
  if char_length(coalesce(pan_nick(p_nombre), '')) < 2 then
    raise exception 'El nickname debe tener al menos 2 letras o números';
  end if;
  select email into v_correo from auth.users where id = auth.uid();
  -- El mismo Supabase puede tener cuentas de otras apps: aqui solo entran las creadas en esta
  if v_correo is null or v_correo not like '%@tiendas.invalid' then
    raise exception 'Esa cuenta es de otra app. Crea una aquí con tu nickname.';
  end if;
  if split_part(v_correo, '@', 1) <> pan_nick(p_nombre) then
    raise exception 'El nickname debe ser el mismo con el que entras';
  end if;
  insert into pan_perfiles (user_id, nombre, telefono)
  values (auth.uid(), regexp_replace(trim(p_nombre), '\s+', ' ', 'g'), coalesce(trim(p_telefono), ''));
exception when unique_violation then
  raise exception 'Ese nickname ya está en uso. Prueba con otro.';
end $$;

-- ---------- Perfil: foto, nickname, telefono y tema ----------
alter table public.pan_perfiles add column if not exists foto text;
alter table public.pan_perfiles add column if not exists tema text not null default 'auto';
alter table public.pan_perfiles drop constraint if exists pan_perfiles_tema_check;
alter table public.pan_perfiles add constraint pan_perfiles_tema_check check (tema in ('auto', 'claro', 'oscuro'));

-- Cambia el nickname y el telefono. El nickname es tambien con lo que se entra:
-- se cambia a la vez el correo interno de la cuenta, asi la proxima vez se entra con el nuevo
create or replace function public.pan_editar_perfil(p_nombre text, p_telefono text)
returns void language plpgsql security definer set search_path = public as $$
declare v_yo pan_perfiles; v_nombre text := regexp_replace(trim(coalesce(p_nombre, '')), '\s+', ' ', 'g');
        v_tel text := trim(coalesce(p_telefono, '')); v_nick text; v_correo text;
begin
  if auth.uid() is null then raise exception 'Debes iniciar sesión'; end if;
  select * into v_yo from pan_perfiles where user_id = auth.uid() for update;
  if not found then raise exception 'Elige tu nickname primero'; end if;
  if char_length(v_tel) > 20 then raise exception 'El teléfono es muy largo'; end if;
  if v_nombre <> v_yo.nombre then
    v_nick := pan_nick(v_nombre);
    if position('@' in v_nombre) > 0 then raise exception 'El nickname no puede llevar @'; end if;
    if char_length(v_nombre) > 30 then raise exception 'El nickname puede tener hasta 30 caracteres'; end if;
    if char_length(coalesce(v_nick, '')) < 2 then raise exception 'El nickname debe tener al menos 2 letras o números'; end if;
    if v_nick <> pan_nick(v_yo.nombre) then
      v_correo := v_nick || '@tiendas.invalid';
      if exists (select 1 from pan_perfiles where pan_nick(nombre) = v_nick and user_id <> auth.uid() and not anotado)
         or exists (select 1 from auth.users where lower(email) = v_correo and id <> auth.uid()) then
        raise exception 'Ese nickname ya está en uso. Prueba con otro.';
      end if;
      update auth.users
         set email = v_correo,
             raw_user_meta_data = coalesce(raw_user_meta_data, '{}') || jsonb_build_object('tiendas',
               coalesce(raw_user_meta_data->'tiendas', '{}') || jsonb_build_object('nombre', v_nombre))
       where id = auth.uid() and email like '%@tiendas.invalid';
      if not found then raise exception 'Esa cuenta es de otra app'; end if;
      if to_regclass('auth.identities') is not null then
        execute 'update auth.identities set identity_data = identity_data || jsonb_build_object(''email'', $1::text)
                  where user_id = $2 and provider = ''email''' using v_correo, auth.uid();
      end if;
    end if;
  end if;
  update pan_perfiles set nombre = v_nombre, telefono = v_tel where user_id = auth.uid();
exception when unique_violation then
  raise exception 'Ese nickname ya está en uso. Prueba con otro.';
end $$;

-- Pone (o quita, con null) la foto de perfil. Devuelve la anterior para borrarla
create or replace function public.pan_guardar_foto(p_foto text)
returns text language plpgsql security definer set search_path = public as $$
declare v_vieja text;
begin
  if auth.uid() is null then raise exception 'Debes iniciar sesión'; end if;
  if p_foto is not null and p_foto !~ ('^perfiles/' || auth.uid()::text || '/[0-9a-f-]{36}\.jpg$') then
    raise exception 'Esa foto no es válida';
  end if;
  select foto into v_vieja from pan_perfiles where user_id = auth.uid() for update;
  if not found then raise exception 'Elige tu nickname primero'; end if;
  update pan_perfiles set foto = p_foto where user_id = auth.uid();
  return v_vieja;
end $$;

create or replace function public.pan_guardar_tema(p_tema text)
returns void language plpgsql security definer set search_path = public as $$
begin
  if coalesce(p_tema, '') not in ('auto', 'claro', 'oscuro') then raise exception 'Ese tema no existe'; end if;
  update pan_perfiles set tema = p_tema where user_id = auth.uid();
  if not found then raise exception 'Elige tu nickname primero'; end if;
end $$;

-- p_items: [{"id": "<uuid del pan>", "cantidad": 2}, ...]
-- p_total: el total que vio el comprador; si un precio cambio, no se crea el pedido.
-- Datos publicos de una tienda: hay que conocer su enlace, no se pueden listar
create or replace function public.pan_tienda(p_slug text)
returns table (id uuid, nombre text, slug text, activa boolean, pago date, mia boolean)
language sql stable security definer set search_path = public as $$
  select t.id, t.nombre, t.slug, t.activa, t.pago, coalesce(t.dueno = auth.uid(), false)
    from pan_tiendas t where t.slug = lower(p_slug) or lower(p_slug) = any(t.anteriores);
$$;

create or replace function public.pan_entrar(p_tienda uuid)
returns void language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is null then raise exception 'Debes iniciar sesión'; end if;
  insert into pan_clientes (tienda_id, user_id) values (p_tienda, auth.uid()) on conflict do nothing;
end $$;

-- Las tiendas donde compro o de las que soy dueno
create or replace function public.pan_mis_tiendas()
returns table (nombre text, slug text, mia boolean, pago date, deuda bigint, pendientes bigint)
language sql stable security definer set search_path = public as $$
  select t.nombre, t.slug, coalesce(t.dueno = auth.uid(), false), t.pago,
         coalesce(sum(p.total - p.abonado) filter (where p.estado = 'entregado'), 0)::bigint,
         count(p.id) filter (where p.estado = 'pendiente')
    from pan_tiendas t left join pan_pedidos p on p.tienda_id = t.id and p.user_id = auth.uid()
   where t.dueno = auth.uid() or exists (select 1 from pan_clientes c where c.tienda_id = t.id and c.user_id = auth.uid())
   group by t.id order by coalesce(t.dueno = auth.uid(), false) desc, t.nombre;
$$;

-- Uso interno: lo llaman pan_solicitar y pan_registrar_pedido, que deciden para quien es.
-- Con p_juntar, si ya tiene un pedido por entregar en la tienda, lo suma a ese en vez de abrir otro
drop function if exists public.pan_nuevo_pedido(uuid, uuid, jsonb, bigint);
create or replace function public.pan_nuevo_pedido(p_tienda uuid, p_user uuid, p_items jsonb, p_total bigint, p_juntar boolean)
returns uuid language plpgsql security definer set search_path = public as $$
declare v_pedido uuid; v_nuevo boolean := true; v_total bigint := 0; v_cant int; r record; b pan_panes;
begin
  -- Bloquea el perfil: dos envios simultaneos de la misma persona van en fila
  perform 1 from pan_perfiles where user_id = p_user for update;
  if not found then raise exception 'Elige tu nickname antes de pedir'; end if;
  if not exists (select 1 from pan_tiendas where id = p_tienda and activa) then
    raise exception 'Esta tienda está cerrada por ahora';
  end if;
  if jsonb_typeof(p_items) is distinct from 'array' or jsonb_array_length(p_items) not between 1 and 100 then
    raise exception 'Elige al menos un producto';
  end if;
  if p_juntar then
    select id into v_pedido from pan_pedidos
     where user_id = p_user and tienda_id = p_tienda and estado = 'pendiente' order by creado limit 1 for update;
    v_nuevo := v_pedido is null;
  end if;
  if v_nuevo then
    if (select count(*) from pan_pedidos where user_id = p_user and tienda_id = p_tienda and estado = 'pendiente') >= 10 then
      raise exception 'Hay demasiados pedidos pendientes. Primero hay que entregar alguno.';
    end if;
    v_pedido := gen_random_uuid();
    insert into pan_pedidos (id, tienda_id, user_id, total) values (v_pedido, p_tienda, p_user, 1);
  end if;

  insert into pan_clientes (tienda_id, user_id) values (p_tienda, p_user) on conflict do nothing;
  -- En orden de id para que dos pedidos a la vez no se bloqueen entre si
  for r in
    select (x->>'id')::uuid as id, sum((x->>'cantidad')::int)::int as cantidad
    from jsonb_array_elements(p_items) x group by 1 order by 1
  loop
    if r.cantidad is null or r.cantidad not between 1 and 100 then
      raise exception 'La cantidad debe estar entre 1 y 100';
    end if;
    select * into b from pan_panes where id = r.id and tienda_id = p_tienda and activo for update;
    if not found then raise exception 'Uno de los productos ya no está a la venta'; end if;
    if b.stock - b.apartado < r.cantidad then
      raise exception 'Solo quedan % de %', b.stock - b.apartado, b.nombre;
    end if;
    update pan_panes set apartado = apartado + r.cantidad where id = b.id;
    -- El mismo producto al mismo precio se suma en la misma linea
    v_cant := null;
    if not v_nuevo then
      select cantidad + r.cantidad into v_cant from pan_items
       where pedido_id = v_pedido and pan_id = b.id and precio = b.precio and nombre = b.nombre;
      if v_cant > 100 then raise exception 'Máximo 100 de % por pedido', b.nombre; end if;
      update pan_items set cantidad = v_cant
       where pedido_id = v_pedido and pan_id = b.id and precio = b.precio and nombre = b.nombre;
    end if;
    if v_cant is null then
      insert into pan_items (pedido_id, pan_id, nombre, precio, cantidad)
      values (v_pedido, b.id, b.nombre, b.precio, r.cantidad);
    end if;
    v_total := v_total + b.precio::bigint * r.cantidad;
  end loop;

  if v_total is distinct from p_total then
    raise exception 'Cambió el precio de un producto. Revisa el nuevo total y vuelve a enviar.';
  end if;
  update pan_pedidos set total = case when v_nuevo then v_total else total + v_total end where id = v_pedido;
  return v_pedido;
end $$;

create or replace function public.pan_solicitar(p_tienda uuid, p_items jsonb, p_total bigint)
returns uuid language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is null then raise exception 'Debes iniciar sesión'; end if;
  return pan_nuevo_pedido(p_tienda, auth.uid(), p_items, p_total, true);
end $$;

-- ---------- Ventas en persona: la admin anota el pedido de quien no uso la app ----------
create or replace function public.pan_lista_clientes(p_tienda uuid)
returns table (user_id uuid, nombre text) language plpgsql stable security definer set search_path = public as $$
begin
  perform pan_exigir(p_tienda);
  return query select f.user_id, f.nombre from pan_clientes c join pan_perfiles f on f.user_id = c.user_id
                where c.tienda_id = p_tienda order by pan_nick(f.nombre);
end $$;

-- Suma a la tienda una cuenta que ya existe
create or replace function public.pan_agregar_cliente(p_tienda uuid, p_nombre text)
returns uuid language plpgsql security definer set search_path = public as $$
declare v_user uuid;
begin
  perform pan_exigir(p_tienda);
  select user_id into v_user from pan_perfiles where pan_nick(nombre) = pan_nick(p_nombre) and not anotado;
  if not found then raise exception 'No existe una cuenta con ese nickname'; end if;
  insert into pan_clientes (tienda_id, user_id) values (p_tienda, v_user) on conflict do nothing;
  return v_user;
end $$;

-- ---------- Clientes anotados: llegan en persona, no tienen cuenta y la admin solo pone su nombre ----------
-- Su perfil no tiene cuenta detras, por eso el perfil ya no exige un usuario de auth
alter table public.pan_perfiles drop constraint if exists pan_perfiles_user_id_fkey;
alter table public.pan_perfiles alter column user_id set default gen_random_uuid();
alter table public.pan_perfiles add column if not exists tienda_anotado uuid references public.pan_tiendas(id) on delete cascade;
alter table public.pan_clientes add column if not exists desde timestamptz not null default now();

-- Revisa nombre y telefono de un anotado, y que la tienda no tenga ya un cliente con ese nombre
create or replace function public.pan_nombre_cliente(p_tienda uuid, p_user uuid, p_nombre text, p_telefono text)
returns text language plpgsql stable security definer set search_path = public as $$
declare v_nombre text := regexp_replace(trim(coalesce(p_nombre, '')), '\s+', ' ', 'g');
begin
  if char_length(coalesce(pan_nick(v_nombre), '')) < 2 then raise exception 'El nombre debe tener al menos 2 letras o números'; end if;
  if char_length(v_nombre) > 40 then raise exception 'El nombre puede tener hasta 40 caracteres'; end if;
  if char_length(trim(coalesce(p_telefono, ''))) > 20 then raise exception 'El teléfono es muy largo'; end if;
  if exists (select 1 from pan_clientes c join pan_perfiles f on f.user_id = c.user_id
              where c.tienda_id = p_tienda and pan_nick(f.nombre) = pan_nick(v_nombre) and f.user_id is distinct from p_user) then
    raise exception 'Ya tienes un cliente llamado %. Elígelo de la lista o usa otro nombre.', v_nombre;
  end if;
  return v_nombre;
end $$;

create or replace function public.pan_anotar_cliente(p_tienda uuid, p_nombre text, p_telefono text default '')
returns uuid language plpgsql security definer set search_path = public as $$
declare v_nombre text; v_id uuid;
begin
  perform pan_exigir(p_tienda);
  v_nombre := pan_nombre_cliente(p_tienda, null, p_nombre, p_telefono);
  insert into pan_perfiles (nombre, telefono, anotado, tienda_anotado)
  values (v_nombre, trim(coalesce(p_telefono, '')), true, p_tienda) returning user_id into v_id;
  insert into pan_clientes (tienda_id, user_id) values (p_tienda, v_id);
  return v_id;
end $$;

-- Solo los anotados: los que tienen cuenta cambian sus datos en su perfil
create or replace function public.pan_editar_cliente(p_user uuid, p_nombre text, p_telefono text)
returns void language plpgsql security definer set search_path = public as $$
declare v_tienda uuid; v_nombre text;
begin
  select tienda_anotado into v_tienda from pan_perfiles where user_id = p_user and anotado for update;
  if not found then raise exception 'Solo puedes editar los clientes que anotaste tú'; end if;
  perform pan_exigir(v_tienda);
  v_nombre := pan_nombre_cliente(v_tienda, p_user, p_nombre, p_telefono);
  update pan_perfiles set nombre = v_nombre, telefono = trim(coalesce(p_telefono, '')) where user_id = p_user;
end $$;

-- ---------- Pagos: cada pago que registra la admin, para su resumen ----------
create table if not exists public.pan_pagos (
  id        bigint generated always as identity primary key,
  tienda_id uuid not null references public.pan_tiendas(id) on delete cascade,
  user_id   uuid not null references public.pan_perfiles(user_id) on delete cascade,
  monto     bigint not null check (monto > 0),
  fecha     timestamptz not null default now()
);
create index if not exists pan_pagos_tienda on public.pan_pagos (tienda_id, fecha);
alter table public.pan_pagos enable row level security;
revoke all on public.pan_pagos from anon, authenticated;

-- ---------- Panel de la admin: todo lo de su tienda ----------
create or replace function public.pan_ventas(p_tienda uuid)
returns table (id uuid, user_id uuid, cliente text, estado text, total bigint, abonado bigint,
               creado timestamptz, entregado timestamptz, pagado timestamptz, items jsonb)
language plpgsql stable security definer set search_path = public as $$
begin
  perform pan_exigir(p_tienda);
  return query
    select p.id, p.user_id, f.nombre, p.estado, p.total, p.abonado, p.creado, p.entregado, p.pagado,
           coalesce((select jsonb_agg(jsonb_build_object('nombre', i.nombre, 'precio', i.precio, 'cantidad', i.cantidad) order by i.id)
                       from pan_items i where i.pedido_id = p.id), '[]')
      from pan_pedidos p join pan_perfiles f on f.user_id = p.user_id
     where p.tienda_id = p_tienda
     order by p.creado desc
     limit 3000;
end $$;

create or replace function public.pan_pagos_tienda(p_tienda uuid)
returns table (id bigint, user_id uuid, cliente text, monto bigint, fecha timestamptz)
language plpgsql stable security definer set search_path = public as $$
begin
  perform pan_exigir(p_tienda);
  return query select g.id, g.user_id, f.nombre, g.monto, g.fecha
                 from pan_pagos g join pan_perfiles f on f.user_id = g.user_id
                where g.tienda_id = p_tienda order by g.fecha desc limit 2000;
end $$;

create or replace function public.pan_clientes_tienda(p_tienda uuid)
returns table (user_id uuid, nombre text, telefono text, correo text, foto text, anotado boolean, desde timestamptz,
               comprado bigint, deuda bigint, pendientes bigint, ultimo timestamptz)
language plpgsql stable security definer set search_path = public as $$
begin
  perform pan_exigir(p_tienda);
  return query
    select f.user_id, f.nombre, f.telefono, f.correo, f.foto, f.anotado, c.desde,
           coalesce(sum(p.total) filter (where p.estado in ('entregado', 'pagado')), 0)::bigint,
           coalesce(sum(p.total - p.abonado) filter (where p.estado = 'entregado'), 0)::bigint,
           count(p.id) filter (where p.estado = 'pendiente'),
           max(p.creado)
      from pan_clientes c join pan_perfiles f on f.user_id = c.user_id
      left join pan_pedidos p on p.tienda_id = c.tienda_id and p.user_id = c.user_id
     where c.tienda_id = p_tienda
     group by f.user_id, c.desde
     order by pan_nick(f.nombre);
end $$;

create or replace function public.pan_registrar_pedido(p_tienda uuid, p_user uuid, p_items jsonb, p_total bigint, p_entregado boolean)
returns uuid language plpgsql security definer set search_path = public as $$
declare v_pedido uuid;
begin
  perform pan_exigir(p_tienda);
  if not exists (select 1 from pan_clientes where tienda_id = p_tienda and user_id = p_user) then
    raise exception 'Esa persona no es cliente de esta tienda';
  end if;
  -- Lo que se entrega en el acto va aparte; lo que queda por entregar se suma a lo pendiente
  v_pedido := pan_nuevo_pedido(p_tienda, p_user, p_items, p_total, not p_entregado);
  if p_entregado then perform pan_entregar(v_pedido); end if;
  return v_pedido;
end $$;

-- Cancela (borra) un pedido pendiente: lo puede hacer quien lo pidio o la administradora
create or replace function public.pan_cancelar(p_pedido uuid)
returns void language plpgsql security definer set search_path = public as $$
declare p pan_pedidos; r record;
begin
  select * into p from pan_pedidos
   where id = p_pedido and (user_id = auth.uid() or pan_maneja(tienda_id)) for update;
  if not found then raise exception 'Ese pedido ya no existe'; end if;
  if p.estado <> 'pendiente' then raise exception 'Ese pedido ya fue entregado'; end if;
  for r in select pan_id, cantidad from pan_items where pedido_id = p.id and pan_id is not null order by pan_id loop
    update pan_panes set apartado = apartado - r.cantidad where id = r.pan_id;
  end loop;
  delete from pan_pedidos where id = p.id;
end $$;

-- ---------- Funciones del superadmin ----------
create or replace function public.pan_asignar_rol(p_user uuid, p_rol text)
returns void language plpgsql security definer set search_path = public as $$
begin
  -- En fila: evita que dos superadmins se quiten el rol a la vez y no quede ninguno
  perform 1 from pan_perfiles where rol = 'superadmin' order by user_id for update;
  if not pan_es_super() then raise exception 'Solo el superadmin puede asignar roles'; end if;
  if p_user = auth.uid() then raise exception 'No puedes cambiar tu propio rol'; end if;
  if p_rol is null or p_rol not in ('cliente', 'superadmin') then raise exception 'Ese rol no existe'; end if;
  update pan_perfiles set rol = p_rol where user_id = p_user;
  if not found then raise exception 'Ese usuario ya no existe'; end if;
end $$;

-- Enlace que corresponde a un nombre; avisa si ya lo usa (o lo uso) otra tienda
create or replace function public.pan_slug(p_nombre text, p_tienda uuid)
returns text language plpgsql stable security definer set search_path = public as $$
declare v_slug text := replace(pan_nick(p_nombre), '.', '-');
begin
  if char_length(coalesce(v_slug, '')) < 2 or char_length(trim(p_nombre)) > 40 then
    raise exception 'El nombre de la tienda debe tener entre 2 y 40 letras o números';
  end if;
  if exists (select 1 from pan_tiendas where id is distinct from p_tienda and (slug = v_slug or v_slug = any(anteriores))) then
    raise exception 'Ya existe una tienda con ese nombre';
  end if;
  return v_slug;
end $$;

-- Con dueno, el nombre es opcional: queda "Tienda de ..." y despues le pone el suyo
create or replace function public.pan_crear_tienda(p_nombre text, p_dueno uuid default null)
returns text language plpgsql security definer set search_path = public as $$
declare v_nombre text; v_slug text;
begin
  if not pan_es_super() then raise exception 'Solo el superadmin puede crear tiendas'; end if;
  v_nombre := nullif(regexp_replace(trim(p_nombre), '\s+', ' ', 'g'), '');
  if p_dueno is not null then
    select coalesce(v_nombre, left('Tienda de ' || nombre, 40)) into v_nombre from pan_perfiles where user_id = p_dueno;
    if not found then raise exception 'Ese usuario ya no existe'; end if;
  end if;
  if exists (select 1 from pan_tiendas where dueno = p_dueno) then raise exception 'Esa persona ya tiene una tienda'; end if;
  v_slug := pan_slug(v_nombre, null);
  insert into pan_tiendas (nombre, slug, dueno) values (v_nombre, v_slug, p_dueno);
  return v_slug;
end $$;

-- Pone o cambia a quien administra la tienda
create or replace function public.pan_asignar_dueno(p_tienda uuid, p_user uuid)
returns void language plpgsql security definer set search_path = public as $$
begin
  if not pan_es_super() then raise exception 'Solo el superadmin puede asignar administradores'; end if;
  if not exists (select 1 from pan_perfiles where user_id = p_user) then raise exception 'Ese usuario ya no existe'; end if;
  if exists (select 1 from pan_tiendas where dueno = p_user and id <> p_tienda) then raise exception 'Esa persona ya tiene una tienda'; end if;
  update pan_tiendas set dueno = p_user where id = p_tienda;
  if not found then raise exception 'Esa tienda ya no existe'; end if;
end $$;

-- Cada quien pone el suyo y el superadmin el de cualquiera. Quien administra una tienda no puede cambiarlo:
-- ahi llega la contrasena temporal y la cuenta sirve en otras tiendas
create or replace function public.pan_guardar_correo(p_user uuid, p_correo text)
returns void language plpgsql security definer set search_path = public as $$
declare v_correo text := trim(coalesce(p_correo, ''));
begin
  if p_user is distinct from auth.uid() and not pan_es_super() then raise exception 'Solo el superadmin puede hacer esto'; end if;
  if v_correo <> '' and (char_length(v_correo) > 254 or v_correo !~ '^[^\s@,;<>"]+@[^\s@,;<>"]+\.[^\s@,;<>"]+$') then
    raise exception 'Revisa el correo: no parece válido';
  end if;
  update pan_perfiles set correo = v_correo where user_id = p_user;
  if not found then raise exception 'Ese usuario ya no existe'; end if;
end $$;

-- Para quien olvido su contrasena: pone una temporal, cierra sus sesiones y al entrar debe crear la suya
create or replace function public.pan_restablecer_clave(p_user uuid, p_clave text)
returns void language plpgsql security definer set search_path = public as $$
begin
  if not pan_es_super() then raise exception 'Solo el superadmin puede hacer esto'; end if;
  if exists (select 1 from pan_perfiles where user_id = p_user and rol = 'superadmin') then
    raise exception 'La contraseña de un superadmin solo la cambia él mismo';
  end if;
  if char_length(coalesce(p_clave, '')) < 8 then raise exception 'La contraseña temporal es muy corta'; end if;
  update auth.users
     set encrypted_password = extensions.crypt(p_clave, extensions.gen_salt('bf')),
         raw_user_meta_data = coalesce(raw_user_meta_data, '{}') || jsonb_build_object('tiendas',
           coalesce(raw_user_meta_data->'tiendas', '{}') || '{"temporal": true}')
   where id = p_user and email like '%@tiendas.invalid' and exists (select 1 from pan_perfiles where user_id = p_user);
  if not found then raise exception 'Ese usuario ya no existe'; end if;
  delete from auth.sessions where user_id = p_user;
end $$;

-- ---------- Olvide mi contrasena: un codigo de 6 numeros al correo de la cuenta ----------
-- Solo se guarda el hash. Vence en 15 minutos, admite 5 intentos y se piden hasta 5 por dia
create table if not exists public.pan_codigos (
  id       bigint generated always as identity primary key,
  user_id  uuid not null references public.pan_perfiles(user_id) on delete cascade,
  hash     text not null,
  creado   timestamptz not null default now(),
  expira   timestamptz not null,
  intentos int not null default 0,
  usado    boolean not null default false
);
create index if not exists pan_codigos_user on public.pan_codigos (user_id, creado);
alter table public.pan_codigos enable row level security;
revoke all on public.pan_codigos from anon, authenticated;

-- Solo la llama la funcion enviar-acceso con la llave de servicio: devuelve el codigo para mandarlo por correo
-- Si el nickname no existe o no tiene correo no devuelve nada, y la app responde lo mismo en todos los casos
create or replace function public.pan_codigo_crear(p_nick text)
returns table (nombre text, correo text, codigo text) language plpgsql security definer set search_path = public as $$
declare f pan_perfiles; v_codigo text;
begin
  select * into f from pan_perfiles p where pan_nick(p.nombre) = pan_nick(p_nick) and not p.anotado
     and coalesce(p.correo, '') <> '' and exists (select 1 from auth.users u where u.id = p.user_id and u.email like '%@tiendas.invalid');
  if not found then return; end if;
  if exists (select 1 from pan_codigos where user_id = f.user_id and creado > now() - interval '1 minute') then
    raise exception 'Ya te enviamos un código. Espera un minuto para pedir otro.';
  end if;
  if (select count(*) from pan_codigos where user_id = f.user_id and creado > now() - interval '1 day') >= 5 then
    raise exception 'Ya pediste muchos códigos hoy. Inténtalo mañana o pídele ayuda al superadmin.';
  end if;
  v_codigo := lpad(((('x' || encode(extensions.gen_random_bytes(4), 'hex'))::bit(32)::bigint) % 1000000)::text, 6, '0');
  update pan_codigos set usado = true where user_id = f.user_id and not usado;
  insert into pan_codigos (user_id, hash, expira)
  values (f.user_id, extensions.crypt(v_codigo, extensions.gen_salt('bf')), now() + interval '15 minutes');
  return query select f.nombre, f.correo, v_codigo;
end $$;

-- Cualquiera la puede llamar: sin el codigo correcto no cambia nada. Devuelve '' si salio bien o el motivo
-- (no lanza error, para que el intento fallido quede contado)
create or replace function public.pan_codigo_usar(p_nick text, p_codigo text, p_clave text)
returns text language plpgsql security definer set search_path = public as $$
declare c pan_codigos; v_user uuid;
begin
  if char_length(coalesce(p_clave, '')) < 6 then return 'La contraseña nueva debe tener al menos 6 caracteres'; end if;
  select user_id into v_user from pan_perfiles where pan_nick(nombre) = pan_nick(p_nick) and not anotado;
  select * into c from pan_codigos where user_id = v_user and not usado and expira > now() order by creado desc limit 1 for update;
  if v_user is null or c.id is null then return 'El código venció o no es válido. Pide uno nuevo.'; end if;
  if c.intentos >= 5 then return 'Demasiados intentos. Pide un código nuevo.'; end if;
  if extensions.crypt(trim(coalesce(p_codigo, '')), c.hash) <> c.hash then
    update pan_codigos set intentos = intentos + 1 where id = c.id;
    return case when c.intentos + 1 >= 5 then 'Demasiados intentos. Pide un código nuevo.' else 'El código no es correcto' end;
  end if;
  update pan_codigos set usado = true where id = c.id;
  update auth.users
     set encrypted_password = extensions.crypt(p_clave, extensions.gen_salt('bf')),
         raw_user_meta_data = coalesce(raw_user_meta_data, '{}') || jsonb_build_object('tiendas',
           coalesce(raw_user_meta_data->'tiendas', '{}') - 'temporal')
   where id = v_user and email like '%@tiendas.invalid';
  delete from auth.sessions where user_id = v_user;
  return '';
end $$;

-- La llama la funcion enviar-acceso antes de cada correo: comprueba quien es y lleva la cuenta
create or replace function public.pan_permiso_correo(p_slug text)
returns table (nombre text, slug text) language plpgsql security definer set search_path = public as $$
declare t pan_tiendas; v_enviados int;
begin
  -- Sin tienda: el superadmin le escribe a un usuario de la plataforma
  if p_slug is null then
    if not pan_es_super() then raise exception 'Solo el superadmin puede hacer esto'; end if;
    return query select 'App Store'::text, null::text;
    return;
  end if;
  select * into t from pan_tiendas x where x.slug = p_slug;
  if not found then raise exception 'No encontramos esa tienda'; end if;
  perform pan_exigir(t.id);
  insert into pan_correos as c (tienda_id) values (t.id)
  on conflict (tienda_id) do update
    set enviados = case when c.desde < now() - interval '1 hour' then 1 else c.enviados + 1 end,
        desde    = case when c.desde < now() - interval '1 hour' then now() else c.desde end
  returning c.enviados into v_enviados;
  if v_enviados > 20 then raise exception 'Demasiados correos seguidos. Espera una hora.'; end if;
  return query select t.nombre, t.slug;
end $$;

-- Cerrar no borra nada: no recibe pedidos, pero las deudas se siguen cobrando
create or replace function public.pan_abrir_tienda(p_tienda uuid, p_activa boolean)
returns void language plpgsql security definer set search_path = public as $$
begin
  if not pan_es_super() then raise exception 'Solo el superadmin puede abrir o cerrar tiendas'; end if;
  update pan_tiendas set activa = p_activa where id = p_tienda;
  if not found then raise exception 'Esa tienda ya no existe'; end if;
end $$;

create or replace function public.pan_resumen()
returns table (id uuid, nombre text, slug text, activa boolean, dueno uuid, dueno_nombre text,
               deuda bigint, pendientes bigint, clientes bigint)
language plpgsql stable security definer set search_path = public as $$
begin
  if not pan_es_super() then raise exception 'Solo el superadmin puede ver todas las tiendas'; end if;
  return query
  select t.id, t.nombre, t.slug, t.activa, t.dueno, f.nombre,
         (select coalesce(sum(p.total - p.abonado), 0)::bigint from pan_pedidos p where p.tienda_id = t.id and p.estado = 'entregado'),
         (select count(*) from pan_pedidos p where p.tienda_id = t.id and p.estado = 'pendiente'),
         (select count(*) from pan_clientes c where c.tienda_id = t.id)
    from pan_tiendas t left join pan_perfiles f on f.user_id = t.dueno order by t.nombre;
end $$;

-- ---------- Funciones de quien maneja la tienda ----------
create or replace function public.pan_exigir(p_tienda uuid)
returns void language plpgsql stable security definer set search_path = public as $$
begin
  if not pan_maneja(p_tienda) then raise exception 'Solo quien administra la tienda puede hacer esto'; end if;
end $$;

-- Devuelve el enlace, que cambia con el nombre
drop function if exists public.pan_editar_tienda(uuid, text, date);
create function public.pan_editar_tienda(p_tienda uuid, p_nombre text, p_pago date)
returns text language plpgsql security definer set search_path = public as $$
declare v_slug text;
begin
  perform pan_exigir(p_tienda);
  v_slug := pan_slug(p_nombre, p_tienda);
  update pan_tiendas
     set nombre = regexp_replace(trim(p_nombre), '\s+', ' ', 'g'), pago = p_pago, slug = v_slug,
         anteriores = case when slug = v_slug then anteriores
                           else array_remove(anteriores, v_slug) || slug end
   where id = p_tienda;
  return v_slug;
end $$;

-- p_stock_visto: stock que mostraba la pantalla; evita pisar una entrega hecha mientras tanto
create or replace function public.pan_guardar_pan(
  p_tienda uuid, p_id uuid, p_nombre text, p_precio int, p_stock int, p_stock_visto int, p_activo boolean, p_foto text)
returns uuid language plpgsql security definer set search_path = public as $$
declare b pan_panes; v_id uuid;
begin
  perform pan_exigir(p_tienda);
  if coalesce(trim(p_nombre), '') = '' then raise exception 'Escribe el nombre del producto'; end if;
  if p_precio is null or p_precio < 1 then raise exception 'El precio debe ser mayor que cero'; end if;
  if p_stock is null or p_stock < 0 then raise exception 'El stock no puede ser negativo'; end if;
  if p_id is null then
    insert into pan_panes (tienda_id, nombre, precio, stock, activo, foto)
    values (p_tienda, trim(p_nombre), p_precio, p_stock, p_activo, p_foto) returning id into v_id;
    return v_id;
  end if;
  select * into b from pan_panes where id = p_id and tienda_id = p_tienda for update;
  if not found then raise exception 'Ese producto ya no existe'; end if;
  if b.stock is distinct from p_stock_visto then
    raise exception 'El stock cambió mientras editabas: ahora hay %. Ábrelo de nuevo.', b.stock;
  end if;
  if p_stock < b.apartado then
    raise exception 'Hay % apartados en pedidos pendientes: el stock no puede ser menor', b.apartado;
  end if;
  update pan_panes set nombre = trim(p_nombre), precio = p_precio, stock = p_stock,
                       activo = p_activo, foto = p_foto where id = p_id;
  return p_id;
end $$;

create or replace function public.pan_eliminar_pan(p_id uuid)
returns void language plpgsql security definer set search_path = public as $$
declare b pan_panes;
begin
  select * into b from pan_panes where id = p_id for update;
  if not found then raise exception 'Ese producto ya no existe'; end if;
  perform pan_exigir(b.tienda_id);
  if b.apartado > 0 then raise exception 'Ese producto está en pedidos pendientes. Entrégalos o cancélalos primero.'; end if;
  delete from pan_panes where id = p_id;
end $$;

-- Entregar: descuenta del stock y el pedido pasa a ser deuda
create or replace function public.pan_entregar(p_pedido uuid)
returns void language plpgsql security definer set search_path = public as $$
declare p pan_pedidos; r record;
begin
  select * into p from pan_pedidos where id = p_pedido for update;
  if not found then raise exception 'Ese pedido fue cancelado'; end if;
  perform pan_exigir(p.tienda_id);
  if p.estado <> 'pendiente' then raise exception 'Ese pedido ya estaba entregado'; end if;
  for r in select pan_id, cantidad from pan_items where pedido_id = p.id and pan_id is not null order by pan_id loop
    update pan_panes set stock = stock - r.cantidad, apartado = apartado - r.cantidad where id = r.pan_id;
  end loop;
  update pan_pedidos set estado = 'entregado', entregado = now() where id = p.id;
end $$;

-- Deshacer una entrega marcada por error: vuelve a pendiente y el stock regresa
create or replace function public.pan_deshacer_entrega(p_pedido uuid)
returns void language plpgsql security definer set search_path = public as $$
declare p pan_pedidos; r record;
begin
  select * into p from pan_pedidos where id = p_pedido for update;
  if not found then raise exception 'Esa entrega ya fue pagada o no existe'; end if;
  perform pan_exigir(p.tienda_id);
  if p.estado <> 'entregado' then raise exception 'Ese pedido sigue pendiente'; end if;
  if p.abonado > 0 then raise exception 'Esa entrega ya tiene un abono y no se puede deshacer'; end if;
  for r in select pan_id, cantidad from pan_items where pedido_id = p.id and pan_id is not null order by pan_id loop
    update pan_panes set stock = stock + r.cantidad, apartado = apartado + r.cantidad where id = r.pan_id;
  end loop;
  update pan_pedidos set estado = 'pendiente', entregado = null where id = p.id;
end $$;

-- Marcar una entrega como pagada: sale de Deudas y queda en el historial de quien compro
create or replace function public.pan_pagar_entrega(p_pedido uuid)
returns void language plpgsql security definer set search_path = public as $$
declare p pan_pedidos;
begin
  select * into p from pan_pedidos where id = p_pedido and estado = 'entregado' for update;
  if not found then raise exception 'Esa deuda ya no existe'; end if;
  perform pan_exigir(p.tienda_id);
  update pan_pedidos set estado = 'pagado', abonado = total, pagado = now() where id = p.id;
  insert into pan_pagos (tienda_id, user_id, monto) values (p.tienda_id, p.user_id, p.total - p.abonado);
end $$;

-- Abono: cubre primero las entregas mas antiguas; las que quedan en cero pasan a pagadas.
-- Devuelve lo que la persona sigue debiendo.
create or replace function public.pan_abonar(p_tienda uuid, p_user uuid, p_monto bigint)
returns bigint language plpgsql security definer set search_path = public as $$
declare v_deuda bigint := 0; v_resto bigint := p_monto; r record;
begin
  perform pan_exigir(p_tienda);
  if p_monto is null or p_monto < 1 then raise exception 'Escribe un valor mayor que cero'; end if;
  for r in select id, total - abonado as debe from pan_pedidos
            where tienda_id = p_tienda and user_id = p_user and estado = 'entregado' order by entregado, id for update
  loop
    v_deuda := v_deuda + r.debe;
    if v_resto >= r.debe then
      update pan_pedidos set estado = 'pagado', abonado = total, pagado = now() where id = r.id;
      v_resto := v_resto - r.debe;
    elsif v_resto > 0 then
      update pan_pedidos set abonado = abonado + v_resto where id = r.id;
      v_resto := 0;
    end if;
  end loop;
  if v_resto > 0 then raise exception 'El valor es mayor que la deuda ($%)', replace(to_char(v_deuda, 'FM999,999,999,999'), ',', '.'); end if;
  insert into pan_pagos (tienda_id, user_id, monto) values (p_tienda, p_user, p_monto);
  return v_deuda - p_monto;
end $$;

-- Todos mis pedidos en todas las tiendas, del mas reciente al mas antiguo
create or replace function public.pan_historial()
returns table (id uuid, tienda text, slug text, estado text, total bigint, abonado bigint,
               creado timestamptz, entregado timestamptz, pagado timestamptz, items jsonb)
language sql stable security definer set search_path = public as $$
  select p.id, t.nombre, t.slug, p.estado, p.total, p.abonado, p.creado, p.entregado, p.pagado,
         coalesce((select jsonb_agg(jsonb_build_object('nombre', i.nombre, 'precio', i.precio, 'cantidad', i.cantidad) order by i.id)
                     from pan_items i where i.pedido_id = p.id), '[]')
    from pan_pedidos p join pan_tiendas t on t.id = p.tienda_id
   where p.user_id = auth.uid()
   order by p.creado desc
   limit 1000;
$$;

-- ---------- Permisos de ejecucion ----------
do $$
declare f record;
begin
  for f in select oid::regprocedure as firma, proname from pg_proc
            where pronamespace = 'public'::regnamespace and proname like 'pan\_%'
  loop
    execute format('revoke execute on function %s from public, anon, authenticated', f.firma);
    if f.proname not in ('pan_exigir', 'pan_slug', 'pan_nuevo_pedido', 'pan_nombre_cliente', 'pan_codigo_crear') then
      execute format('grant execute on function %s to authenticated', f.firma);
    end if;
  end loop;
end $$;
grant execute on function public.pan_nick_libre(text), public.pan_tienda(text) to anon;
grant execute on function public.pan_codigo_usar(text, text, text) to anon;
grant execute on function public.pan_codigo_crear(text) to service_role;

-- ---------- Fotos ----------
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('pan-fotos', 'pan-fotos', true, 512000, array['image/jpeg'])
on conflict (id) do nothing;

drop policy if exists "pan: fotos de la vendedora" on storage.objects;
drop policy if exists "pan: fotos de mi tienda" on storage.objects;
create policy "pan: fotos de mi tienda" on storage.objects
  for all to authenticated
  using (bucket_id = 'pan-fotos' and public.pan_maneja_carpeta(split_part(name, '/', 1)))
  with check (bucket_id = 'pan-fotos' and public.pan_maneja_carpeta(split_part(name, '/', 1)));

-- Cada quien maneja solo su carpeta perfiles/<su id>/
drop policy if exists "pan: mi foto de perfil" on storage.objects;
create policy "pan: mi foto de perfil" on storage.objects
  for all to authenticated
  using (bucket_id = 'pan-fotos' and name like 'perfiles/' || (select auth.uid())::text || '/%')
  with check (bucket_id = 'pan-fotos' and name like 'perfiles/' || (select auth.uid())::text || '/%');

-- ---------- Funciones de la version anterior ----------
drop function if exists public.pan_es_admin();
drop function if exists public.pan_exigir_admin();
drop function if exists public.pan_solicitar(jsonb, bigint);
drop function if exists public.pan_abonar(uuid, bigint);
drop function if exists public.pan_guardar_pan(uuid, text, int, int, int, boolean, text);

-- ---------- Tiempo real ----------
do $$
declare t text;
begin
  foreach t in array array['pan_panes', 'pan_pedidos', 'pan_perfiles'] loop
    if not exists (select 1 from pg_publication_tables
                    where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = t) then
      execute format('alter publication supabase_realtime add table public.%I', t);
    end if;
  end loop;
end $$;

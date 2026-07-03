-- Execute este arquivo no SQL Editor do Supabase.
-- Ele cria as tabelas do Portal do Doador com RLS ativo e controles
-- defensivos para dados pessoais e documentos privados.

create extension if not exists "pgcrypto";

create table if not exists public.donor_profiles (
  user_id uuid primary key references auth.users(id) on delete cascade,
  full_name text,
  phone text,
  document text,
  document_verified boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.donor_donations (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  amount numeric(12,2) not null check (amount >= 0),
  currency text not null default 'BRL',
  campaign text,
  payment_method text,
  status text not null default 'pending' check (status in ('pending', 'paid', 'failed')),
  donated_at timestamptz not null default now(),
  created_at timestamptz not null default now()
);

create table if not exists public.impact_reports (
  id uuid primary key default gen_random_uuid(),
  title text not null,
  summary text not null,
  is_published boolean not null default false,
  published_at timestamptz,
  created_at timestamptz not null default now()
);

create table if not exists public.donor_documents (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  title text not null,
  storage_bucket text not null default 'donor-documents',
  storage_path text,
  created_at timestamptz not null default now()
);

alter table public.donor_documents
  drop column if exists file_url;

create or replace function public.mask_donor_document(input_document text)
returns text
language plpgsql
immutable
as $$
declare
  digits text;
begin
  if input_document is null or btrim(input_document) = '' then
    return null;
  end if;

  digits := regexp_replace(input_document, '\D', '', 'g');

  if length(digits) = 11 then
    return repeat('*', 7) || right(digits, 4);
  elsif length(digits) = 14 then
    return repeat('*', 10) || right(digits, 4);
  end if;

  raise exception 'CPF/CNPJ invalido';
end;
$$;



update public.donor_profiles
set document = case
  when length(regexp_replace(document, '\D', '', 'g')) in (11, 14)
    then public.mask_donor_document(document)
  else null
end
where document is not null
  and document !~ '^\*{7}\d{4}$'
  and document !~ '^\*{10}\d{4}$';

do $$
begin
  if not exists (
    select 1 from pg_constraint where conname = 'donor_profiles_full_name_length'
  ) then
    alter table public.donor_profiles
      add constraint donor_profiles_full_name_length
      check (full_name is null or char_length(full_name) <= 120);
  end if;

  if not exists (
    select 1 from pg_constraint where conname = 'donor_profiles_phone_length'
  ) then
    alter table public.donor_profiles
      add constraint donor_profiles_phone_length
      check (phone is null or char_length(phone) <= 32);
  end if;

  if not exists (
    select 1 from pg_constraint where conname = 'donor_profiles_document_masked'
  ) then
    alter table public.donor_profiles
      add constraint donor_profiles_document_masked
      check (document is null or document ~ '^\*{7}\d{4}$' or document ~ '^\*{10}\d{4}$');
  end if;

  if not exists (
    select 1 from pg_constraint where conname = 'donor_documents_storage_path_safe'
  ) then
    alter table public.donor_documents
      add constraint donor_documents_storage_path_safe
      check (
        storage_path is null
        or (
          storage_path !~ '(^/|/\.\.?/|^\.\.?/|/\.\.?$)'
          and char_length(storage_path) <= 512
        )
      );
  end if;
end $$;

alter table public.donor_profiles enable row level security;
alter table public.donor_donations enable row level security;
alter table public.impact_reports enable row level security;
alter table public.donor_documents enable row level security;

drop policy if exists "donors can read own profile" on public.donor_profiles;
create policy "donors can read own profile"
on public.donor_profiles for select
to authenticated
using (auth.uid() = user_id);

drop policy if exists "donors can insert own profile" on public.donor_profiles;
create policy "donors can insert own profile"
on public.donor_profiles for insert
to authenticated
with check (auth.uid() = user_id);

drop policy if exists "donors can update own profile" on public.donor_profiles;
create policy "donors can update own profile"
on public.donor_profiles for update
to authenticated
using (auth.uid() = user_id)
with check (auth.uid() = user_id);

drop policy if exists "donors can read own donations" on public.donor_donations;
create policy "donors can read own donations"
on public.donor_donations for select
to authenticated
using (auth.uid() = user_id);

drop policy if exists "donors can read own documents" on public.donor_documents;
create policy "donors can read own documents"
on public.donor_documents for select
to authenticated
using (auth.uid() = user_id);

drop policy if exists "authenticated users can read published impact reports" on public.impact_reports;
create policy "authenticated users can read published impact reports"
on public.impact_reports for select
to authenticated
using (is_published = true);

insert into storage.buckets (id, name, public)
values ('donor-documents', 'donor-documents', false)
on conflict (id) do update set public = false;

drop policy if exists "donors can read own storage documents" on storage.objects;
create policy "donors can read own storage documents"
on storage.objects for select
to authenticated
using (
  bucket_id = 'donor-documents'
  and exists (
    select 1
    from public.donor_documents doc
    where doc.user_id = auth.uid()
      and doc.storage_bucket = storage.objects.bucket_id
      and doc.storage_path = storage.objects.name
  )
);

create or replace function public.create_donor_profile()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  insert into public.donor_profiles (user_id, full_name)
  values (new.id, left(coalesce(new.raw_user_meta_data->>'full_name', ''), 120))
  on conflict (user_id) do nothing;
  return new;
end;
$$;

drop trigger if exists create_donor_profile_after_signup on auth.users;
create trigger create_donor_profile_after_signup
after insert on auth.users
for each row execute function public.create_donor_profile();

-- =============================================================================
-- EXTENSÃO v2 — Portal do Doador AASIR
-- Execute no SQL Editor do Supabase APÓS o bloco original acima.
-- Todos os blocos são idempotentes: use add column if not exists,
-- create table if not exists, drop policy if exists antes de cada policy,
-- create or replace function para funções e triggers.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1. donor_profiles: novas colunas is_admin e endereco_completo
--    is_admin: controla acesso administrativo no banco (nunca confiar no JS).
--    endereco_completo: obrigatório para emissão de recibo fiscal.
-- -----------------------------------------------------------------------------
alter table public.donor_profiles
  add column if not exists is_admin boolean not null default false;

alter table public.donor_profiles
  add column if not exists endereco_completo text;

-- Reescrita do trigger protect_donor_profile para incluir proteção de is_admin.
-- O que muda em relação à versão original:
--   INSERT autenticado: força is_admin = false (doador não pode se auto-promover).
--   UPDATE autenticado: preserva old.is_admin (impede escalada de privilégio).
--   endereco_completo: propaga normalmente em new.* sem restrição adicional.
--   Toda a lógica original de máscara de CPF/CNPJ e document_verified é mantida.
create or replace function public.protect_donor_profile()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if TG_OP = 'INSERT' then
    new.created_at := coalesce(new.created_at, now());
    new.updated_at := now();

    if auth.role() = 'authenticated' then
      new.document_verified := false;
      new.is_admin := false;  -- doador não pode se auto-declarar admin no cadastro
    end if;

    if new.document is not null then
      new.document := public.mask_donor_document(new.document);
    end if;

    return new;
  end if;

  -- UPDATE: campos imutáveis ou controlados pelo banco
  new.user_id    := old.user_id;
  new.created_at := old.created_at;
  new.updated_at := now();

  if auth.role() = 'authenticated' then
    new.document_verified := old.document_verified;  -- doador não (des)verifica próprio doc
    new.is_admin          := old.is_admin;           -- doador não escala próprio privilégio
  end if;

  if new.document is not null and new.document is distinct from old.document then
    new.document := public.mask_donor_document(new.document);
  end if;

  if old.document_verified and new.document is distinct from old.document then
    raise exception 'Documento verificado nao pode ser alterado pelo portal';
  end if;

  -- endereco_completo: new.endereco_completo propaga livremente (sem restrição)

  return new;
end;
$$;
drop trigger if exists protect_donor_profile_before_write on public.donor_profiles;
create trigger protect_donor_profile_before_write
before insert or update on public.donor_profiles
for each row execute function public.protect_donor_profile();

-- -----------------------------------------------------------------------------
-- 2. donor_donations: coluna tipo_doacao
--    Valores aceitos: 'unica' ou 'recorrente'. Null permitido em registros antigos.
-- -----------------------------------------------------------------------------
alter table public.donor_donations
  add column if not exists tipo_doacao text
    check (tipo_doacao in ('unica', 'recorrente'));

-- Aliases de contrato em PT-BR.
-- Mantem as tabelas existentes e expoe os nomes esperados pelo plano.
-- security_invoker faz as views respeitarem o RLS das tabelas base.
create or replace view public.perfis
with (security_invoker = true)
as
select
  user_id,
  full_name,
  phone,
  document as cpf_cnpj,
  document_verified,
  is_admin,
  endereco_completo,
  created_at,
  updated_at
from public.donor_profiles;

create or replace view public.doacoes
with (security_invoker = true)
as
select
  id,
  user_id,
  amount,
  currency,
  campaign,
  payment_method,
  status,
  tipo_doacao,
  donated_at,
  created_at
from public.donor_donations;

grant select on public.perfis to authenticated;
grant select on public.doacoes to authenticated;

-- -----------------------------------------------------------------------------
-- 3. Tabela distribuicao_impacto
--    Armazena a distribuição percentual mensal do impacto da ONG.
--    mes_ano deve sempre ser o primeiro dia do mês (date_trunc('month', ...)).
--    A constraint distribuicao_soma_100 garante que as 4 fatias somem 100%.
-- -----------------------------------------------------------------------------
create table if not exists public.distribuicao_impacto (
  id                      uuid        primary key default gen_random_uuid(),
  mes_ano                 date        not null unique,
  porcentagem_acolhimento numeric(5,2) not null check (porcentagem_acolhimento >= 0),
  porcentagem_capacitacao numeric(5,2) not null check (porcentagem_capacitacao >= 0),
  porcentagem_comunidade  numeric(5,2) not null check (porcentagem_comunidade  >= 0),
  porcentagem_expansao    numeric(5,2) not null check (porcentagem_expansao    >= 0),
  atualizado_por          uuid        references auth.users(id),
  updated_at              timestamptz not null default now(),
  constraint distribuicao_mes_inicio check (extract(day from mes_ano) = 1),
  constraint distribuicao_soma_100 check (
    porcentagem_acolhimento + porcentagem_capacitacao +
    porcentagem_comunidade  + porcentagem_expansao = 100.00
  )
);

alter table public.distribuicao_impacto enable row level security;

-- Leitura restrita a usuários autenticados (percentuais são informação interna da ONG)
drop policy if exists "leitura publica de distribuicao_impacto" on public.distribuicao_impacto;
create policy "leitura autenticada de distribuicao_impacto"
on public.distribuicao_impacto for select
to authenticated
using (true);

-- Insert: somente admins (is_admin = true em donor_profiles)
drop policy if exists "admin pode inserir distribuicao_impacto" on public.distribuicao_impacto;
create policy "admin pode inserir distribuicao_impacto"
on public.distribuicao_impacto for insert
to authenticated
with check (
  exists (
    select 1 from public.donor_profiles
    where user_id = auth.uid()
      and is_admin = true
  )
);

-- Update: somente admins
drop policy if exists "admin pode atualizar distribuicao_impacto" on public.distribuicao_impacto;
create policy "admin pode atualizar distribuicao_impacto"
on public.distribuicao_impacto for update
to authenticated
using (
  exists (
    select 1 from public.donor_profiles
    where user_id = auth.uid()
      and is_admin = true
  )
)
with check (
  exists (
    select 1 from public.donor_profiles
    where user_id = auth.uid()
      and is_admin = true
  )
);

-- -----------------------------------------------------------------------------
-- 4. Tabela configuracoes_ong
--    Linha única (id sempre = 1) com dados institucionais usados no recibo fiscal.
--    assinatura_base64: imagem da assinatura do responsável em base64 (PNG/JPEG).
-- -----------------------------------------------------------------------------
create table if not exists public.configuracoes_ong (
  id               int  primary key default 1,
  razao_social     text not null,
  cnpj             text not null,
  endereco_ong     text not null,
  email_contato    text,
  assinatura_base64 text,
  constraint configuracoes_ong_single_row check (id = 1)
);

alter table public.configuracoes_ong enable row level security;

-- Leitura restrita: os dados da ONG (incl. assinatura_base64 e CNPJ) só devem
-- ficar disponíveis para quem de fato precisa gerar um recibo — doadores com
-- ao menos uma doação registrada — ou admins. Uma conta recém-criada sem
-- doações não consegue extrair a assinatura/CNPJ.
drop policy if exists "leitura publica de configuracoes_ong" on public.configuracoes_ong;
create policy "doadores e admins podem ler configuracoes_ong"
on public.configuracoes_ong for select
to authenticated
using (
  exists (
    select 1 from public.donor_donations
    where donor_donations.user_id = auth.uid()
  )
  or exists (
    select 1 from public.donor_profiles
    where user_id = auth.uid()
      and is_admin = true
  )
);

-- Update: somente admins (insert não é necessário — row única criada pelo seed abaixo)
drop policy if exists "admin pode atualizar configuracoes_ong" on public.configuracoes_ong;
create policy "admin pode atualizar configuracoes_ong"
on public.configuracoes_ong for update
to authenticated
using (
  exists (
    select 1 from public.donor_profiles
    where user_id = auth.uid()
      and is_admin = true
  )
)
with check (
  exists (
    select 1 from public.donor_profiles
    where user_id = auth.uid()
      and is_admin = true
  )
);

-- -----------------------------------------------------------------------------
-- 5. RPC obter_metricas_doadores_30_dias()
--    Retorna apenas contagens (bigint) — NUNCA valores monetários.
--    doadores_unicos:      doadores com pelo menos 1 doação 'unica' nos últimos 30 dias.
--    doadores_recorrentes: doadores com pelo menos 1 doação 'recorrente' nos últimos 30 dias.
--    security definer + search_path = public: executa com privilégios do owner,
--    sem expor dados de outros schemas.
-- -----------------------------------------------------------------------------
create or replace function public.obter_metricas_doadores_30_dias()
returns table(doadores_unicos bigint, doadores_recorrentes bigint)
language plpgsql
security definer
set search_path = public
as $$
begin
  return query
  select
    count(distinct user_id) filter (where coalesce(tipo_doacao, 'unica') = 'unica')        as doadores_unicos,
    count(distinct user_id) filter (where tipo_doacao = 'recorrente')                     as doadores_recorrentes
  from public.donor_donations
  where donated_at >= now() - interval '30 days'
    and status = 'paid';
end;
$$;

-- Revoga acesso público padrão e concede explicitamente apenas para anon e authenticated
revoke all on function public.obter_metricas_doadores_30_dias() from public;
grant execute on function public.obter_metricas_doadores_30_dias() to anon, authenticated;

-- -----------------------------------------------------------------------------
-- 6. Seed idempotente
--    Garante que o portal renderize sem erro mesmo sem dados reais cadastrados.
--    configuracoes_ong: placeholder da AASIR (administrador deve atualizar no painel).
--    distribuicao_impacto: mês corrente com distribuição igual (25% cada área).
-- -----------------------------------------------------------------------------

-- Dados institucionais placeholder — atualize pelo painel de admin após o deploy
insert into public.configuracoes_ong (id, razao_social, cnpj, endereco_ong)
values (
  1,
  'AASIR - Ajuda de Ser Irmao',
  'A DEFINIR',
  'A DEFINIR'
)
on conflict (id) do nothing;

-- Distribuição de impacto do mês corrente: 25/25/25/25 como placeholder
insert into public.distribuicao_impacto (
  mes_ano,
  porcentagem_acolhimento,
  porcentagem_capacitacao,
  porcentagem_comunidade,
  porcentagem_expansao
)
values (
  date_trunc('month', now())::date,
  25.00,
  25.00,
  25.00,
  25.00
)
on conflict (mes_ano) do nothing;

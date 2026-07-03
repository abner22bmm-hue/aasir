# Portal do Doador - Supabase

## 1. Configurar o cliente publico

Edite `assets/supabase-config.js` e substitua:

- `SUPABASE_URL_PLACEHOLDER` pela Project URL do Supabase.
- `SUPABASE_ANON_KEY_PLACEHOLDER` pela anon public key.

Nunca coloque a service role key no site. Ela da acesso administrativo e deve ficar apenas em ambiente de servidor ou no painel do Supabase.

Antes de publicar, rode:

```sh
node scripts/check-supabase-config.js
```

O deploy da Vercel tambem executa essa checagem por `vercel.json`. Se `assets/supabase-config.js` ainda tiver `PLACEHOLDER` ou qualquer referencia a `service_role`, o deploy deve falhar.

## 2. Criar tabelas, politicas e Storage privado

No Supabase, abra SQL Editor e execute `supabase/schema.sql`.

O arquivo:

- ativa RLS nas tabelas do portal;
- permite que cada doador leia somente o proprio perfil, doacoes e documentos;
- permite que doadores atualizem apenas o proprio perfil;
- mascara CPF/CNPJ antes de persistir;
- cria o bucket privado `donor-documents`;
- cria policy para que o Storage libere somente objetos vinculados ao doador em `donor_documents`.

Para publicar um documento, suba o arquivo no bucket privado `donor-documents` e grave em `donor_documents.storage_path` o caminho exato do objeto. Nao use URLs publicas permanentes para comprovantes.

## 3. Ativar protecoes de autenticacao

No painel do Supabase:

1. Abra Authentication > Providers > Email.
2. Ative Confirm email.
3. Configure senha forte, rate limit e CAPTCHA se o cadastro publico continuar ativo.
4. Configure o remetente SMTP se o projeto ja estiver em producao.

## 4. Liberar URLs de redirecionamento

Em Authentication > URL Configuration, adicione somente os dominios usados:

- `http://localhost:8087/portal-doador/`
- `http://localhost:8087/Login.html`
- `https://SEU-DOMINIO/portal-doador/`
- `https://SEU-DOMINIO/Login.html`

Troque `SEU-DOMINIO` pelo dominio final e remova dominios antigos que nao forem mais usados.

## 5. Headers de seguranca

O arquivo `vercel.json` versiona CSP, HSTS, `frame-ancestors`, `nosniff`, `Referrer-Policy` e `Permissions-Policy`.

Depois do deploy, valide:

```sh
curl -I https://SEU-DOMINIO/portal-doador/
```

## 6. Conta de teste

Depois que `assets/supabase-config.js` estiver configurado, abra:

`http://localhost:8087/Login.html`

Use a aba `Criar conta` para testar o fluxo com confirmacao por e-mail. Se quiser criar pelo painel, use Authentication > Users > Add user.

---

## 7. Extensao v2 — novas tabelas, colunas e RPC (schema.sql, bloco final)

O bloco de extensao v2 adicionado ao final de `supabase/schema.sql` e idempotente e pode ser executado no SQL Editor do Supabase mesmo com o schema original ja aplicado.

### 7.1 Novas colunas em tabelas existentes

**`public.donor_profiles`**

| Coluna | Tipo | Descricao |
|---|---|---|
| `is_admin` | `boolean not null default false` | Controle de acesso administrativo. Gerenciado SOMENTE pelo banco (nunca pelo cliente JS). |
| `endereco_completo` | `text` | Endereco do doador para emissao de recibo fiscal. |

**`public.donor_donations`**

| Coluna | Tipo | Descricao |
|---|---|---|
| `tipo_doacao` | `text` (`'unica'` ou `'recorrente'`) | Classifica a doacao. Null e permitido em registros anteriores. |

### 7.2 Ajuste no trigger `protect_donor_profile`

O trigger `protect_donor_profile_before_write` foi atualizado via `create or replace function`. As mudancas em relacao a versao original:

- **INSERT autenticado**: forcca `new.is_admin = false` (doador nao pode se auto-declarar admin).
- **UPDATE autenticado**: pina `new.is_admin := old.is_admin` (impede escalada de privilegio via update de perfil). O campo `endereco_completo` propaga normalmente sem restricao.
- Toda a logica original de mascara de CPF/CNPJ e bloqueio de `document_verified` e preservada integralmente.

Para promover um usuario a admin, execute diretamente no SQL Editor (como superuser):

```sql
update public.donor_profiles
set is_admin = true
where user_id = '<uuid-do-usuario>';
```

### 7.3 Views de compatibilidade `public.perfis` e `public.doacoes`

O schema mantem as tabelas reais `donor_profiles` e `donor_donations`, mas tambem cria as views `perfis` e `doacoes` para atender o contrato em PT-BR. As views usam `security_invoker = true`, entao respeitam o RLS das tabelas base. Em `perfis`, `document` e exposto como alias `cpf_cnpj`.

### 7.4 Nova tabela `public.distribuicao_impacto`

Armazena a distribuicao percentual mensal do impacto da ONG. O campo `mes_ano` deve ser sempre o primeiro dia do mes.

| Coluna | Tipo |
|---|---|
| `id` | `uuid pk default gen_random_uuid()` |
| `mes_ano` | `date not null unique` (primeiro dia do mes, enforçado por constraint) |
| `porcentagem_acolhimento` | `numeric(5,2) not null >= 0` |
| `porcentagem_capacitacao` | `numeric(5,2) not null >= 0` |
| `porcentagem_comunidade` | `numeric(5,2) not null >= 0` |
| `porcentagem_expansao` | `numeric(5,2) not null >= 0` |
| `atualizado_por` | `uuid references auth.users(id)` |
| `updated_at` | `timestamptz not null default now()` |

Constraints: `distribuicao_mes_inicio` (dia = 1) e `distribuicao_soma_100` (soma das 4 porcentagens = 100.00).

**RLS:**
- SELECT: publico (`anon` e `authenticated`).
- INSERT/UPDATE: somente usuarios com `is_admin = true` em `donor_profiles`.

### 7.5 Nova tabela `public.configuracoes_ong`

Linha unica (id sempre = 1) com dados institucionais usados no recibo fiscal. Nao permite mais de uma linha (constraint `configuracoes_ong_single_row`).

| Coluna | Tipo |
|---|---|
| `id` | `int pk default 1` |
| `razao_social` | `text not null` |
| `cnpj` | `text not null` |
| `endereco_ong` | `text not null` |
| `email_contato` | `text` |
| `assinatura_base64` | `text` (imagem PNG/JPEG do responsavel em base64) |

**RLS:**
- SELECT: somente usuarios autenticados. A assinatura em base64 nao fica exposta para `anon`.
- UPDATE: somente `is_admin = true`. Nao ha policy de INSERT (a linha unica e criada pelo seed abaixo).

Apos o deploy, atualize os dados reais via painel de admin ou diretamente no SQL Editor:

```sql
update public.configuracoes_ong
set razao_social   = 'AASIR - Ajuda de Ser Irmao',
    cnpj           = '00.000.000/0001-00',
    endereco_ong   = 'Rua Exemplo, 123 — Cidade/UF',
    email_contato  = 'contato@aasir.org.br'
where id = 1;
```

### 7.6 RPC `public.obter_metricas_doadores_30_dias()`

Funcao `security definer` que retorna apenas contagens (nunca valores monetarios).

```sql
select * from public.obter_metricas_doadores_30_dias();
-- doadores_unicos | doadores_recorrentes
```

| Coluna retornada | Tipo | Descricao |
|---|---|---|
| `doadores_unicos` | `bigint` | Doadores distintos com `tipo_doacao = 'unica'` nos ultimos 30 dias; registros antigos com `tipo_doacao` nulo contam como `unica` |
| `doadores_recorrentes` | `bigint` | Doadores distintos com `tipo_doacao = 'recorrente'` nos ultimos 30 dias |

Permissoes: `execute` concedido para `anon` e `authenticated`.

### 7.6 Seed idempotente

O bloco de seed cria:

1. Uma linha em `configuracoes_ong` (id = 1) com dados placeholder da AASIR.
2. Uma linha em `distribuicao_impacto` para o mes corrente com 25% em cada area.

Ambos usam `on conflict ... do nothing`, logo sao seguros para re-executar.

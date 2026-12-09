-- Only the migration owner records successful installs. The build reads those receipts.
CREATE TABLE public.open_kounter_schema_migrations (
  name text COLLATE "C" PRIMARY KEY CHECK (name <> ''),
  sha256 text COLLATE "C" NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
  applied_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP
);
COMMENT ON TABLE public.open_kounter_schema_migrations IS 'Open Kounter schema migrations v1';
ALTER TABLE public.open_kounter_schema_migrations ENABLE ROW LEVEL SECURITY;
REVOKE ALL PRIVILEGES ON TABLE public.open_kounter_schema_migrations FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON TABLE public.open_kounter_schema_migrations TO service_role;
CREATE POLICY open_kounter_schema_migrations_read ON public.open_kounter_schema_migrations
  FOR SELECT TO service_role USING (true);

-- Targets use UTF-16LE bytes. The fixed-size primary key also indexes long page URLs.
CREATE TABLE public.open_kounter_counters (
  target_bytes bytea NOT NULL CHECK (octet_length(target_bytes) BETWEEN 2 AND 4096 AND octet_length(target_bytes) % 2 = 0),
  key_hash bytea GENERATED ALWAYS AS (sha256(target_bytes)) STORED PRIMARY KEY,
  time bigint NOT NULL CHECK (time BETWEEN 0 AND 9007199254740991),
  created_at bigint NOT NULL CHECK (created_at BETWEEN 0 AND 9007199254740991),
  updated_at bigint NOT NULL CHECK (updated_at BETWEEN 0 AND 9007199254740991)
);

CREATE TABLE public.open_kounter_daily (
  -- The Gregorian calendar repeats every 400 years, including ISO year 0000.
  day text COLLATE "C" PRIMARY KEY CHECK (
    day ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
    AND make_date(left(day, 4)::integer + 400, substr(day, 6, 2)::integer, right(day, 2)::integer) IS NOT NULL
  ),
  site_pv bigint NOT NULL CHECK (site_pv BETWEEN 0 AND 9007199254740991),
  site_uv bigint NOT NULL CHECK (site_uv BETWEEN 0 AND 9007199254740991),
  page_views bigint NOT NULL CHECK (page_views BETWEEN 0 AND 9007199254740991)
);

CREATE TABLE public.open_kounter_system_config (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  admin_token text CHECK (admin_token IS NULL OR admin_token <> ''),
  allowed_domains jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(allowed_domains) = 'array'),
  initialized_at bigint NOT NULL DEFAULT 0 CHECK (initialized_at BETWEEN 0 AND 9007199254740991),
  updated_at bigint NOT NULL DEFAULT 0 CHECK (updated_at BETWEEN 0 AND 9007199254740991),
  version text NOT NULL DEFAULT '2.0' CHECK (version <> '')
);

CREATE TABLE public.open_kounter_oidc_identities (
  issuer text COLLATE "C" NOT NULL CHECK (issuer <> ''),
  sub text COLLATE "C" NOT NULL CHECK (sub <> ''),
  email text NOT NULL DEFAULT '',
  name text NOT NULL DEFAULT '',
  bound_at bigint NOT NULL CHECK (bound_at BETWEEN 0 AND 9007199254740991),
  PRIMARY KEY (issuer, sub)
);

CREATE TABLE public.open_kounter_passkey_users (
  user_id text COLLATE "C" PRIMARY KEY CHECK (user_id <> ''),
  username text COLLATE "C" NOT NULL UNIQUE CHECK (username <> ''),
  created_at bigint NOT NULL CHECK (created_at BETWEEN 0 AND 9007199254740991),
  updated_at bigint NOT NULL CHECK (updated_at BETWEEN 0 AND 9007199254740991)
);

CREATE TABLE public.open_kounter_passkey_credentials (
  credential_id text COLLATE "C" PRIMARY KEY CHECK (credential_id <> ''),
  user_id text COLLATE "C" NOT NULL REFERENCES public.open_kounter_passkey_users(user_id) ON DELETE CASCADE,
  webauthn_user_id text COLLATE "C" NOT NULL CHECK (webauthn_user_id <> ''),
  label text NOT NULL DEFAULT '' CHECK (char_length(label) <= 64),
  public_key text NOT NULL CHECK (public_key <> ''),
  public_key_format text NOT NULL DEFAULT 'cose' CHECK (public_key_format <> ''),
  counter bigint NOT NULL CHECK (counter BETWEEN 0 AND 9007199254740991),
  transports jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(transports) = 'array'),
  device_type text NOT NULL DEFAULT 'singleDevice' CHECK (device_type <> ''),
  backed_up boolean NOT NULL DEFAULT false,
  created_at bigint NOT NULL CHECK (created_at BETWEEN 0 AND 9007199254740991),
  last_used_at bigint CHECK (last_used_at IS NULL OR last_used_at BETWEEN 0 AND 9007199254740991)
);

CREATE INDEX open_kounter_passkey_credentials_user_idx
  ON public.open_kounter_passkey_credentials (user_id, created_at, credential_id);

CREATE TABLE public.open_kounter_ephemeral_tokens (
  kind text COLLATE "C" NOT NULL CHECK (kind IN ('passkey_challenge', 'passkey_management', 'oidc_state', 'oidc_session')),
  token_id text COLLATE "C" NOT NULL CHECK (token_id <> '' AND char_length(token_id) <= 256),
  payload jsonb CHECK (payload IS NULL OR jsonb_typeof(payload) = 'object'),
  created_at bigint NOT NULL CHECK (created_at BETWEEN 0 AND 9007199254740991),
  expires_at bigint NOT NULL CHECK (expires_at BETWEEN 0 AND 9007199254740991),
  consumed_at bigint CHECK (consumed_at IS NULL OR consumed_at BETWEEN 0 AND 9007199254740991),
  PRIMARY KEY (kind, token_id),
  CHECK ((consumed_at IS NULL AND payload IS NOT NULL) OR (consumed_at IS NOT NULL AND payload IS NULL))
);

CREATE INDEX open_kounter_ephemeral_expires_idx
  ON public.open_kounter_ephemeral_tokens (kind, expires_at, token_id);

CREATE TABLE public.open_kounter_migration (
  singleton boolean PRIMARY KEY CHECK (singleton),
  generation uuid NOT NULL
);

COMMENT ON TABLE public.open_kounter_counters IS 'Open Kounter counters v1';
COMMENT ON TABLE public.open_kounter_daily IS 'Open Kounter counters v1';
COMMENT ON TABLE public.open_kounter_system_config IS 'Open Kounter auth v1';
COMMENT ON TABLE public.open_kounter_oidc_identities IS 'Open Kounter auth v1';
COMMENT ON TABLE public.open_kounter_passkey_users IS 'Open Kounter auth v1';
COMMENT ON TABLE public.open_kounter_passkey_credentials IS 'Open Kounter auth v1';
COMMENT ON TABLE public.open_kounter_ephemeral_tokens IS 'Open Kounter auth v1';
COMMENT ON TABLE public.open_kounter_migration IS 'Open Kounter migration v1';

ALTER TABLE public.open_kounter_counters ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.open_kounter_daily ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.open_kounter_system_config ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.open_kounter_oidc_identities ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.open_kounter_passkey_users ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.open_kounter_passkey_credentials ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.open_kounter_ephemeral_tokens ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.open_kounter_migration ENABLE ROW LEVEL SECURITY;

-- Applications access these tables only through the server's transaction RPCs.
REVOKE ALL PRIVILEGES ON TABLE
  public.open_kounter_counters, public.open_kounter_daily, public.open_kounter_system_config,
  public.open_kounter_oidc_identities, public.open_kounter_passkey_users,
  public.open_kounter_passkey_credentials, public.open_kounter_ephemeral_tokens, public.open_kounter_migration
  FROM PUBLIC, anon, authenticated, service_role;

INSERT INTO public.open_kounter_system_config (singleton) VALUES (true);
INSERT INTO public.open_kounter_migration (singleton, generation) VALUES (true, gen_random_uuid());

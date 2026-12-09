CREATE FUNCTION public.open_kounter_migrate_v1(op text, payload jsonb)
  RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog, pg_temp
AS $rpc$
DECLARE
  snap jsonb;
  expected jsonb;
  summary jsonb;
  sys jsonb;
BEGIN
  IF jsonb_typeof(payload) IS DISTINCT FROM 'object' THEN
    RAISE EXCEPTION 'Invalid migration payload';
  END IF;

  IF op IN ('plan', 'export') THEN
    snap := public.open_kounter_migration_snapshot_v1();
    SELECT jsonb_build_object(
      'fingerprint', encode(sha256(uuid_send(m.generation) || sha256(convert_to(snap::text, 'UTF8'))), 'hex'),
      'counterCount', jsonb_array_length(snap->'records'),
      'dailyCount', (SELECT count(*) FROM jsonb_object_keys(snap->'daily')),
      'oidcCount', jsonb_array_length(snap->'oidcIdentities'),
      'passkeyCount', jsonb_array_length(snap->'passkeyCredentials'),
      'ephemeralCount', jsonb_array_length(snap->'ephemeralTokens'),
      'initialized', (snap->'system'->'token') IS DISTINCT FROM 'null'::jsonb
    ) INTO STRICT summary
    FROM public.open_kounter_migration m WHERE m.singleton;

    IF op = 'plan' THEN RETURN summary; END IF;
    RETURN jsonb_build_object('plan', summary, 'snapshot', snap);
  END IF;

  expected := jsonb_build_object(
    'records', payload->'records',
    'daily', payload->'daily',
    'system', payload->'system',
    'oidcIdentities', payload->'oidcIdentities',
    'passkeyUsers', payload->'passkeyUsers',
    'passkeyCredentials', payload->'passkeyCredentials',
    'ephemeralTokens', payload->'ephemeralTokens'
  );
  IF jsonb_typeof(expected->'records') IS DISTINCT FROM 'array'
     OR jsonb_typeof(expected->'daily') IS DISTINCT FROM 'object'
     OR jsonb_typeof(expected->'system') IS DISTINCT FROM 'object'
     OR jsonb_typeof(expected->'oidcIdentities') IS DISTINCT FROM 'array'
     OR jsonb_typeof(expected->'passkeyUsers') IS DISTINCT FROM 'array'
     OR jsonb_typeof(expected->'passkeyCredentials') IS DISTINCT FROM 'array'
     OR jsonb_typeof(expected->'ephemeralTokens') IS DISTINCT FROM 'array' THEN
    RAISE EXCEPTION 'Incomplete migration snapshot';
  END IF;

  IF op = 'verify' THEN
    snap := public.open_kounter_migration_snapshot_v1();
    RETURN jsonb_build_object(
      'verified', snap = expected,
      'counterCount', jsonb_array_length(snap->'records'),
      'dailyCount', (SELECT count(*) FROM jsonb_object_keys(snap->'daily')),
      'oidcCount', jsonb_array_length(snap->'oidcIdentities'),
      'passkeyCount', jsonb_array_length(snap->'passkeyCredentials'),
      'ephemeralCount', jsonb_array_length(snap->'ephemeralTokens'),
      'initialized', (snap->'system'->'token') IS DISTINCT FROM 'null'::jsonb
    );
  END IF;

  IF op IS DISTINCT FROM 'apply' THEN
    RAISE EXCEPTION 'Unknown migration operation';
  END IF;
  IF jsonb_typeof(payload->'expectedFingerprint') IS DISTINCT FROM 'string'
     OR payload->>'expectedFingerprint' !~ '^[0-9a-f]{64}$' THEN
    RAISE EXCEPTION 'Missing migration fingerprint';
  END IF;

  PERFORM pg_advisory_xact_lock('public.open_kounter_counters'::regclass::oid::bigint);
  summary := public.open_kounter_migrate_v1('plan', '{}');
  IF summary->>'fingerprint' <> payload->>'expectedFingerprint' THEN
    RAISE EXCEPTION 'Migration target changed';
  END IF;

  PERFORM public.open_kounter_counters_v1('replace', jsonb_build_object(
    'records', expected->'records', 'daily', expected->'daily'
  ));

  sys := expected->'system';
  INSERT INTO public.open_kounter_system_config (singleton, admin_token, allowed_domains, initialized_at, updated_at, version)
  VALUES (
    true,
    CASE WHEN jsonb_typeof(sys->'token') = 'string' THEN sys->>'token' ELSE NULL END,
    sys->'allowedDomains',
    public.open_kounter_uint_v1(sys->'initializedAt'),
    public.open_kounter_uint_v1(sys->'updatedAt'),
    coalesce(nullif(sys->>'version', ''), '2.0')
  )
  ON CONFLICT (singleton) DO UPDATE SET
    admin_token = EXCLUDED.admin_token,
    allowed_domains = EXCLUDED.allowed_domains,
    initialized_at = EXCLUDED.initialized_at,
    updated_at = EXCLUDED.updated_at,
    version = EXCLUDED.version;

  DELETE FROM public.open_kounter_oidc_identities;
  INSERT INTO public.open_kounter_oidc_identities (issuer, sub, email, name, bound_at)
  SELECT i->>'issuer', i->>'sub', coalesce(i->>'email', ''), coalesce(i->>'name', ''),
    public.open_kounter_uint_v1(i->'boundAt')
  FROM jsonb_array_elements(expected->'oidcIdentities') i;

  DELETE FROM public.open_kounter_passkey_credentials;
  DELETE FROM public.open_kounter_passkey_users;
  INSERT INTO public.open_kounter_passkey_users (user_id, username, created_at, updated_at)
  SELECT u->>'userId', u->>'username',
    public.open_kounter_uint_v1(u->'createdAt'), public.open_kounter_uint_v1(u->'updatedAt')
  FROM jsonb_array_elements(expected->'passkeyUsers') u;

  INSERT INTO public.open_kounter_passkey_credentials (
    credential_id, user_id, webauthn_user_id, label, public_key, public_key_format,
    counter, transports, device_type, backed_up, created_at, last_used_at
  )
  SELECT c->>'id', c->>'userId', c->>'webAuthnUserID', coalesce(c->>'label', ''),
    c->>'publicKey', coalesce(nullif(c->>'publicKeyFormat', ''), 'legacy'),
    public.open_kounter_uint_v1(c->'counter'), c->'transports',
    coalesce(nullif(c->>'deviceType', ''), 'singleDevice'), (c->>'backedUp')::boolean,
    public.open_kounter_uint_v1(c->'createdAt'),
    CASE WHEN c->'lastUsedAt' = 'null'::jsonb THEN NULL ELSE public.open_kounter_uint_v1(c->'lastUsedAt') END
  FROM jsonb_array_elements(expected->'passkeyCredentials') c;

  DELETE FROM public.open_kounter_ephemeral_tokens;
  INSERT INTO public.open_kounter_ephemeral_tokens (kind, token_id, payload, created_at, expires_at, consumed_at)
  SELECT e->>'kind', e->>'id',
    CASE WHEN e->'payload' = 'null'::jsonb THEN NULL ELSE e->'payload' END,
    public.open_kounter_uint_v1(e->'createdAt'), public.open_kounter_uint_v1(e->'expiresAt'),
    CASE WHEN e->'consumedAt' = 'null'::jsonb THEN NULL ELSE public.open_kounter_uint_v1(e->'consumedAt') END
  FROM jsonb_array_elements(expected->'ephemeralTokens') e;

  IF public.open_kounter_migration_snapshot_v1() <> expected THEN
    RAISE EXCEPTION 'Migration snapshot verification failed';
  END IF;

  UPDATE public.open_kounter_migration SET generation = gen_random_uuid() WHERE singleton;
  RETURN public.open_kounter_migrate_v1('plan', '{}');
END;
$rpc$;

COMMENT ON FUNCTION public.open_kounter_migrate_v1(text, jsonb) IS 'Open Kounter migration v1';
REVOKE ALL ON FUNCTION public.open_kounter_migrate_v1(text, jsonb) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.open_kounter_migrate_v1(text, jsonb) TO service_role;
-- Enable owner privileges only after restricting who can call this entry point.
ALTER FUNCTION public.open_kounter_migrate_v1(text, jsonb) SECURITY DEFINER;

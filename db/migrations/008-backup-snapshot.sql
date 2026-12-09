CREATE FUNCTION public.open_kounter_migration_snapshot_v1()
  RETURNS jsonb LANGUAGE sql STABLE SECURITY INVOKER SET search_path = pg_catalog, pg_temp
AS $snap$
  SELECT jsonb_build_object(
    'records', coalesce((
      SELECT jsonb_agg(jsonb_build_object(
        'key', encode(target_bytes, 'hex'), 'time', time, 'created_at', created_at, 'updated_at', updated_at
      ) ORDER BY encode(target_bytes, 'hex') COLLATE "C")
      FROM public.open_kounter_counters
    ), '[]'::jsonb),
    'daily', coalesce((
      SELECT jsonb_object_agg(day, jsonb_build_object('sitePv', site_pv, 'siteUv', site_uv, 'pageViews', page_views))
      FROM public.open_kounter_daily
    ), '{}'::jsonb),
    'system', (
      SELECT jsonb_build_object(
        'token', cfg.admin_token,
        'allowedDomains', coalesce(cfg.allowed_domains, '[]'::jsonb),
        'initializedAt', coalesce(cfg.initialized_at, 0),
        'updatedAt', coalesce(cfg.updated_at, 0),
        'version', coalesce(cfg.version, '2.0')
      )
      FROM (SELECT true) s
      LEFT JOIN public.open_kounter_system_config cfg ON cfg.singleton
    ),
    'oidcIdentities', coalesce((
      SELECT jsonb_agg(jsonb_build_object(
        'issuer', issuer, 'sub', sub, 'email', email, 'name', name, 'boundAt', bound_at
      ) ORDER BY issuer, sub)
      FROM public.open_kounter_oidc_identities
    ), '[]'::jsonb),
    'passkeyUsers', coalesce((
      SELECT jsonb_agg(jsonb_build_object(
        'userId', user_id, 'username', username, 'createdAt', created_at, 'updatedAt', updated_at
      ) ORDER BY user_id)
      FROM public.open_kounter_passkey_users
    ), '[]'::jsonb),
    'passkeyCredentials', coalesce((
      SELECT jsonb_agg(jsonb_build_object(
        'id', credential_id, 'userId', user_id, 'webAuthnUserID', webauthn_user_id, 'label', label,
        'publicKey', public_key, 'publicKeyFormat', public_key_format, 'counter', counter,
        'transports', transports, 'deviceType', device_type, 'backedUp', backed_up,
        'createdAt', created_at, 'lastUsedAt', last_used_at
      ) ORDER BY credential_id)
      FROM public.open_kounter_passkey_credentials
    ), '[]'::jsonb),
    'ephemeralTokens', coalesce((
      SELECT jsonb_agg(jsonb_build_object(
        'kind', kind, 'id', token_id, 'payload', payload,
        'createdAt', created_at, 'expiresAt', expires_at, 'consumedAt', consumed_at
      ) ORDER BY kind, token_id)
      FROM public.open_kounter_ephemeral_tokens
    ), '[]'::jsonb)
  );
$snap$;

COMMENT ON FUNCTION public.open_kounter_migration_snapshot_v1() IS 'Open Kounter migration v1';
REVOKE ALL ON FUNCTION public.open_kounter_migration_snapshot_v1() FROM PUBLIC, anon, authenticated, service_role;

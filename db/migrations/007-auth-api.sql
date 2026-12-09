CREATE FUNCTION public.open_kounter_auth_v1(op text, payload jsonb)
  RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog, pg_temp
AS $rpc$
DECLARE
  shared_lock CONSTANT bigint := 'public.open_kounter_counters'::regclass::oid::bigint;
  cfg public.open_kounter_system_config%ROWTYPE;
  stamp bigint;
  affected bigint;
  result jsonb;
BEGIN
  IF jsonb_typeof(payload) IS DISTINCT FROM 'object' THEN
    RAISE EXCEPTION 'Invalid auth payload';
  END IF;

  IF op = 'get_state' THEN
    SELECT * INTO cfg FROM public.open_kounter_system_config WHERE singleton;
    RETURN jsonb_build_object(
      'token', cfg.admin_token,
      'allowedDomains', coalesce(cfg.allowed_domains, '[]'::jsonb),
      'initializedAt', coalesce(cfg.initialized_at, 0),
      'updatedAt', coalesce(cfg.updated_at, 0),
      'version', coalesce(cfg.version, '2.0'),
      'oidcIdentities', coalesce((
        SELECT jsonb_agg(jsonb_build_object('issuer', issuer, 'sub', sub, 'email', email, 'name', name, 'boundAt', bound_at)
          ORDER BY bound_at DESC, issuer ASC, sub ASC)
        FROM public.open_kounter_oidc_identities
      ), '[]'::jsonb),
      'passkeyCount', (SELECT count(*) FROM public.open_kounter_passkey_credentials)
    );
  END IF;

  IF op = 'passkey_status' THEN
    IF jsonb_typeof(payload->'username') IS DISTINCT FROM 'string' OR payload->>'username' = '' THEN
      RAISE EXCEPTION 'Invalid passkey username';
    END IF;
    SELECT count(*) INTO affected
    FROM public.open_kounter_passkey_credentials c
    JOIN public.open_kounter_passkey_users u USING (user_id)
    WHERE u.username = payload->>'username';
    RETURN jsonb_build_object('enabled', affected > 0, 'count', affected);
  END IF;

  IF op = 'passkey_list' THEN
    IF jsonb_typeof(payload->'username') IS DISTINCT FROM 'string' OR payload->>'username' = '' THEN
      RAISE EXCEPTION 'Invalid passkey username';
    END IF;
    RETURN jsonb_build_object(
      'userId', (SELECT user_id FROM public.open_kounter_passkey_users WHERE username = payload->>'username'),
      'credentials', coalesce((
        SELECT jsonb_agg(jsonb_build_object(
          'id', c.credential_id, 'userId', c.user_id, 'webAuthnUserID', c.webauthn_user_id,
          'label', c.label, 'deviceType', c.device_type, 'backedUp', c.backed_up,
          'transports', c.transports, 'createdAt', c.created_at, 'lastUsedAt', c.last_used_at
        ) ORDER BY c.created_at ASC, c.credential_id ASC)
        FROM public.open_kounter_passkey_credentials c
        JOIN public.open_kounter_passkey_users u USING (user_id)
        WHERE u.username = payload->>'username'
      ), '[]'::jsonb)
    );
  END IF;

  IF op = 'passkey_get_credential' THEN
    IF jsonb_typeof(payload->'credentialId') IS DISTINCT FROM 'string' OR payload->>'credentialId' = '' THEN
      RAISE EXCEPTION 'Invalid credential ID';
    END IF;
    SELECT jsonb_build_object(
      'id', c.credential_id, 'userId', c.user_id, 'username', u.username, 'webAuthnUserID', c.webauthn_user_id,
      'label', c.label, 'publicKey', c.public_key, 'publicKeyFormat', c.public_key_format, 'counter', c.counter,
      'transports', c.transports, 'deviceType', c.device_type, 'backedUp', c.backed_up,
      'createdAt', c.created_at, 'lastUsedAt', c.last_used_at
    ) INTO result
    FROM public.open_kounter_passkey_credentials c
    JOIN public.open_kounter_passkey_users u USING (user_id)
    WHERE c.credential_id = payload->>'credentialId';
    RETURN coalesce(result, 'null'::jsonb);
  END IF;

  IF op = 'ephemeral_get' THEN
    stamp := public.open_kounter_uint_v1(payload->'now');
    SELECT t.payload INTO result
    FROM public.open_kounter_ephemeral_tokens AS t
    WHERE t.kind = open_kounter_auth_v1.payload->>'kind' AND t.token_id = open_kounter_auth_v1.payload->>'id'
      AND t.consumed_at IS NULL AND t.expires_at > stamp;
    RETURN coalesce(result, 'null'::jsonb);
  END IF;

  PERFORM pg_advisory_xact_lock_shared(shared_lock);

  IF op IN ('init_token', 'sync_admin_token', 'update_token', 'set_allowed_domains') THEN
    stamp := public.open_kounter_uint_v1(payload->'now');
    INSERT INTO public.open_kounter_system_config (singleton) VALUES (true) ON CONFLICT DO NOTHING;
    SELECT * INTO cfg FROM public.open_kounter_system_config WHERE singleton FOR UPDATE;

    IF op = 'init_token' THEN
      IF jsonb_typeof(payload->'token') IS DISTINCT FROM 'string' OR payload->>'token' = '' THEN RAISE EXCEPTION 'Invalid admin token'; END IF;
      IF cfg.admin_token IS NOT NULL THEN
        IF jsonb_typeof(payload->'envAdminToken') = 'string' AND payload->>'envAdminToken' <> '' AND cfg.admin_token <> payload->>'envAdminToken' THEN
          UPDATE public.open_kounter_system_config SET admin_token = payload->>'envAdminToken',
            initialized_at = CASE WHEN initialized_at > 0 THEN initialized_at ELSE stamp END, updated_at = stamp WHERE singleton;
          RETURN jsonb_build_object('status', 'synced');
        END IF;
        RETURN jsonb_build_object('status', 'already_initialized');
      END IF;
      UPDATE public.open_kounter_system_config SET admin_token = payload->>'token', initialized_at = stamp, updated_at = stamp WHERE singleton;
      RETURN jsonb_build_object('status', 'initialized');
    ELSIF op = 'sync_admin_token' THEN
      IF jsonb_typeof(payload->'token') IS DISTINCT FROM 'string' OR payload->>'token' = '' THEN RAISE EXCEPTION 'Invalid admin token'; END IF;
      UPDATE public.open_kounter_system_config SET admin_token = payload->>'token',
        initialized_at = CASE WHEN initialized_at > 0 THEN initialized_at ELSE stamp END, updated_at = stamp WHERE singleton;
      RETURN 'true'::jsonb;
    ELSIF op = 'update_token' THEN
      IF jsonb_typeof(payload->'newToken') IS DISTINCT FROM 'string' OR payload->>'newToken' = '' THEN RAISE EXCEPTION 'Invalid new token'; END IF;
      UPDATE public.open_kounter_system_config SET admin_token = payload->>'newToken',
        initialized_at = CASE WHEN initialized_at > 0 THEN initialized_at ELSE stamp END, updated_at = stamp WHERE singleton;
      RETURN 'true'::jsonb;
    END IF;
    IF jsonb_typeof(payload->'allowedDomains') IS DISTINCT FROM 'array' THEN RAISE EXCEPTION 'Invalid allowedDomains'; END IF;
    UPDATE public.open_kounter_system_config SET allowed_domains = payload->'allowedDomains', updated_at = stamp WHERE singleton;
    RETURN payload->'allowedDomains';
  END IF;

  IF op = 'bind_oidc' THEN
    stamp := public.open_kounter_uint_v1(payload->'now');
    IF jsonb_typeof(payload->'issuer') IS DISTINCT FROM 'string' OR payload->>'issuer' = ''
       OR jsonb_typeof(payload->'sub') IS DISTINCT FROM 'string' OR payload->>'sub' = '' THEN
      RAISE EXCEPTION 'Invalid OIDC identity';
    END IF;
    INSERT INTO public.open_kounter_oidc_identities (issuer, sub, email, name, bound_at)
    VALUES (payload->>'issuer', payload->>'sub', coalesce(payload->>'email', ''), coalesce(payload->>'name', ''), stamp)
    ON CONFLICT (issuer, sub) DO UPDATE SET email = EXCLUDED.email, name = EXCLUDED.name, bound_at = EXCLUDED.bound_at;
    INSERT INTO public.open_kounter_system_config (singleton, updated_at) VALUES (true, stamp)
    ON CONFLICT (singleton) DO UPDATE SET updated_at = EXCLUDED.updated_at;
    RETURN jsonb_build_object('issuer', payload->>'issuer', 'sub', payload->>'sub',
      'email', coalesce(payload->>'email', ''), 'name', coalesce(payload->>'name', ''), 'boundAt', stamp);
  END IF;

  IF op = 'unbind_oidc' THEN
    stamp := public.open_kounter_uint_v1(payload->'now');
    IF payload ? 'issuer' AND payload->'issuer' IS DISTINCT FROM 'null'::jsonb THEN
      IF jsonb_typeof(payload->'issuer') IS DISTINCT FROM 'string' OR payload->>'issuer' = ''
         OR jsonb_typeof(payload->'sub') IS DISTINCT FROM 'string' OR payload->>'sub' = '' THEN
        RAISE EXCEPTION 'Invalid OIDC identity filter';
      END IF;
      DELETE FROM public.open_kounter_oidc_identities WHERE issuer = payload->>'issuer' AND sub = payload->>'sub';
    ELSE
      DELETE FROM public.open_kounter_oidc_identities;
    END IF;
    GET DIAGNOSTICS affected = ROW_COUNT;
    INSERT INTO public.open_kounter_system_config (singleton, updated_at) VALUES (true, stamp)
    ON CONFLICT (singleton) DO UPDATE SET updated_at = EXCLUDED.updated_at;
    RETURN to_jsonb(affected);
  END IF;

  IF op IN ('passkey_register', 'passkey_commit_counter', 'passkey_rename', 'passkey_delete') THEN
    RETURN public.open_kounter_passkey_v1(op, payload);
  END IF;
  RETURN public.open_kounter_ephemeral_v1(op, payload);
END;
$rpc$;

COMMENT ON FUNCTION public.open_kounter_auth_v1(text, jsonb) IS 'Open Kounter auth v1';
REVOKE ALL ON FUNCTION public.open_kounter_auth_v1(text, jsonb) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.open_kounter_auth_v1(text, jsonb) TO service_role;
-- Enable owner privileges only after restricting who can call this entry point.
ALTER FUNCTION public.open_kounter_auth_v1(text, jsonb) SECURITY DEFINER;

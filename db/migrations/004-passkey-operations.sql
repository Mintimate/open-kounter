CREATE FUNCTION public.open_kounter_passkey_v1(op text, payload jsonb)
  RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog, pg_temp
AS $helper$
DECLARE
  cred jsonb;
  stamp bigint;
  existing_count bigint;
  cred_label text;
BEGIN
  IF op = 'passkey_register' THEN
    stamp := public.open_kounter_uint_v1(payload->'now');
    cred := payload->'credential';
    IF jsonb_typeof(payload->'userId') IS DISTINCT FROM 'string' OR payload->>'userId' = ''
       OR jsonb_typeof(payload->'username') IS DISTINCT FROM 'string' OR payload->>'username' = ''
       OR jsonb_typeof(cred) IS DISTINCT FROM 'object'
       OR jsonb_typeof(cred->'id') IS DISTINCT FROM 'string' OR cred->>'id' = ''
       OR jsonb_typeof(cred->'webAuthnUserID') IS DISTINCT FROM 'string' OR cred->>'webAuthnUserID' = ''
       OR jsonb_typeof(cred->'publicKey') IS DISTINCT FROM 'string' OR cred->>'publicKey' = '' THEN
      RAISE EXCEPTION 'Invalid passkey registration payload';
    END IF;

    INSERT INTO public.open_kounter_passkey_users (user_id, username, created_at, updated_at)
    VALUES (payload->>'userId', payload->>'username', stamp, stamp)
    ON CONFLICT (user_id) DO UPDATE SET username = EXCLUDED.username, updated_at = EXCLUDED.updated_at;

    PERFORM 1 FROM public.open_kounter_passkey_users WHERE user_id = payload->>'userId' FOR UPDATE;

    IF EXISTS (
      SELECT 1 FROM public.open_kounter_passkey_credentials
      WHERE credential_id = cred->>'id' AND user_id <> payload->>'userId'
    ) THEN
      RAISE EXCEPTION 'Credential already registered';
    END IF;

    SELECT count(*) INTO existing_count
    FROM public.open_kounter_passkey_credentials WHERE user_id = payload->>'userId';

    IF NOT EXISTS (
      SELECT 1 FROM public.open_kounter_passkey_credentials WHERE credential_id = cred->>'id'
    ) AND existing_count >= 20 THEN
      RAISE EXCEPTION 'Maximum Passkey limit reached';
    END IF;

    cred_label := coalesce(btrim(cred->>'label'), '');
    IF char_length(cred_label) > 64 THEN
      RAISE EXCEPTION 'Passkey label is too long';
    END IF;
    IF cred_label = '' THEN
      cred_label := 'Passkey ' || (existing_count + 1)::text;
    END IF;

    INSERT INTO public.open_kounter_passkey_credentials AS c (
      credential_id, user_id, webauthn_user_id, label, public_key, public_key_format,
      counter, transports, device_type, backed_up, created_at, last_used_at
    ) VALUES (
      cred->>'id', payload->>'userId', cred->>'webAuthnUserID', cred_label,
      cred->>'publicKey', coalesce(nullif(cred->>'publicKeyFormat', ''), 'cose'),
      public.open_kounter_uint_v1(cred->'counter'),
      CASE WHEN jsonb_typeof(cred->'transports') = 'array' THEN cred->'transports' ELSE '[]'::jsonb END,
      coalesce(nullif(cred->>'deviceType', ''), 'singleDevice'),
      coalesce((cred->>'backedUp')::boolean, false),
      stamp, NULL
    )
    ON CONFLICT (credential_id) DO UPDATE SET
      webauthn_user_id = EXCLUDED.webauthn_user_id,
      label = CASE WHEN coalesce(btrim(cred->>'label'), '') <> '' THEN EXCLUDED.label ELSE c.label END,
      public_key = EXCLUDED.public_key,
      public_key_format = EXCLUDED.public_key_format,
      counter = EXCLUDED.counter,
      transports = EXCLUDED.transports,
      device_type = EXCLUDED.device_type,
      backed_up = EXCLUDED.backed_up
    WHERE c.user_id = EXCLUDED.user_id;

    RETURN jsonb_build_object('credentialId', cred->>'id', 'label', cred_label);
  END IF;

  IF op = 'passkey_commit_counter' THEN
    stamp := public.open_kounter_uint_v1(payload->'now');
    existing_count := public.open_kounter_uint_v1(payload->'newCounter');
    UPDATE public.open_kounter_passkey_credentials
    SET counter = existing_count,
        public_key = payload->>'publicKey',
        public_key_format = coalesce(nullif(payload->>'publicKeyFormat', ''), 'cose'),
        device_type = coalesce(nullif(payload->>'deviceType', ''), device_type),
        backed_up = coalesce((payload->>'backedUp')::boolean, backed_up),
        last_used_at = stamp
    WHERE credential_id = payload->>'credentialId'
      AND user_id = payload->>'userId'
      AND (existing_count > counter OR (existing_count = 0 AND counter = 0));
    RETURN to_jsonb(FOUND);
  END IF;

  IF op = 'passkey_rename' THEN
    stamp := public.open_kounter_uint_v1(payload->'now');
    cred_label := coalesce(btrim(payload->>'label'), '');
    IF cred_label = '' OR char_length(cred_label) > 64 THEN
      RAISE EXCEPTION 'Invalid Passkey label';
    END IF;
    UPDATE public.open_kounter_passkey_credentials c
    SET label = cred_label
    FROM public.open_kounter_passkey_users u
    WHERE c.user_id = u.user_id AND u.username = payload->>'username'
      AND c.credential_id = payload->>'credentialId';
    IF NOT FOUND THEN RETURN 'false'::jsonb; END IF;
    UPDATE public.open_kounter_passkey_users SET updated_at = stamp WHERE username = payload->>'username';
    RETURN 'true'::jsonb;
  END IF;

  IF op = 'passkey_delete' THEN
    stamp := public.open_kounter_uint_v1(payload->'now');
    DELETE FROM public.open_kounter_passkey_credentials c
    USING public.open_kounter_passkey_users u
    WHERE c.user_id = u.user_id AND u.username = payload->>'username'
      AND c.credential_id = payload->>'credentialId';
    IF NOT FOUND THEN RETURN 'false'::jsonb; END IF;
    UPDATE public.open_kounter_passkey_users SET updated_at = stamp WHERE username = payload->>'username';
    RETURN 'true'::jsonb;
  END IF;

  RAISE EXCEPTION 'Unknown passkey operation';
END;
$helper$;

COMMENT ON FUNCTION public.open_kounter_passkey_v1(text, jsonb) IS 'Open Kounter auth v1';
REVOKE ALL ON FUNCTION public.open_kounter_passkey_v1(text, jsonb) FROM PUBLIC, anon, authenticated, service_role;

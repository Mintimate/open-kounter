CREATE FUNCTION public.open_kounter_ephemeral_v1(op text, payload jsonb)
  RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog, pg_temp
AS $helper$
DECLARE
  stamp bigint;
  expired_before bigint;
  page_size integer;
  result jsonb;
BEGIN
  IF op = 'ephemeral_put' THEN
    IF jsonb_typeof(payload->'kind') IS DISTINCT FROM 'string'
       OR jsonb_typeof(payload->'id') IS DISTINCT FROM 'string' OR payload->>'id' = ''
       OR jsonb_typeof(payload->'data') IS DISTINCT FROM 'object' THEN
      RAISE EXCEPTION 'Invalid ephemeral token';
    END IF;
    INSERT INTO public.open_kounter_ephemeral_tokens (kind, token_id, payload, created_at, expires_at, consumed_at)
    VALUES (
      payload->>'kind', payload->>'id', payload->'data',
      public.open_kounter_uint_v1(payload->'createdAt'),
      public.open_kounter_uint_v1(payload->'expiresAt'), NULL
    )
    ON CONFLICT (kind, token_id) DO NOTHING;
    RETURN to_jsonb(FOUND);
  END IF;

  IF op = 'ephemeral_consume' THEN
    stamp := public.open_kounter_uint_v1(payload->'now');
    WITH claimed AS (
      SELECT t.payload FROM public.open_kounter_ephemeral_tokens AS t
      WHERE t.kind = open_kounter_ephemeral_v1.payload->>'kind' AND t.token_id = open_kounter_ephemeral_v1.payload->>'id'
        AND t.consumed_at IS NULL AND t.expires_at > stamp
      FOR UPDATE
    ), mark AS (
      UPDATE public.open_kounter_ephemeral_tokens AS t
      SET consumed_at = stamp, payload = NULL
      WHERE t.kind = open_kounter_ephemeral_v1.payload->>'kind' AND t.token_id = open_kounter_ephemeral_v1.payload->>'id'
        AND EXISTS (SELECT 1 FROM claimed)
    )
    SELECT coalesce((SELECT c.payload FROM claimed c), 'null'::jsonb) INTO result;
    RETURN result;
  END IF;

  IF op = 'ephemeral_cancel' THEN
    DELETE FROM public.open_kounter_ephemeral_tokens
    WHERE kind = open_kounter_ephemeral_v1.payload->>'kind' AND token_id = open_kounter_ephemeral_v1.payload->>'id' AND consumed_at IS NULL;
    RETURN 'true'::jsonb;
  END IF;

  IF op = 'cleanup_challenges' THEN
    expired_before := public.open_kounter_uint_v1(payload->'expiredBefore');
    stamp := CASE WHEN payload ? 'now' THEN public.open_kounter_uint_v1(payload->'now') ELSE expired_before + 60000 END;
    page_size := public.open_kounter_uint_v1(coalesce(payload->'limit', '100'::jsonb));
    IF page_size NOT BETWEEN 1 AND 100 THEN RAISE EXCEPTION 'Invalid cleanup batch limit'; END IF;
    WITH batch AS MATERIALIZED (
      SELECT token_id, expires_at FROM public.open_kounter_ephemeral_tokens
      WHERE kind = 'passkey_challenge' AND consumed_at IS NULL
      ORDER BY expires_at ASC, token_id ASC LIMIT page_size FOR UPDATE
    ), removed AS (
      DELETE FROM public.open_kounter_ephemeral_tokens t USING batch b
      WHERE t.kind = 'passkey_challenge' AND t.token_id = b.token_id AND b.expires_at <= expired_before
      RETURNING t.token_id
    )
    SELECT jsonb_build_object(
      'scanned', (SELECT count(*) FROM batch),
      'deleted', (SELECT count(*) FROM removed),
      'skipped', (SELECT count(*) FROM batch) - (SELECT count(*) FROM removed),
      'failed', 0,
      'hasMore', EXISTS (
        SELECT 1 FROM public.open_kounter_ephemeral_tokens t
        WHERE t.kind = 'passkey_challenge' AND t.consumed_at IS NULL AND t.expires_at <= expired_before
          AND NOT EXISTS (SELECT 1 FROM removed r WHERE r.token_id = t.token_id)
      )
    ) INTO result;
    INSERT INTO public.open_kounter_system_config (singleton, last_challenge_cleanup)
    VALUES (true, result || jsonb_build_object('at', stamp, 'source', CASE WHEN payload->>'source' = 'scheduled' THEN 'scheduled' ELSE 'manual' END))
    ON CONFLICT (singleton) DO UPDATE SET last_challenge_cleanup = EXCLUDED.last_challenge_cleanup;
    RETURN result;
  END IF;

  RAISE EXCEPTION 'Unknown auth operation';
END;
$helper$;

COMMENT ON FUNCTION public.open_kounter_ephemeral_v1(text, jsonb) IS 'Open Kounter auth v1';
REVOKE ALL ON FUNCTION public.open_kounter_ephemeral_v1(text, jsonb) FROM PUBLIC, anon, authenticated, service_role;

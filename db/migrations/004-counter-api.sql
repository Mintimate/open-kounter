CREATE FUNCTION public.open_kounter_key_v1(value jsonb)
  RETURNS bytea LANGUAGE plpgsql IMMUTABLE SET search_path = pg_catalog, pg_temp
AS $key$
DECLARE
  hex text := value #>> '{}';
BEGIN
  -- One code unit is four hex digits. The second expression matches JS trim whitespace.
  IF jsonb_typeof(value) IS DISTINCT FROM 'string' OR length(hex) NOT BETWEEN 4 AND 8192
     OR length(hex) % 4 <> 0 OR hex !~ '^[0-9a-f]+$'
     OR hex ~ '^(0900|0a00|0b00|0c00|0d00|2000|a000|8016|0[0-9a]20|2820|2920|2f20|5f20|0030|fffe)+$' THEN
    RAISE EXCEPTION 'Invalid counter target';
  END IF;
  RETURN decode(hex, 'hex');
END;
$key$;

COMMENT ON FUNCTION public.open_kounter_key_v1(jsonb) IS 'Open Kounter counters v1';
REVOKE ALL ON FUNCTION public.open_kounter_key_v1(jsonb) FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION public.open_kounter_uint_v1(value jsonb)
  RETURNS bigint LANGUAGE plpgsql IMMUTABLE SET search_path = pg_catalog, pg_temp
AS $uint$
DECLARE
  n numeric;
BEGIN
  IF jsonb_typeof(value) IS DISTINCT FROM 'number' THEN
    RAISE EXCEPTION 'Invalid counter value';
  END IF;
  n := (value #>> '{}')::numeric;
  IF n <> trunc(n) OR n NOT BETWEEN 0 AND 9007199254740991 THEN
    RAISE EXCEPTION 'Invalid counter value';
  END IF;
  RETURN n::bigint;
END;
$uint$;

COMMENT ON FUNCTION public.open_kounter_uint_v1(jsonb) IS 'Open Kounter counters v1';
REVOKE ALL ON FUNCTION public.open_kounter_uint_v1(jsonb) FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION public.open_kounter_counters_v1(op text, payload jsonb)
  RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog, pg_temp
AS $rpc$
DECLARE
  counter_lock CONSTANT bigint := 'public.open_kounter_counters'::regclass::oid::bigint;
  target bytea;
  targets bytea[];
  stamp bigint;
  current_record public.open_kounter_counters%ROWTYPE;
  affected bigint;
  result jsonb;
BEGIN
  IF jsonb_typeof(payload) IS DISTINCT FROM 'object' THEN
    RAISE EXCEPTION 'Invalid counter payload';
  END IF;

  IF op IN ('get', 'set') THEN
    target := public.open_kounter_key_v1(payload->'key');
    IF op = 'get' THEN
      SELECT * INTO current_record FROM public.open_kounter_counters
      WHERE key_hash = sha256(target) AND target_bytes = target;
      IF NOT FOUND THEN RETURN 'null'::jsonb; END IF;
    ELSE
      stamp := public.open_kounter_uint_v1(payload->'now');
      PERFORM pg_advisory_xact_lock_shared(counter_lock);
      INSERT INTO public.open_kounter_counters AS c (target_bytes, time, created_at, updated_at)
      VALUES (target, public.open_kounter_uint_v1(payload->'value'), stamp, stamp)
      ON CONFLICT (key_hash) DO UPDATE SET time = EXCLUDED.time,
        created_at = coalesce(nullif(c.created_at, 0), EXCLUDED.created_at), updated_at = EXCLUDED.updated_at
        WHERE c.target_bytes = EXCLUDED.target_bytes
      RETURNING * INTO current_record;
      IF NOT FOUND THEN RAISE EXCEPTION 'counter key digest collision'; END IF;
    END IF;
    RETURN jsonb_build_object('key', encode(current_record.target_bytes, 'hex'), 'time', current_record.time,
      'created_at', current_record.created_at, 'updated_at', current_record.updated_at);
  END IF;

  IF op IN ('inc', 'delete') THEN
    IF jsonb_typeof(payload->'keys') IS DISTINCT FROM 'array' OR jsonb_array_length(payload->'keys') > 100 THEN
      RAISE EXCEPTION 'Invalid counter batch';
    END IF;
    IF jsonb_array_length(payload->'keys') = 0 THEN
      RETURN CASE WHEN op = 'inc' THEN '[]'::jsonb ELSE '0'::jsonb END;
    END IF;
    SELECT array_agg(public.open_kounter_key_v1(item) ORDER BY pos) INTO targets
    FROM jsonb_array_elements(payload->'keys') WITH ORDINALITY AS batch(item, pos);
    PERFORM pg_advisory_xact_lock_shared(counter_lock);
    IF op = 'inc' THEN
      RETURN to_jsonb(public.open_kounter_inc_v1(targets, public.open_kounter_uint_v1(payload->'now')));
    END IF;
    WITH locked AS MATERIALIZED (
      SELECT c.key_hash FROM (SELECT DISTINCT k FROM unnest(targets) AS items(k)) batch
      JOIN public.open_kounter_counters c ON c.key_hash = sha256(batch.k) AND c.target_bytes = batch.k
      ORDER BY c.key_hash FOR UPDATE OF c
    )
    DELETE FROM public.open_kounter_counters c USING locked WHERE c.key_hash = locked.key_hash;
    GET DIAGNOSTICS affected = ROW_COUNT;
    RETURN to_jsonb(affected);
  END IF;

  IF op = 'snapshot' THEN
    -- The two subqueries share an MVCC snapshot, even while writes are in flight.
    SELECT jsonb_build_object('records', coalesce((SELECT jsonb_agg(r) FROM (
      SELECT encode(target_bytes, 'hex') AS key, time, created_at, updated_at FROM public.open_kounter_counters
    ) r), '[]'::jsonb), 'daily', coalesce((SELECT jsonb_object_agg(day, jsonb_build_object(
      'sitePv', site_pv, 'siteUv', site_uv, 'pageViews', page_views)) FROM public.open_kounter_daily), '{}'::jsonb))
    INTO result;
    RETURN result;
  END IF;

  IF op = 'replace' THEN
    IF jsonb_typeof(payload->'records') IS DISTINCT FROM 'array'
       OR jsonb_typeof(payload->'daily') IS DISTINCT FROM 'object'
       OR (payload ? 'onlyIfEmpty' AND jsonb_typeof(payload->'onlyIfEmpty') <> 'boolean') THEN
      RAISE EXCEPTION 'Invalid counter snapshot';
    END IF;
    IF (SELECT count(*) FROM jsonb_object_keys(payload->'daily')) > 30 THEN
      RAISE EXCEPTION 'Invalid number of daily buckets';
    END IF;
    PERFORM pg_advisory_xact_lock(counter_lock);
    IF (payload->>'onlyIfEmpty')::boolean AND
      (EXISTS (SELECT FROM public.open_kounter_counters) OR EXISTS (SELECT FROM public.open_kounter_daily)) THEN
      RAISE EXCEPTION 'PostgreSQL counter storage is not empty';
    END IF;
    INSERT INTO public.open_kounter_counters AS c (target_bytes, time, created_at, updated_at)
    SELECT public.open_kounter_key_v1(r->'key'), public.open_kounter_uint_v1(r->'time'),
      public.open_kounter_uint_v1(r->'created_at'), public.open_kounter_uint_v1(r->'updated_at')
    FROM jsonb_array_elements(payload->'records') r
    ON CONFLICT (key_hash) DO UPDATE SET time = EXCLUDED.time,
      created_at = EXCLUDED.created_at, updated_at = EXCLUDED.updated_at
      WHERE c.target_bytes = EXCLUDED.target_bytes;
    GET DIAGNOSTICS affected = ROW_COUNT;
    IF affected <> jsonb_array_length(payload->'records') THEN RAISE EXCEPTION 'counter key digest collision'; END IF;

    INSERT INTO public.open_kounter_daily (day, site_pv, site_uv, page_views)
    SELECT key, public.open_kounter_uint_v1(value->'sitePv'), public.open_kounter_uint_v1(value->'siteUv'),
      public.open_kounter_uint_v1(value->'pageViews') FROM jsonb_each(payload->'daily')
    ON CONFLICT (day) DO UPDATE SET site_pv = EXCLUDED.site_pv, site_uv = EXCLUDED.site_uv, page_views = EXCLUDED.page_views;
    -- Drop obsolete rows only after every input row passed validation.
    DELETE FROM public.open_kounter_counters WHERE key_hash NOT IN (
      SELECT sha256(decode(r->>'key', 'hex')) FROM jsonb_array_elements(payload->'records') r
    );
    DELETE FROM public.open_kounter_daily WHERE NOT ((payload->'daily') ? day);
    RETURN to_jsonb(affected);
  END IF;
  RAISE EXCEPTION 'Unknown counter operation';
END;
$rpc$;

COMMENT ON FUNCTION public.open_kounter_counters_v1(text, jsonb) IS 'Open Kounter counters v1';
REVOKE ALL ON FUNCTION public.open_kounter_counters_v1(text, jsonb) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.open_kounter_counters_v1(text, jsonb) TO service_role;
-- Enable owner privileges only after restricting who can call this entry point.
ALTER FUNCTION public.open_kounter_counters_v1(text, jsonb) SECURITY DEFINER;

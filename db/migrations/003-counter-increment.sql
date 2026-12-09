CREATE FUNCTION public.open_kounter_inc_v1(targets bytea[], now_ms bigint)
  RETURNS bigint[]
  LANGUAGE plpgsql
  SECURITY INVOKER
  SET search_path = pg_catalog, pg_temp
AS $function$
DECLARE
  pv_key CONSTANT bytea := decode('73006900740065002d0070007600', 'hex'); -- site-pv, UTF-16LE
  uv_key CONSTANT bytea := decode('73006900740065002d0075007600', 'hex'); -- site-uv, UTF-16LE
  bucket_day text;
  pv_delta bigint;
  uv_delta bigint;
  page_delta bigint;
  results bigint[];
BEGIN
  IF targets IS NULL OR cardinality(targets) > 100 OR now_ms IS NULL THEN
    RAISE EXCEPTION 'invalid increment batch';
  END IF;
  IF cardinality(targets) = 0 THEN
    RETURN ARRAY[]::bigint[];
  END IF;
  IF array_ndims(targets) <> 1 OR EXISTS (
    SELECT 1 FROM unnest(targets) AS input(key)
    WHERE key IS NULL OR octet_length(key) NOT BETWEEN 2 AND 4096 OR octet_length(key) % 2 <> 0
  ) THEN
    RAISE EXCEPTION 'invalid UTF-16LE target';
  END IF;

  -- Apply each distinct key once, acquiring counter locks in a consistent order.
  WITH input AS (
    SELECT key, position,
           row_number() OVER (PARTITION BY key ORDER BY position) AS occurrence
    FROM unnest(targets) WITH ORDINALITY AS target(key, position)
  ), increments AS (
    SELECT key, count(*) AS delta FROM input GROUP BY key
  ), saved AS (
    INSERT INTO public.open_kounter_counters AS existing (target_bytes, time, created_at, updated_at)
    SELECT key, delta, now_ms, now_ms FROM increments ORDER BY sha256(key), key
    ON CONFLICT (key_hash) DO UPDATE
      SET time = existing.time + EXCLUDED.time,
          created_at = coalesce(nullif(existing.created_at, 0), EXCLUDED.created_at),
          updated_at = EXCLUDED.updated_at
      WHERE existing.target_bytes = EXCLUDED.target_bytes
    RETURNING existing.target_bytes AS key, existing.time
  )
  SELECT array_agg(saved.time - increments.delta + input.occurrence ORDER BY input.position),
         count(*) FILTER (WHERE input.key = pv_key),
         count(*) FILTER (WHERE input.key = uv_key),
         count(*) FILTER (WHERE input.key NOT IN (pv_key, uv_key))
  INTO results, pv_delta, uv_delta, page_delta
  FROM input JOIN increments USING (key) LEFT JOIN saved USING (key);

  IF array_position(results, NULL::bigint) IS NOT NULL THEN
    RAISE EXCEPTION 'counter key digest collision';
  END IF;

  -- Open Kounter uses a fixed UTC+8 day boundary, including historical dates.
  bucket_day := to_char(
    (DATE '1970-01-01' + floor((now_ms::numeric + 28800000) / 86400000)::integer)::timestamp,
    'YYYY-MM-DD'
  );
  UPDATE public.open_kounter_daily
  SET site_pv = site_pv + pv_delta, site_uv = site_uv + uv_delta, page_views = page_views + page_delta
  WHERE day = bucket_day;

  IF NOT FOUND THEN
    -- Only creation/pruning of days needs serialization across different dates.
    PERFORM pg_advisory_xact_lock('public.open_kounter_daily'::regclass::oid::bigint);
    INSERT INTO public.open_kounter_daily AS existing (day, site_pv, site_uv, page_views)
    VALUES (bucket_day, pv_delta, uv_delta, page_delta)
    ON CONFLICT (day) DO UPDATE
      SET site_pv = existing.site_pv + EXCLUDED.site_pv,
          site_uv = existing.site_uv + EXCLUDED.site_uv,
          page_views = existing.page_views + EXCLUDED.page_views;
    DELETE FROM public.open_kounter_daily WHERE day IN (
      SELECT day FROM public.open_kounter_daily ORDER BY day DESC OFFSET 30
    );
  END IF;
  RETURN results;
END;
$function$;

COMMENT ON FUNCTION public.open_kounter_inc_v1(bytea[], bigint) IS 'Open Kounter counters v1';
REVOKE ALL ON FUNCTION public.open_kounter_inc_v1(bytea[], bigint) FROM PUBLIC, anon, authenticated, service_role;

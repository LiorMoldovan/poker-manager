-- ============================================================================
-- Migration 158: Allow admins to edit start time (proposed_time) on existing polls
--
-- Adds `update_poll_date_times(p_poll_id, p_date_times)` RPC so EditPollModal
-- can update `game_poll_dates.proposed_time` for one or more dates of an active
-- poll ('open', 'expanded', 'confirmed'). Kept as a separate RPC rather than
-- adding a 9th parameter to `update_game_poll_meta` to avoid overload ambiguity.
-- ============================================================================

CREATE OR REPLACE FUNCTION public.update_poll_date_times(
  p_poll_id uuid,
  p_date_times jsonb
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  v_poll game_polls%ROWTYPE;
BEGIN
  SELECT * INTO v_poll FROM game_polls WHERE id = p_poll_id;
  IF v_poll.id IS NULL THEN
    RAISE EXCEPTION 'invalid_poll';
  END IF;

  IF NOT is_schedule_admin(v_poll.group_id) THEN
    RAISE EXCEPTION 'not_admin';
  END IF;

  IF v_poll.status NOT IN ('open', 'expanded', 'confirmed') THEN
    RAISE EXCEPTION 'poll_not_active';
  END IF;

  IF p_date_times IS NULL OR jsonb_typeof(p_date_times) <> 'object' THEN
    RETURN;
  END IF;

  UPDATE game_poll_dates d
     SET proposed_time = NULLIF(trim(p_date_times->>d.id::text), '')::TIME
   WHERE d.poll_id = p_poll_id
     AND p_date_times ? d.id::text;
END;
$function$;

GRANT EXECUTE ON FUNCTION public.update_poll_date_times(uuid, jsonb)
  TO authenticated;

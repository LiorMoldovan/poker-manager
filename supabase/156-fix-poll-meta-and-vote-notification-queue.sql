-- ============================================================================
-- Migration 156: Fix poll meta update ambiguity and vote notification queue collisions
--
-- 1. Fix fn_promote_waitlist_for_date overload collision:
--    Migration 144 added `fn_promote_waitlist_for_date(UUID)`.
--    Migration 155 added `fn_promote_waitlist_for_date(UUID, UUID DEFAULT NULL)`
--    AND re-created `fn_promote_waitlist_for_date(UUID)`.
--    Because the 2nd argument on the 2-arg function has a default value, a
--    1-argument positional call in Postgres (e.g. from update_game_poll_meta,
--    update_poll_target, or fn_sweep_expand_polls) matched both signatures,
--    raising:
--    "ERROR: 42725: function fn_promote_waitlist_for_date(uuid) is not unique".
--    This caused update_game_poll_meta to crash whenever called by admins (e.g.
--    changing poll target from 7 to 8).
--    Dropping the 1-arg overload leaves the 2-arg function with DEFAULT NULL as
--    the single canonical function for both 1-arg and 2-arg calls.
--
-- 2. Drop obsolete 7-arg overload of update_game_poll_meta:
--    Leaves the 8-arg version (with DEFAULT NULL on the last 2 args) as canonical.
--
-- 3. Fix notification_jobs unique index collision for vote_change:
--    `idx_notification_jobs_active_uniq` was UNIQUE on `(poll_id, kind)`
--    WHERE `status IN ('pending', 'running')`.
--    Whenever a user voted on multiple dates in a poll (or two users voted
--    within seconds of each other), the second vote hit the unique constraint.
--    If the first job was 'running', the second vote was silently dropped.
--    If 'pending', the first vote's payload was overwritten.
--    Fix: scope `idx_notification_jobs_active_uniq` strictly to poll-wide
--    lifecycle kinds ('creation','expanded','confirmed','cancellation','target_filled').
--    For 'vote_change', deduplicate only on (poll_id, date_id, player_id) while pending.
-- ============================================================================

-- ── 1. Drop ambiguous 1-arg overload ───────────────────────────────────────────
DROP FUNCTION IF EXISTS public.fn_promote_waitlist_for_date(uuid);

-- ── 2. Drop obsolete 7-arg update_game_poll_meta ──────────────────────────────
DROP FUNCTION IF EXISTS public.update_game_poll_meta(uuid, integer, integer, text, text, boolean, integer);

-- ── 3. Rebuild notification_jobs active unique index ──────────────────────────
DROP INDEX IF EXISTS public.idx_notification_jobs_active_uniq;

CREATE UNIQUE INDEX idx_notification_jobs_active_uniq
  ON public.notification_jobs (poll_id, kind)
  WHERE (status IN ('pending', 'running') AND kind IN (
    'creation', 'expanded', 'confirmed', 'cancellation', 'target_filled'
  ));

CREATE UNIQUE INDEX IF NOT EXISTS idx_notification_jobs_vote_change_pending
  ON public.notification_jobs (poll_id, (payload->>'date_id'), (payload->>'player_id'))
  WHERE (kind = 'vote_change' AND status = 'pending');

-- ── 4. Update enqueue_notification with granular vote_change support ──────────
CREATE OR REPLACE FUNCTION public.enqueue_notification(
  p_kind text,
  p_group_id uuid,
  p_poll_id uuid DEFAULT NULL::uuid,
  p_payload jsonb DEFAULT '{}'::jsonb
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  v_id UUID;
  v_date_id TEXT;
  v_player_id TEXT;
BEGIN
  IF p_kind NOT IN (
    'creation','expanded','confirmed','cancellation','target_filled',
    'vote_change','reminder',
    'reminder_no_vote','reminder_maybe',
    'trivia_report_filed','trivia_report_resolved',
    'training_report_filed','training_report_resolved','training_milestone',
    'date_excluded','waitlist_promoted',
    'roster_change','forecast_mismatch'
  ) THEN
    RAISE EXCEPTION 'invalid_kind: %', p_kind;
  END IF;

  IF p_group_id IS NULL THEN
    RAISE EXCEPTION 'missing_group_id';
  END IF;

  -- 1. For vote_change: deduplicate only on the exact (poll_id, date_id, player_id) while pending.
  -- Different dates or different players will never collide and will always enqueue cleanly.
  IF p_kind = 'vote_change' THEN
    v_date_id := p_payload->>'date_id';
    v_player_id := p_payload->>'player_id';

    BEGIN
      INSERT INTO notification_jobs (group_id, poll_id, kind, status, payload, run_after)
      VALUES (p_group_id, p_poll_id, p_kind, 'pending', p_payload, fn_next_delivery_slot())
      RETURNING id INTO v_id;
    EXCEPTION WHEN unique_violation THEN
      UPDATE notification_jobs
         SET payload = p_payload,
             run_after = fn_next_delivery_slot()
       WHERE poll_id = p_poll_id
         AND kind = 'vote_change'
         AND status = 'pending'
         AND payload->>'date_id' = v_date_id
         AND payload->>'player_id' = v_player_id
      RETURNING id INTO v_id;

      IF v_id IS NULL THEN
        INSERT INTO notification_jobs (group_id, poll_id, kind, status, payload, run_after)
        VALUES (p_group_id, p_poll_id, p_kind, 'pending', p_payload, fn_next_delivery_slot())
        RETURNING id INTO v_id;
      END IF;
    END;

    RETURN v_id;
  END IF;

  -- 2. Lifecycle & other kinds: deduplicate per (poll_id, kind) while pending/running
  BEGIN
    INSERT INTO notification_jobs (group_id, poll_id, kind, status, payload, run_after)
    VALUES (p_group_id, p_poll_id, p_kind, 'pending', p_payload, fn_next_delivery_slot())
    RETURNING id INTO v_id;
  EXCEPTION WHEN unique_violation THEN
    UPDATE notification_jobs
       SET payload = p_payload
     WHERE poll_id = p_poll_id
       AND kind    = p_kind
       AND status  = 'pending'
    RETURNING id INTO v_id;

    IF v_id IS NULL THEN
      SELECT id INTO v_id
        FROM notification_jobs
       WHERE poll_id = p_poll_id
         AND kind = p_kind
         AND status IN ('pending','running')
       LIMIT 1;
    END IF;
  END;

  RETURN v_id;
END;
$function$;

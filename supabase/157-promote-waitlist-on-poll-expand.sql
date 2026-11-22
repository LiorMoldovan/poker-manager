-- ============================================================================
-- Migration 157: Promote waitlisted players automatically when poll expands
--
-- Why Dan Mann stayed on waitlist when Segal (last permanent) voted:
--   1. At 14:36:44.487 UTC, Segal voted 'yes' on Thursday 26/11 (7th yes out of 8).
--      Inside the INSERT trigger on game_poll_votes, `expanded_at` on the poll
--      was still NULL (expansion happens via `fn_expand_poll_internal` after the
--      vote). While `expanded_at IS NULL`, `fn_promote_waitlist_for_date` reserves
--      seats for any permanent player without a vote row on that specific date
--      (Philip had only voted on Saturday 28/11 and left Thursday 26/11 blank),
--      so 7 yes + 1 unvoted permanent on 26/11 = 8 >= 8 -> kept Dan on waitlist.
--   2. Half a second later (14:36:45.031 UTC), `fn_expand_poll_internal` saw that
--      all 9 permanent players had voted on the poll, and set `expanded_at = now()`,
--      `status = 'expanded'`. That released unvoted permanent holds (`v_holds_active`
--      became FALSE) — but `fn_expand_poll_internal` never called
--      `fn_promote_waitlist_for_date`!
--
-- Fixes:
--   1. `fn_expand_poll_internal`: immediately after stamping `expanded_at = now()`,
--      promote waitlisted players across enabled dates (ordered by highest yes count,
--      preferred count, earliest date). If a promotion immediately confirms the poll,
--      preempt the redundant 'expanded' notification job so the group only gets the
--      'confirmed' announcement.
--   2. `fn_sweep_expand_polls`: include `p.expanded_at IS NOT NULL` in the waitlist
--      promotion sweep so any open seat on an expanded poll promotes waitlisted players.
--   3. `fn_promote_waitlist_for_date`: only enqueue 'roster_change' when the poll was
--      ALREADY 'confirmed' prior to the promotion (and not firing a first-time
--      'target_filled'), avoiding duplicate group broadcasts alongside 'confirmed'.
-- ============================================================================

-- ── 1. Update fn_promote_waitlist_for_date ───────────────────────────────────
CREATE OR REPLACE FUNCTION public.fn_promote_waitlist_for_date(
  p_date_id uuid,
  p_replaced_player_id uuid DEFAULT NULL::uuid
)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  v_poll                 game_polls%ROWTYPE;
  v_was_confirmed        BOOLEAN;
  v_had_target_filled    BOOLEAN;
  v_proposed_date        DATE;
  v_proposed_time        TEXT;
  v_location             TEXT;
  v_disabled_at          TIMESTAMPTZ;
  v_yes_count            INT;
  v_hold_count           INT;
  v_unvoted_perm_count   INT;
  v_holds_active         BOOLEAN;
  v_promoted_cnt         INT := 0;
  v_cand                 RECORD;
  v_dow_he               TEXT;
  v_date_str             TEXT;
  v_when_str             TEXT;
  v_loc_str              TEXT;
  v_push_title           TEXT;
  v_push_body            TEXT;
  v_email_subj           TEXT;
  v_email_body           TEXT;
  v_reason_line          TEXT;
  v_link                 TEXT;
  v_dropped_player_name  TEXT;
  v_pf                   RECORD;
  v_pf_player_ids        JSONB;
BEGIN
  IF p_date_id IS NULL THEN
    RETURN 0;
  END IF;

  PERFORM 1 FROM game_poll_dates WHERE id = p_date_id FOR UPDATE;

  SELECT p.* INTO v_poll
    FROM game_polls p
    JOIN game_poll_dates d ON d.poll_id = p.id
   WHERE d.id = p_date_id;

  IF v_poll.id IS NULL THEN
    RETURN 0;
  END IF;

  SELECT proposed_date, proposed_time, location, disabled_at
    INTO v_proposed_date, v_proposed_time, v_location, v_disabled_at
    FROM game_poll_dates
   WHERE id = p_date_id;

  IF v_disabled_at IS NOT NULL THEN
    RETURN 0;
  END IF;

  IF v_poll.status NOT IN ('open', 'expanded', 'confirmed')
     OR v_poll.voting_locked_at IS NOT NULL
     OR v_poll.confirmed_game_id IS NOT NULL THEN
    RETURN 0;
  END IF;

  IF v_poll.confirmed_date_id IS NOT NULL
     AND p_date_id <> v_poll.confirmed_date_id
     AND EXISTS (
       SELECT 1 FROM game_poll_dates
        WHERE id = v_poll.confirmed_date_id AND disabled_at IS NULL
     ) THEN
    RETURN 0;
  END IF;

  IF p_replaced_player_id IS NOT NULL THEN
    SELECT name INTO v_dropped_player_name FROM players WHERE id = p_replaced_player_id;
  END IF;

  FOR v_cand IN
    SELECT v.id, v.player_id, pl.name AS player_name, pl.type AS player_type
      FROM game_poll_votes v
      JOIN players pl ON pl.id = v.player_id
     WHERE v.date_id = p_date_id
       AND v.response = 'waitlist'
     ORDER BY v.voted_at ASC, v.id ASC
  LOOP
    SELECT * INTO v_poll FROM game_polls WHERE id = v_poll.id;
    v_was_confirmed     := (v_poll.status = 'confirmed');
    v_had_target_filled := (v_poll.target_filled_notifications_sent_at IS NOT NULL);

    IF v_poll.status NOT IN ('open', 'expanded', 'confirmed')
       OR v_poll.voting_locked_at IS NOT NULL
       OR v_poll.confirmed_game_id IS NOT NULL THEN
      EXIT;
    END IF;

    IF v_poll.confirmed_date_id IS NOT NULL
       AND p_date_id <> v_poll.confirmed_date_id
       AND EXISTS (
         SELECT 1 FROM game_poll_dates
          WHERE id = v_poll.confirmed_date_id AND disabled_at IS NULL
       ) THEN
      EXIT;
    END IF;

    SELECT count(*) INTO v_yes_count
      FROM game_poll_votes
     WHERE date_id = p_date_id AND response = 'yes';

    IF v_yes_count >= v_poll.target_player_count THEN
      EXIT;
    END IF;

    IF v_cand.player_type <> 'permanent' THEN
      v_holds_active := (v_poll.expanded_at IS NULL AND now() < v_poll.created_at
                        + make_interval(hours => v_poll.expansion_delay_hours + v_poll.maybe_hold_hours));
      IF v_holds_active THEN
        SELECT count(*) INTO v_hold_count
          FROM game_poll_votes gpv
          JOIN players pl ON pl.id = gpv.player_id
         WHERE gpv.date_id = p_date_id
           AND gpv.response = 'maybe'
           AND pl.type = 'permanent';

        SELECT count(*) INTO v_unvoted_perm_count
          FROM players pl
         WHERE pl.group_id = v_poll.group_id
           AND pl.type = 'permanent'
           AND NOT EXISTS (
             SELECT 1 FROM game_poll_votes gpv
              WHERE gpv.date_id = p_date_id
                AND gpv.player_id = pl.id
           );

        IF v_yes_count + v_hold_count + v_unvoted_perm_count >= v_poll.target_player_count THEN
          EXIT;
        END IF;
      END IF;
    END IF;

    UPDATE game_poll_votes
       SET response = 'yes',
           voted_at = now()
     WHERE id = v_cand.id;

    v_promoted_cnt := v_promoted_cnt + 1;

    v_dow_he := CASE extract(dow FROM v_proposed_date)::int
      WHEN 0 THEN 'יום ראשון'
      WHEN 1 THEN 'יום שני'
      WHEN 2 THEN 'יום שלישי'
      WHEN 3 THEN 'יום רביעי'
      WHEN 4 THEN 'יום חמישי'
      WHEN 5 THEN 'יום שישי'
      WHEN 6 THEN 'יום שבת'
      ELSE ''
    END;

    v_date_str := to_char(v_proposed_date, 'DD/MM');
    v_when_str := v_date_str || ' (' || v_dow_he || ')';
    IF v_proposed_time IS NOT NULL AND length(trim(v_proposed_time)) > 0 THEN
      v_when_str := v_when_str || ' ב-' || substring(v_proposed_time FROM 1 FOR 5);
    END IF;

    v_loc_str := COALESCE(v_location, v_poll.default_location);

    v_push_title := '🎉 נכנסת למשחק מהמתנה!';
    v_push_body := 'התפנה מקום ב-' || v_when_str || ' — שובצת אוטומטית בהרכב!';

    v_reason_line := CASE
      WHEN p_replaced_player_id IS NOT NULL THEN 'שחקן ביטל את הגעתו והתפנה מקום ב-' || v_when_str || '.'
      ELSE 'התפנה מקום בהרכב המשחק ב-' || v_when_str || '.'
    END;

    v_email_subj := '🎉 התפנה מקום — נכנסת למשחק הפוקר!';
    v_email_body := v_reason_line || E'\n'
      || 'מכיוון שהיית ראשון ברשימת ההמתנה, שובצת אוטומטית בהרכב המשחק!' || E'\n\n'
      || CASE WHEN v_loc_str IS NOT NULL AND length(trim(v_loc_str)) > 0
              THEN '📍 מיקום: ' || v_loc_str || E'\n' ELSE '' END
      || 'אם חל שינוי בתוכניות שלך, אנא עדכן בהקדם בהצבעה כדי לפנות מקום לבא בתור.' || E'\n\n'
      || '👉 לצפייה ועדכון בהצבעה: https://poker-manager-blond.vercel.app/p/' || COALESCE(v_poll.share_slug, v_poll.id::text);

    v_link := '/schedule?pollId=' || v_poll.id::text;

    PERFORM enqueue_notification(
      'waitlist_promoted',
      v_poll.group_id,
      NULL,
      jsonb_build_object(
        'poll_id',                v_poll.id,
        'date_id',                p_date_id,
        'player_id',              v_cand.player_id,
        'recipient_player_id',    v_cand.player_id,
        'recipient_player_name',  v_cand.player_name,
        'recipient_player_names', jsonb_build_array(v_cand.player_name),
        'url',                    v_link,
        'push_title',             v_push_title,
        'push_body',              v_push_body,
        'email_subject',          v_email_subj,
        'email_body',             v_email_body
      )
    );

    -- Only broadcast 'roster_change' if the poll was ALREADY confirmed before this
    -- promotion (and isn't firing a first-time 'target_filled'). When an open/expanded
    -- poll reaches target_player_count via waitlist promotion, `auto_close_poll_on_vote`
    -- already enqueues 'confirmed' with the full roster.
    IF v_was_confirmed AND (
         p_replaced_player_id IS NOT NULL
         OR v_had_target_filled
         OR (v_yes_count + 1 < v_poll.target_player_count)
       ) THEN
      PERFORM enqueue_notification(
        'roster_change',
        v_poll.group_id,
        v_poll.id,
        jsonb_build_object(
          'date_id',              p_date_id,
          'promoted_player_id',   v_cand.player_id,
          'promoted_player_name', v_cand.player_name,
          'dropped_player_id',    p_replaced_player_id,
          'dropped_player_name',  v_dropped_player_name
        )
      );
    END IF;

    SELECT * INTO v_pf
      FROM pending_forecasts
     WHERE group_id = v_poll.group_id
       AND linked_game_id IS NULL
     ORDER BY created_at DESC
     LIMIT 1;

    IF v_pf.id IS NOT NULL THEN
      v_pf_player_ids := to_jsonb(v_pf.player_ids);
      IF (p_replaced_player_id IS NOT NULL AND (p_replaced_player_id::text = ANY(SELECT jsonb_array_elements_text(v_pf_player_ids))))
         OR NOT (v_cand.player_id::text = ANY(SELECT jsonb_array_elements_text(v_pf_player_ids))) THEN
        PERFORM enqueue_notification(
          'forecast_mismatch',
          v_poll.group_id,
          v_poll.id,
          jsonb_build_object(
            'date_id',              p_date_id,
            'promoted_player_id',   v_cand.player_id,
            'promoted_player_name', v_cand.player_name,
            'dropped_player_id',    p_replaced_player_id,
            'dropped_player_name',  v_dropped_player_name,
            'forecast_id',          v_pf.id
          )
        );
      END IF;
    END IF;

  END LOOP;

  RETURN v_promoted_cnt;
END;
$function$;

-- ── 2. Update fn_expand_poll_internal to promote waitlist on expansion ─────────
CREATE OR REPLACE FUNCTION public.fn_expand_poll_internal(p_poll_id uuid)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  v_poll         game_polls%ROWTYPE;
  v_d            RECORD;
  v_after_status TEXT;
BEGIN
  UPDATE game_polls gp
     SET expanded_at = now(),
         status = CASE WHEN status = 'open' THEN 'expanded' ELSE status END
   WHERE gp.id = p_poll_id
     AND gp.expanded_at IS NULL
     AND gp.status IN ('open', 'confirmed')
     AND (
       now() - gp.created_at >= make_interval(hours => gp.expansion_delay_hours)
       OR (
         EXISTS (
           SELECT 1
             FROM players pl
             JOIN group_members gm ON gm.player_id = pl.id
            WHERE pl.group_id = gp.group_id
              AND pl.type = 'permanent'
         )
         AND NOT EXISTS (
           SELECT 1
             FROM players pl
             JOIN group_members gm ON gm.player_id = pl.id
            WHERE pl.group_id = gp.group_id
              AND pl.type = 'permanent'
              AND NOT EXISTS (
                SELECT 1
                  FROM game_poll_votes v
                  JOIN game_poll_dates d2 ON d2.id = v.date_id
                 WHERE d2.poll_id = gp.id
                   AND v.player_id = pl.id
              )
         )
       )
     )
     AND EXISTS (
       SELECT 1
         FROM game_poll_dates d
        WHERE d.poll_id = gp.id
          AND d.disabled_at IS NULL
          AND (
            gp.confirmed_date_id IS NULL
            OR d.id = gp.confirmed_date_id
            OR NOT EXISTS (
              SELECT 1 FROM game_poll_dates pd
               WHERE pd.id = gp.confirmed_date_id
                 AND pd.disabled_at IS NULL
            )
          )
          AND gp.target_player_count
              - (SELECT count(*) FROM game_poll_votes v
                  WHERE v.date_id = d.id AND v.response = 'yes')
              - CASE WHEN now() < gp.created_at
                                  + make_interval(hours => gp.expansion_delay_hours + gp.maybe_hold_hours)
                     THEN (SELECT count(*) FROM game_poll_votes v
                            JOIN players pl ON pl.id = v.player_id
                            WHERE v.date_id = d.id
                              AND v.response = 'maybe'
                              AND pl.type = 'permanent')
                     ELSE 0
                END
              > 0
     );

  -- When a poll expands to guests (`expanded_at` transitions from NULL to now()),
  -- permanent seat holds for unvoted permanents release immediately. Promote any
  -- guests who were waiting on the waitlist during the permanents-only window.
  IF FOUND THEN
    SELECT * INTO v_poll FROM game_polls WHERE id = p_poll_id;

    IF v_poll.confirmed_date_id IS NOT NULL THEN
      PERFORM fn_promote_waitlist_for_date(v_poll.confirmed_date_id);
    ELSE
      FOR v_d IN
        SELECT d.id
          FROM game_poll_dates d
          LEFT JOIN game_poll_votes v ON v.date_id = d.id AND v.response = 'yes'
         WHERE d.poll_id = p_poll_id
           AND d.disabled_at IS NULL
         GROUP BY d.id, d.proposed_date
         ORDER BY count(v.id) DESC,
                  count(v.id) FILTER (WHERE v.is_preferred) DESC,
                  d.proposed_date ASC
      LOOP
        PERFORM fn_promote_waitlist_for_date(v_d.id);
      END LOOP;
    END IF;

    -- If promoting waitlisted players immediately confirmed the poll, suppress the
    -- 'expanded' notification job so the group only gets the 'confirmed' broadcast.
    SELECT status INTO v_after_status FROM game_polls WHERE id = p_poll_id;
    IF v_after_status = 'confirmed' THEN
      UPDATE notification_jobs
         SET status       = 'done',
             completed_at = now(),
             last_error   = 'preempted_by_immediate_waitlist_confirm'
       WHERE poll_id = p_poll_id
         AND kind    = 'expanded'
         AND status IN ('pending', 'running');

      UPDATE game_polls
         SET expanded_notifications_sent_at = COALESCE(expanded_notifications_sent_at, now())
       WHERE id = p_poll_id;
    END IF;
  END IF;
END;
$function$;

-- ── 3. Update fn_sweep_expand_polls ──────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.fn_sweep_expand_polls()
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  v_tz   CONSTANT text := 'Asia/Jerusalem';
  v_hour int;
  v_p    RECORD;
  v_d    RECORD;
BEGIN
  v_hour := extract(hour from (now() AT TIME ZONE v_tz))::int;
  IF v_hour < 8 OR v_hour >= 23 THEN
    RETURN;
  END IF;

  FOR v_p IN
    SELECT id FROM game_polls
     WHERE expanded_at IS NULL
       AND status IN ('open', 'confirmed')
       AND confirmed_game_id IS NULL
  LOOP
    PERFORM fn_expand_poll_internal(v_p.id);
  END LOOP;

  -- Also promote waitlisted players on polls that are already expanded OR whose
  -- permanent 'maybe' hold window has elapsed.
  FOR v_d IN
    SELECT d.id, d.proposed_date
      FROM game_polls p
      JOIN game_poll_dates d ON d.poll_id = p.id
      LEFT JOIN game_poll_votes v ON v.date_id = d.id AND v.response = 'yes'
     WHERE p.status IN ('open', 'expanded', 'confirmed')
       AND p.confirmed_game_id IS NULL
       AND p.voting_locked_at IS NULL
       AND d.disabled_at IS NULL
       AND (p.confirmed_date_id IS NULL OR d.id = p.confirmed_date_id)
       AND EXISTS (
         SELECT 1 FROM game_poll_votes w
          WHERE w.date_id = d.id AND w.response = 'waitlist'
       )
       AND (
         p.expanded_at IS NOT NULL
         OR now() >= p.created_at + make_interval(hours => p.expansion_delay_hours + p.maybe_hold_hours)
       )
     GROUP BY d.id, d.proposed_date
     ORDER BY count(v.id) DESC,
              count(v.id) FILTER (WHERE v.is_preferred) DESC,
              d.proposed_date ASC
  LOOP
    PERFORM fn_promote_waitlist_for_date(v_d.id);
  END LOOP;
END;
$function$;

-- ── 4. Update update_game_poll_meta & update_poll_target to evaluate expansion ─
-- If a poll closed at target=7 while `expanded_at` was still NULL (because 7/7
-- left 0 open seats), and the admin later raises target to 8 after all permanent
-- players have already voted, calling `fn_expand_poll_internal(p_poll_id)` stamps
-- `expanded_at` first so waitlisted guests are promoted immediately on Save.
CREATE OR REPLACE FUNCTION public.update_game_poll_meta(
  p_poll_id uuid,
  p_target integer,
  p_expansion_delay integer,
  p_note text,
  p_default_location text,
  p_allow_maybe boolean,
  p_maybe_hold_hours integer DEFAULT NULL::integer,
  p_reminder_evening_time text DEFAULT NULL::text
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  v_poll         game_polls%ROWTYPE;
  v_winning_date UUID;
  v_yes_cnt      INT;
  v_d            RECORD;
BEGIN
  SELECT * INTO v_poll FROM game_polls WHERE id = p_poll_id;
  IF v_poll.id IS NULL THEN
    RAISE EXCEPTION 'invalid_poll';
  END IF;

  IF NOT is_schedule_admin(v_poll.group_id) THEN
    RAISE EXCEPTION 'not_admin';
  END IF;

  IF p_target IS NULL OR p_target < 2 THEN
    RAISE EXCEPTION 'invalid_target';
  END IF;

  IF p_expansion_delay IS NULL OR p_expansion_delay < 0 THEN
    RAISE EXCEPTION 'invalid_delay';
  END IF;

  IF p_maybe_hold_hours IS NOT NULL AND p_maybe_hold_hours < 0 THEN
    RAISE EXCEPTION 'invalid_delay';
  END IF;

  -- Suppress generic trigger noise for routine metadata edits
  PERFORM set_config('app.suppress_poll_notifications', 'true', true);

  UPDATE game_polls
     SET target_player_count   = p_target,
         expansion_delay_hours = p_expansion_delay,
         maybe_hold_hours      = COALESCE(p_maybe_hold_hours, maybe_hold_hours),
         note                  = NULLIF(p_note, ''),
         default_location      = NULLIF(p_default_location, ''),
         allow_maybe           = COALESCE(p_allow_maybe, allow_maybe),
         reminder_evening_time = COALESCE(NULLIF(p_reminder_evening_time, ''), reminder_evening_time)
   WHERE id = p_poll_id
     AND status IN ('open', 'expanded', 'confirmed');

  -- Re-evaluate expansion in case raising target opened a seat after all permanents voted
  PERFORM fn_expand_poll_internal(p_poll_id);

  -- Promote waitlisted players if target increased or hold window shortened
  IF v_poll.confirmed_date_id IS NOT NULL THEN
    PERFORM fn_promote_waitlist_for_date(v_poll.confirmed_date_id);
  ELSE
    FOR v_d IN
      SELECT d.id
        FROM game_poll_dates d
        LEFT JOIN game_poll_votes v ON v.date_id = d.id AND v.response = 'yes'
       WHERE d.poll_id = p_poll_id
         AND d.disabled_at IS NULL
       GROUP BY d.id, d.proposed_date
       ORDER BY count(v.id) DESC,
                count(v.id) FILTER (WHERE v.is_preferred) DESC,
                d.proposed_date ASC
    LOOP
      PERFORM fn_promote_waitlist_for_date(v_d.id);
    END LOOP;
  END IF;

  -- Case A: Poll was open/expanded — check if any enabled date now meets the new target
  IF v_poll.status IN ('open', 'expanded') THEN
    SELECT v.date_id, count(*) INTO v_winning_date, v_yes_cnt
      FROM game_poll_votes v
      JOIN game_poll_dates d ON d.id = v.date_id
     WHERE v.poll_id = p_poll_id
       AND v.response = 'yes'
       AND d.disabled_at IS NULL
     GROUP BY v.date_id
     ORDER BY count(*) DESC,
              count(*) FILTER (WHERE v.is_preferred) DESC,
              v.date_id ASC
     LIMIT 1;

    IF v_winning_date IS NOT NULL AND v_yes_cnt >= p_target THEN
      UPDATE game_polls
         SET status = 'confirmed',
             confirmed_date_id = v_winning_date,
             confirmed_at = NOW(),
             confirmed_notifications_sent_at = CASE
               WHEN confirmed_notified_date_id IS DISTINCT FROM v_winning_date
               THEN NULL ELSE confirmed_notifications_sent_at END,
             target_filled_notifications_sent_at = CASE
               WHEN confirmed_notified_date_id IS DISTINCT FROM v_winning_date
               THEN NULL ELSE target_filled_notifications_sent_at END,
             confirmed_notified_date_id = v_winning_date
       WHERE id = p_poll_id
         AND status IN ('open', 'expanded');

      -- Ensure at least one game-closed summary is sent when confirming via target change
      PERFORM enqueue_poll_notification(p_poll_id, 'confirmed');
    END IF;

  -- Case B: Poll was already confirmed — if target was lowered and the pinned date is now full,
  -- ensure the group gets the game-full summary if they haven't already.
  ELSIF v_poll.status = 'confirmed' AND v_poll.confirmed_date_id IS NOT NULL THEN
    SELECT count(*) INTO v_yes_cnt
      FROM game_poll_votes
     WHERE date_id = v_poll.confirmed_date_id
       AND response = 'yes';

    IF v_yes_cnt >= p_target THEN
      IF v_poll.confirmed_notifications_sent_at IS NULL THEN
        PERFORM enqueue_poll_notification(p_poll_id, 'confirmed');
      ELSIF v_poll.target_filled_notifications_sent_at IS NULL THEN
        PERFORM enqueue_poll_notification(p_poll_id, 'target_filled');
      END IF;
    END IF;
  END IF;
END;
$function$;

CREATE OR REPLACE FUNCTION public.update_poll_target(p_poll_id uuid, p_new_target integer)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  v_poll         game_polls%ROWTYPE;
  v_winning_date UUID;
  v_yes_cnt      INT;
  v_d            RECORD;
BEGIN
  SELECT * INTO v_poll FROM game_polls WHERE id = p_poll_id;
  IF v_poll.id IS NULL THEN
    RAISE EXCEPTION 'invalid_poll';
  END IF;

  IF NOT is_schedule_admin(v_poll.group_id) THEN
    RAISE EXCEPTION 'not_admin';
  END IF;

  IF p_new_target < 2 THEN
    RAISE EXCEPTION 'invalid_target';
  END IF;

  UPDATE game_polls SET target_player_count = p_new_target
   WHERE id = p_poll_id AND status IN ('open', 'expanded', 'confirmed');

  PERFORM fn_expand_poll_internal(p_poll_id);

  -- Promote waitlisted players if target increased
  IF v_poll.confirmed_date_id IS NOT NULL THEN
    PERFORM fn_promote_waitlist_for_date(v_poll.confirmed_date_id);
  ELSE
    FOR v_d IN
      SELECT d.id
        FROM game_poll_dates d
        LEFT JOIN game_poll_votes v ON v.date_id = d.id AND v.response = 'yes'
       WHERE d.poll_id = p_poll_id
         AND d.disabled_at IS NULL
       GROUP BY d.id, d.proposed_date
       ORDER BY count(v.id) DESC,
                count(v.id) FILTER (WHERE v.is_preferred) DESC,
                d.proposed_date ASC
    LOOP
      PERFORM fn_promote_waitlist_for_date(v_d.id);
    END LOOP;
  END IF;

  SELECT v.date_id, count(*) INTO v_winning_date, v_yes_cnt
    FROM game_poll_votes v
    JOIN game_poll_dates d ON d.id = v.date_id
   WHERE v.poll_id = p_poll_id
     AND v.response = 'yes'
     AND d.disabled_at IS NULL
   GROUP BY v.date_id
   ORDER BY count(*) DESC,
            count(*) FILTER (WHERE v.is_preferred) DESC,
            v.date_id ASC
   LIMIT 1;

  IF v_winning_date IS NOT NULL AND v_yes_cnt >= p_new_target THEN
    UPDATE game_polls
       SET status = 'confirmed',
           confirmed_date_id = v_winning_date,
           confirmed_at = now(),
           confirmed_notified_date_id = v_winning_date
     WHERE id = p_poll_id
       AND status IN ('open', 'expanded');
  END IF;
END;
$function$;

-- push-walks apply step. Runs inside the transaction opened by the script built in push-walks.ts,
-- after the staging tables (stage_params, stage_device, stage_positions, stage_toilets,
-- stage_walks, stage_points) are filled. Idempotent: deterministic ids + ON CONFLICT DO NOTHING.
-- Mirrors the app: BookingsService.create (price, conversation), confirm-handover → IN_PROGRESS
-- (actual_start, TrackingService.createSession), DevicePositionsListener (TrackPoints, knots → m/s,
-- source TRACKER) and TrackingRepository.computeSegmentDistances / completeSegment.
-- Output: counts only.

-- 1. Preconditions: abort (and roll back) on anything unexpected.
DO $$
DECLARE
    p stage_params%ROWTYPE;
    n int;
BEGIN
    SELECT * INTO p FROM stage_params;
    IF (SELECT count(*) FROM stage_device) <> 1 THEN
        RAISE EXCEPTION 'push-walks: expected exactly one source device, got %', (SELECT count(*) FROM stage_device);
    END IF;
    IF (SELECT type::text FROM stage_device) <> 'TRACKER' THEN
        RAISE EXCEPTION 'push-walks: source device is not a TRACKER';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM users WHERE id = p.owner_id AND role::text = 'OWNER') THEN
        RAISE EXCEPTION 'push-walks: owner account not found or not an OWNER';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pets WHERE id = p.pet_id AND owner_id = p.owner_id) THEN
        RAISE EXCEPTION 'push-walks: pet not found or not owned by the owner';
    END IF;
    IF NOT EXISTS (
        SELECT 1 FROM service_offerings o JOIN caretaker_profiles c ON c.id = o.caretaker_id
        WHERE o.id = p.offering_id AND o.service_type::text = 'BOARDING' AND c.user_id = p.sitter_user_id
    ) THEN
        RAISE EXCEPTION 'push-walks: BOARDING offering not found for the sitter';
    END IF;
    SELECT count(*) INTO n FROM service_tiers WHERE service_offering_id = p.offering_id;
    IF n <> 1 OR NOT EXISTS (
        SELECT 1 FROM service_tiers WHERE service_offering_id = p.offering_id AND price_unit::text = 'PER_DAY'
    ) THEN
        -- With weekend/holiday tiers the price would need BookingPricingService's per-day matching.
        RAISE EXCEPTION 'push-walks: expected exactly one PER_DAY tier, got %', n;
    END IF;
    IF EXISTS (SELECT 1 FROM stage_walks WHERE started_at < p.booking_start OR ended_at > p.booking_end) THEN
        RAISE EXCEPTION 'push-walks: a walk lies outside the booking dates';
    END IF;
    IF EXISTS (
        SELECT 1 FROM devices d JOIN stage_device s ON s.external_id = d.external_id
        WHERE d.user_id IS DISTINCT FROM p.owner_id OR d.pet_id IS DISTINCT FROM p.pet_id
    ) THEN
        RAISE EXCEPTION 'push-walks: the device already exists on the target with another owner or pet';
    END IF;
    IF EXISTS (SELECT 1 FROM tracking_sessions WHERE booking_id = p.booking_id AND id <> p.session_id) THEN
        RAISE EXCEPTION 'push-walks: the booking already has another tracking session';
    END IF;
END $$;

-- 2. Device: same type/protocol/model/name/externalId as the source; owner + pet; all history visible.
INSERT INTO devices (id, type, protocol, model, name, external_id, user_id, model_id, owned_since, pet_id, is_active)
SELECT s.id, s.type, s.protocol, s.model, s.name, s.external_id, p.owner_id,
       (SELECT m.id FROM device_models m WHERE m.name = s.model_name),
       NULL, p.pet_id, true
FROM stage_device s CROSS JOIN stage_params p
ON CONFLICT (external_id) DO NOTHING;

CREATE TEMP TABLE stage_target ON COMMIT DROP AS
SELECT d.id AS device_id FROM devices d JOIN stage_device s ON s.external_id = d.external_id;

-- 3. Raw positions (unique device + fix time) and toilet notes (unique device + time).
INSERT INTO device_positions (id, device_id, fix_time, device_time, server_time, geog, valid, speed_knots, course,
                              altitude, accuracy, battery_voltage, battery_level, alarm, motion, source, source_position_id)
SELECT sp.id, t.device_id, sp.fix_time, sp.device_time, sp.server_time, sp.geog, sp.valid, sp.speed_knots, sp.course,
       sp.altitude, sp.accuracy, sp.battery_voltage, sp.battery_level, sp.alarm, sp.motion, sp.source, sp.source_position_id
FROM stage_positions sp CROSS JOIN stage_target t
ON CONFLICT DO NOTHING;

INSERT INTO toilet_events (id, device_id, session_id, occurred_at, geog, note, source, match_delta_seconds, created_by_id)
SELECT st.id, t.device_id, NULL, st.occurred_at, st.geog, st.note, st.source, st.match_delta_seconds, NULL
FROM stage_toilets st CROSS JOIN stage_target t
WHERE NOT EXISTS (SELECT 1 FROM toilet_events e WHERE e.device_id = t.device_id AND e.occurred_at = st.occurred_at)
ON CONFLICT (id) DO NOTHING;

-- 4. Booking: BOARDING, IN_PROGRESS, handover confirmed by both, actual_start = start.
-- Price as BookingPricingService: tier × started days (ceil of 24 h) + size surcharge; no addons.
-- Booking timestamps are `timestamp without time zone` written in the API process zone.
INSERT INTO bookings (id, owner_id, caretaker_id, pet_id, service_type, status, scheduled_start, scheduled_end,
                      location_address, location_latitude, location_longitude, actual_start, actual_end, price, tier_id,
                      addon_ids, notes, handover_confirmed_by_owner, handover_confirmed_by_caretaker,
                      return_confirmed_by_owner, return_confirmed_by_caretaker, created_at)
SELECT p.booking_id, p.owner_id, p.sitter_user_id, p.pet_id,
       'BOARDING'::bookings_service_type_enum, 'IN_PROGRESS'::bookings_status_enum,
       p.booking_start AT TIME ZONE p.db_time_zone, p.booking_end AT TIME ZONE p.db_time_zone,
       NULL, NULL, NULL,
       p.booking_start AT TIME ZONE p.db_time_zone, NULL,
       round(
           tier.base_price * greatest(1, ceil(extract(epoch FROM (p.booking_end - p.booking_start)) / 86400))
           + coalesce((SELECT ss.surcharge_amount FROM size_surcharges ss
                       WHERE ss.service_offering_id = p.offering_id
                         AND ss.pet_species = upper(pet.species::text) AND ss.size = pet.size::text
                         AND upper(pet.species::text) IN ('DOG', 'CAT')
                       LIMIT 1), 0),
           2),
       tier.id, '{}', NULL, true, true, false, false,
       p.booking_start AT TIME ZONE p.db_time_zone
FROM stage_params p
JOIN service_tiers tier ON tier.service_offering_id = p.offering_id
JOIN pets pet ON pet.id = p.pet_id
ON CONFLICT (id) DO NOTHING;

-- The chat the app opens on booking creation (pair stored in sorted order, as ChatRepository).
INSERT INTO conversations (participant_a_id, participant_b_id)
SELECT least(p.owner_id, p.sitter_user_id), greatest(p.owner_id, p.sitter_user_id) FROM stage_params p
ON CONFLICT DO NOTHING;

-- 5. TrackingSession (created on HANDOVER → IN_PROGRESS), still ACTIVE: the boarding goes on.
INSERT INTO tracking_sessions (id, booking_id, status, started_at, ended_at)
SELECT p.session_id, p.booking_id, 'ACTIVE'::tracking_sessions_status_enum, p.booking_start, NULL FROM stage_params p
ON CONFLICT DO NOTHING;

-- 6. Finished walks and their points.
INSERT INTO walk_segments (id, session_id, status, started_at, ended_at)
SELECT w.segment_id, p.session_id, 'COMPLETED'::walk_segments_status_enum, w.started_at, w.ended_at
FROM stage_walks w CROSS JOIN stage_params p
ON CONFLICT (id) DO NOTHING;

INSERT INTO track_points (id, session_id, walk_segment_id, latitude, longitude, altitude, speed, timestamp, source, geom)
SELECT sp.track_point_id, p.session_id, sp.segment_id,
       ST_Y(pos.geog::geometry), ST_X(pos.geog::geometry), pos.altitude,
       pos.speed_knots * 1852.0 / 3600, pos.fix_time, 'TRACKER',
       ST_SetSRID(ST_MakePoint(ST_X(pos.geog::geometry), ST_Y(pos.geog::geometry)), 4326)
FROM stage_points sp
JOIN stage_positions pos ON pos.id = sp.position_id
CROSS JOIN stage_params p
ON CONFLICT (id) DO NOTHING;

-- Distances as computeSegmentDistances: one line per source, main source = TRACKER if it has ≥ 2
-- points, else PHONE, else BROWSER, else the best source that has a point; none → 0 / NULL / {}.
WITH per_source AS (
    SELECT walk_segment_id AS segment_id, source, count(*) AS points,
           coalesce(ST_Length(ST_MakeLine(geom ORDER BY timestamp)::geography), 0) AS distance
    FROM track_points
    WHERE walk_segment_id IN (SELECT segment_id FROM stage_walks)
    GROUP BY walk_segment_id, source
), ranked AS (
    SELECT segment_id, source, distance,
           row_number() OVER (
               PARTITION BY segment_id
               ORDER BY (points >= 2) DESC,
                        CASE source WHEN 'TRACKER' THEN 1 WHEN 'PHONE' THEN 2 ELSE 3 END
           ) AS rank
    FROM per_source
), summary AS (
    SELECT w.segment_id,
           (SELECT r.source FROM ranked r WHERE r.segment_id = w.segment_id AND r.rank = 1) AS main_source,
           (SELECT jsonb_object_agg(ps.source, ps.distance) FROM per_source ps WHERE ps.segment_id = w.segment_id) AS by_source
    FROM stage_walks w
)
UPDATE walk_segments ws
SET main_source = s.main_source,
    distance_by_source = coalesce(s.by_source, '{}'::jsonb),
    distance_meters = coalesce((s.by_source ->> s.main_source)::float8, 0)
FROM summary s
WHERE ws.id = s.segment_id;

-- 7. Summary (counts and times only).
SELECT 'booking ' || b.status || ' ' || b.service_type || ' price ' || b.price
       || ' start ' || to_char(b.scheduled_start, 'YYYY-MM-DD HH24:MI') || ' end ' || to_char(b.scheduled_end, 'YYYY-MM-DD HH24:MI')
       || ' (' || p.db_time_zone || ')'
FROM bookings b JOIN stage_params p ON p.booking_id = b.id;
SELECT 'session ' || s.status FROM tracking_sessions s JOIN stage_params p ON p.session_id = s.id;
SELECT 'walk ' || w.walk_key || ': ' || count(tp.id) || ' points, '
       || round(coalesce(ws.distance_meters, 0)::numeric) || ' m, '
       || round(extract(epoch FROM (ws.ended_at - ws.started_at)) / 60) || ' min'
FROM stage_walks w
JOIN walk_segments ws ON ws.id = w.segment_id
LEFT JOIN track_points tp ON tp.walk_segment_id = w.segment_id
GROUP BY w.walk_key, ws.distance_meters, ws.started_at, ws.ended_at
ORDER BY ws.started_at;
SELECT 'device positions ' || count(*) || ' (staged ' || (SELECT count(*) FROM stage_positions) || ')'
FROM device_positions WHERE device_id = (SELECT device_id FROM stage_target);
SELECT 'toilet events ' || count(*) || ' (staged ' || (SELECT count(*) FROM stage_toilets) || ')'
FROM toilet_events WHERE device_id = (SELECT device_id FROM stage_target);
SELECT 'walk points ' || count(*) || ' (staged ' || (SELECT count(*) FROM stage_points) || ')'
FROM track_points WHERE session_id = (SELECT session_id FROM stage_params);

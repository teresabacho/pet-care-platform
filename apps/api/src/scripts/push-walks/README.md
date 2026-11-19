# push-walks-vps

Puts a tracker's real past walks onto the server as if they had been recorded through a booking:

- the device (same type, protocol, model, name and external id as in the local DB), owned by the
  pet owner and worn by the pet, active, all history visible (`owned_since` NULL);
- its raw `device_positions` from `positionsFrom` on, and its imported `toilet_events`;
- one backdated **BOARDING** booking: `IN_PROGRESS`, handover confirmed by both, `actual_start` =
  start, price = tier × started days + size surcharge (as `BookingPricingService`; the offering must
  have exactly one `PER_DAY` tier), the owner–sitter chat;
- its `TrackingSession` (`ACTIVE`, as after handover);
- one `COMPLETED` `WalkSegment` per `kind: walk` window of the device in the walks-analysis config,
  with `TrackPoint`s built from the positions in the window exactly as the live feed would
  (`trackPointIdFor`, knots → m/s, source `TRACKER`) and distances as `computeSegmentDistances`.

Reference loops (`kind: reference`) are not walks and get no segment; their raw positions are
still copied to the device.

## Plan file

Local and git-excluded (account ids of the real server): `tools/walks-analysis/local/vps-push.json`,
shaped like [`plan.example.json`](plan.example.json). `dbTimeZone` is the zone in which the API
process writes `timestamp without time zone` booking columns (`UTC` on the VPS).

## Run

```bash
pnpm push-walks-vps --plan tools/walks-analysis/local/vps-push.json --target-db petcare_push_dryrun   # local scratch DB
pnpm push-walks-vps --plan tools/walks-analysis/local/vps-push.json --check                           # VPS, then ROLLBACK
pnpm push-walks-vps --plan tools/walks-analysis/local/vps-push.json                                   # VPS: backup, then COMMIT
```

- The local data is read with `docker exec petcare-postgres psql -c "COPY … TO STDOUT"` and streamed
  into the target `psql` over stdin (`ssh` + `docker compose exec -T postgres psql`). It never touches
  the disk and is never printed; output is counts and times only. No `.env` is read.
- Everything runs in **one transaction**; a failed check (wrong owner, pet, offering, tiers, a walk
  outside the booking, the device already belonging to someone else) rolls it all back.
- Before a real VPS run, `pg_dump` of the touched tables goes to
  `/opt/petcare/backups/push-walks-<UTC time>.sql.gz` on the server (mode 600).
- **Re-running is safe**: booking, session and segment ids are deterministic (derived from the pet and
  the booking start), TrackPoint ids come from `trackPointIdFor`, and every insert is
  `ON CONFLICT DO NOTHING`. A re-run adds only missing rows (e.g. new walks added to the config).
  It never changes an existing booking: if the user moved `scheduled_end`, it stays.
- A local scratch DB with the server's schema:
  `ssh … pg_dump --schema-only --no-owner --no-privileges | docker exec -i petcare-postgres psql -d petcare_push_dryrun`,
  plus synthetic users / pet / caretaker profile / offering / tier with the plan's ids.

## Undo

On the VPS (`docker compose exec -T postgres psql -U petcare -d petcare`), with the ids the CLI printed
(`booking …, session …`) and the device id (`SELECT id FROM devices WHERE name = '<device>'`):

```sql
BEGIN;
-- cascades to tracking_sessions → walk_segments, track_points, session toilet events, geofences
DELETE FROM bookings WHERE id = '<booking id>';
-- only the pushed device rows; keeps anything the receiver stored live after the push
DELETE FROM toilet_events WHERE device_id = '<device id>' AND source = 'IMPORT';
DELETE FROM device_positions WHERE device_id = '<device id>' AND source <> 'RECEIVER';
-- only if the device itself should go (cascades to ALL its positions, states, commands, events):
-- DELETE FROM devices WHERE id = '<device id>';
COMMIT;
```

Deleting the booking also deletes anything recorded in it later (walks, toilet button presses).
To go back to the exact state before the push instead, restore the backup file's tables.

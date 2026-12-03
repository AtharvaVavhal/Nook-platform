# Hostel designer

## Scope approval

Requested by the repository owner on 3 December 2026: an interactive 2D and 3D hostel designer in the staff app, using
Three.js, with a shared layout model, drafts and publishing linked to existing rooms and beds. It does not authorize a
commit, migration run or deployment.

## What exists

- Staff app, "Hostel designer" (`#designer`): `apps/web/src/designer/`.
  `model.ts` is the single layout model (metres, rotation in degrees); `geometry.ts` turns it into 3D boxes;
  `Canvas2D.tsx` is the SVG editor; `View3D.tsx` is Three.js, loaded only when 3D is opened.
- Studio workspace: full screen with the Nook menu collapsible, icon tool rail, object library, inspector, floating
  view controls. `symbols.tsx` draws the plan, `materials.ts` the three looks (architectural, realistic, occupancy),
  `ViewCube.tsx` the orientation cube. Icons are `lucide-react` 0.545.0.
- Walk-through: full-height walls, 1.6 m eye height, collision with walls, glass, beds, wardrobes, tables and stairs.
- API: `GET`/`PUT /api/v1/properties/:propertyId/floors/:floorId/layout` and `POST .../publish`
  (`inventory.read` / `inventory.write`). Table `hostel_layouts`, one row per floor, JSONB draft and published.
- Saving and publishing change only that table. Publishing checks that linked rooms and beds are current records of the
  floor. A stale save is refused.
- Bed state: occupied (open check-in), else unavailable (out of service), else reserved (confirmed booking without
  check-in), else available. A drawn bed with no record is grey.
- Keys: F fit to screen, V select, W wall, R rotate 90°, arrows nudge (Shift for 1 m), Delete, Cmd/Ctrl Z, Shift+Z or Y, S, D, A, Escape.

- Draft / Published switch; the published view is read-only. Phones and touch screens are view-only.
- Removing a drawn bed that is occupied or reserved asks first. A room or bed record can be drawn only once.
- Leaving with unsaved work asks first. Occupancy is re-read when the window regains focus.

## Not built

- A property is the building: Nook has no separate building record.
- Irregular rooms are drawn with walls; room rectangles drive area and room count.
- 3D is for viewing, selecting and editing through the properties panel; objects are not dragged in 3D.
- No exploded building view.
- Beds are not created or assigned from the designer: it links to the existing records and booking screens.
- The published drawing is seen only in the studio (Draft / Published switch).

## Deploy order (needs separate approval)

After pull request 13: backup, migration `20261205090000_hostel_layouts`, `grants.sql` and privilege check, API, staff
app.

## Acceptance audit, 2026-12-03

Synthetic data, this MacBook Air M4, local API and PostgreSQL 17. Nothing committed or deployed.

### Results

| Check                                                                                                                                                                           | Result                                |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------- |
| Browser audit, headless Chrome (controls, shortcuts, undo/redo, warnings, draft/published, two editors, resize, fullscreen, context loss, no WebGL, phone and tablet emulation) | Pass                                  |
| Floor switching warning, floor copy, draft/published after reload, repeated browser Back, fullscreen navigation, all five cube faces                                            | Pass                                  |
| Resident-side session refused on read, save and publish (layout and registration suites, 14 of 14, run after the full run)                                                      | Pass                                  |
| API unit / CI script tests                                                                                                                                                      | 863 / 789 pass                        |
| Database integration, 24 files                                                                                                                                                  | 575 pass, 20 skipped, 0 fail          |
| Layout integration (publish leaves beds, residents, bookings, admissions, check-ins, invoices unchanged; simultaneous saves; tenant isolation)                                  | 4 of 4, included above                |
| Web / resident / resident browser tests                                                                                                                                         | 191 / 54 / 62 pass                    |
| Type check, lint, build, format, scope (18/18), secret scan                                                                                                                     | Pass                                  |
| Safari                                                                                                                                                                          | **Not run**: remote automation is off |

Found and fixed during the audit: in-app navigation lost unsaved work; browser Back did nothing once after a refusal;
repeated save reported a false conflict; one room record could be drawn twice; removing a drawn occupied bed gave no
warning; occupancy did not refresh.

Roles: Nook has two staff roles (owner, property manager) and both may edit and publish drawings. Resident names are
included only for callers with `resident.read`.

### Performance

Headless Chrome, 1440x900 at 2x pixel density, mains power. Drag, orbit and walk held 60 fps (95th percentile frame
17 ms) at every size.

| Beds (objects) | 2D open | 3D first open | Select in 3D | JS heap, 3D | All Chrome processes |
| -------------- | ------- | ------------- | ------------ | ----------- | -------------------- |
| 25 (88)        | 96 ms   | 432 ms        | 58 ms        | 10 MB       | 797 MB               |
| 50 (167)       | 65 ms   | 419 ms        | 54 ms        | 12 MB       | 809 MB               |
| 100 (325)      | 62 ms   | 438 ms        | 55 ms        | 14 MB       | 843 MB               |
| 200 (650)      | 66 ms   | 491 ms        | 98 ms        | 12 MB       | 888 MB               |

Visible Chrome window (1440x780 at 2x, Apple M4 Metal, battery, low power mode off): 60 fps for drag, orbit and walk
at 25, 50, 100 and 200 beds; first 3D open 429 to 482 ms; select in 3D 43 to 79 ms.

Processor slowed 4x (stand-in for a weaker laptop; headless, frame cap lifted): 100 beds orbit 64 fps, walk 110 fps;
200 beds orbit 36 fps, walk 63 fps, select 132 ms. Six 2D/3D switches left the heap at 14 MB or less.
No rendering change was needed.

### Remaining limitations

- Safari and real touch devices are untested.
- Occupancy is not real-time. It is read when a floor is opened and again when the window regains focus.
- The Nook menu cannot be shown while in fullscreen.
- Cube faces that are out of sight need the Free orbit camera; Isometric offers the three visible ones.
- Walk-through has no ceiling; stairs cannot be climbed; objects are not dragged in 3D.

### Safari check by hand

Open the studio; check the 2D plan, then 3D in all three looks, orbit, walkthrough (walk into a wall), fullscreen and
window resizing. Save, reload, publish.

### Release

New dependencies (staff app only): `three` 0.180.0, `lucide-react` 0.545.0, dev `@types/three` 0.180.0.

Changed: `apps/web/src/designer/` (new), `apps/api/src/layout/` (new), migration `20261205090000_hostel_layouts`
(one new table), Prisma schema, small wiring in the web app and API module, and the CI gate manifests.

Production is at 27 migrations (as last recorded). This release carries two: `20261204090000_resident_registration`
(pull request 13, merged, not deployed) and `20261205090000_hostel_layouts`. Neither needs a new environment variable.
Registration stays off until switched on in the app.

Order, each step separately approved, following `docs/production/RAILWAY_DEPLOYMENT_RUNBOOK.md`:

1. Merge with CI green.
2. Back up production, encrypt, and restore-test the copy. Stop if that fails.
3. Run the migration job from the merged `main`; confirm 29 applied, none unfinished.
4. Apply `grants.sql`; `verify_privileges.sql` returns zero rows. Both cover new tables without edits.
5. If `nook-backup` is configured, set `BACKUP_EXPECTED_MIGRATIONS_SHA256`, or every backup fails from now on.
   Check that the current value is `8409beaa3cbf93d8cde6d1abc3a9991c04c9e6d000cde0276b8545a8e8478349` (27), then set
   `225abc731335f028137a70ab359550dda1a1e7240f06346b872a1f072cdc2fb5` (29). Run one backup and confirm it completes.
6. Deploy the API; check `/api/v1/health`. Then the staff app and the resident app.
7. Sign in, open the studio, save a draft, publish; check Residents, Bookings and Finance look as before.

Rollback: redeploy the previous API, staff and resident builds. Leave the new tables in place; older code does not
read them and the API never reads the migration history. Do not drop tables or edit the history, and keep the 29-value
for backups. Do not run the migration job from older code. Restore the backup only if a migration damaged data.

Not validated: these steps have not been rehearsed for this release, and production was not accessed in this audit.

### Recommendation

**NO-GO today.** Open: the Safari check, CI on the pull request, and the backup in step 2.

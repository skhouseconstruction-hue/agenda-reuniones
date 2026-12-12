# Safe shared-module synchronization coordinator

This change is an isolated, opt-in synchronization primitive for the approved
shared areas of Agenda-Reuniones. It does not import itself into index.html,
start a background sync, read browser storage, or write to Supabase.

## Scope

The caller must explicitly provide approved module keys. For this first rollout,
the intended keys are `agenda` and `next_visit`. Other local stores (service,
studies, personal agenda, organizer, literature, and IndexedDB attachments)
remain outside this coordinator.

## Safety behavior

- `preview()` only reads local records and remote rows and reports local-only,
  cloud-only, identical, and conflicting IDs.
- `publishLocalOnly()` performs INSERT-only writes for local-only records,
  and stops entirely if any conflict exists.
- `applyCloudOnly()` appends remote-only records through the caller's explicit
  local writer; it never overwrites an existing local ID.
- Neither method updates or deletes records. Conflicts require manual review.
- No automatic subscription, background loop, migration, or storage mutation
  occurs merely by importing this module.

## Pure event mapper added in this stage

`event-module-mapper.mjs` classifies the existing combined `events` array into `agenda` and `next_visit` using the exact `type === "Próxima visita"` discriminator. It preserves the original event objects and IDs, rejects malformed or duplicate IDs, and does not read/write browser storage. `combineAgendaEvents()` validates both module arrays and returns a combined array; it does not attempt to recreate the historical interleaving/order between separately synchronized modules. The mapper is not yet imported by `index.html`.

Both the coordinator and mapper tests are now part of the stability workflow.

## Integration boundary

The current app stores meeting events in one local array. Next Visit is an
event subtype in that array, not an independent local store. The integration
layer must split records into approved module keys consistently, preserve
record IDs, and route writes through the existing save/backup behavior.
Attachments remain local until private Storage policies and file migration
are separately designed.

## Validation

Run:

```sh
node --test supabase/module-sync.test.mjs
```

This coordinator is not yet wired into the application entry point and does
not mean multi-device synchronization is active. Authentication, organization
selection, permissions for both module keys, a visible conflict review flow,
and end-to-end browser tests are still required before activation.

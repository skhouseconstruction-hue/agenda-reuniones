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
  local writer; it never overwrites an existing local ID. The app bridge first
  writes and verifies a dedicated pre-sync snapshot in localStorage; if that
  backup cannot be verified, the local import is aborted.
- The application exposes explicit, confirmation-gated upload/download buttons
  only after a fresh preview. Conflicts disable both actions. Upload is INSERT-only;
  download is append-only and preserves the existing event order.
- The preview refuses to proceed when a module exceeds the 1,000-row safe read
  limit, preventing a partial comparison from being mistaken for a full one.
- Imported cloud records are checked against the module discriminator so a
  Próxima visita cannot be routed into the general agenda, or vice versa.
- Neither method updates or deletes records. Conflicts require manual review.
- No automatic subscription, background loop, migration, or storage mutation
  occurs merely by importing this module.

## Pure event mapper added in this stage

`event-module-mapper.mjs` classifies the existing combined `events` array into `agenda` and `next_visit` using the exact `type === "Próxima visita"` discriminator. It preserves the original event objects and IDs, rejects malformed or duplicate IDs, and does not read/write browser storage. `combineAgendaEvents()` validates both module arrays and returns a combined array; it does not attempt to recreate the historical interleaving/order between separately synchronized modules. The mapper is not yet imported by `index.html`.

Both the coordinator and mapper tests are now part of the stability workflow.

## Integration boundary

The current app stores meeting events in one local array. Próxima visita is an
event subtype in that array, not an independent local store. The integration
layer partitions only the approved two module keys, preserves record IDs and
historical order, and routes local imports through the existing save/backup
behavior plus a verified pre-sync snapshot.
Attachments remain local until private Storage policies and file migration
are separately designed.

## Validation

Run:

```sh
node --test supabase/module-sync.test.mjs
```

The coordinator is wired to an explicit, confirmation-gated transfer panel in
the feature branch. This does not mean synchronization is automatically active:
users must sign in, preview, and choose each transfer. Real cross-device validation
with the owner's account and representative data is still required before merge
or production deployment. Attachments remain local.

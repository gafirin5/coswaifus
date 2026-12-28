# Coswaifus Archive — Supabase / PostgREST driver

By default Coswaifus Archive reads and writes its catalog to `UMBRA_STORAGE_DIR/catalog.json`
(plus uploaded images under `media/`). A second data driver keeps the same catalog
semantics in Postgres through PostgREST:

- Project `coswives`, ref `znqnfoemlowgrmwaomyi` — empty database, Row Level Security
  enabled on every table; the public read uses the `security_invoker` views below.
- All metadata tables:

| Table | Purpose |
|---|---|
| creators / characters / tags | Slug-unique records used as the taxonomy of the catalog |
| collections | User-created collections of works, optionally carrying tags and a cover photo |
| works | The main catalog entity, including views count, cover, tier, tags and collection membership |
| photos + photo_variants | Per-work media; each photo may carry `sm`, `md` and `lg` variants |
| work_tags / collection_tags | Many-to-many tag memberships |

Upserts use PostgREST's `resolution=merge-duplicates` with `on_conflict=slug`
on the unique `slug` columns. Reads use plain `select/eq/in/order/limit/offset`.

## Security views (public reads, published works only)

- `catalog_works` — works enriched with `creator_name`, `creator_slug`, `character_*`,
  `collection_slug`/`collection_title`, a JSON `photos` array where each photo also
  contains its JSONB `variants`; `tags` as a text array.
- `catalog_collections` — collections with derived `creator_name`, `works count`, `views sum` and `tags`.
- `catalog_creators`, `catalog_characters`, `catalog_tags` — aggregates used by the public
  `/api/catalog` response (creators, characters, tags, trending and recently updated feeds).

## Configuration

Set one of the documented connection methods plus:

| Variable | Required |
|---|---|
| `UMBRA_DATA_DRIVER` | `local` (default) or `supabase` |
| `SUPABASE_URL` (or `url` in `<storage>/supabase.json`) | required for supabase mode |
| `SUPABASE_SERVICE_ROLE_KEY` (or `serviceRoleKey` in `<storage>/supabase.json`) | required for supabase mode |
| `SUPABASE_ANON_KEY` (optional) | accepted as a legacy fallback key |

Or put the same values in `<UMBRA_STORAGE_DIR>/supabase.json`:

```json
{
  "url": "https://<project>.supabase.co",
  "serviceRoleKey": "<service role key>"
}
```

The service role key is the only key allowed to mutate rows; keep it chmod 600.
Misconfiguration fails closed: the driver refuses to start with
`SupabaseConfigError` and no catalog file is written. Local mode stays untouched
when the driver is unset or invalid: `UMBRA_DATA_DRIVER` must be `local` or unset.

## Switching drivers

1. Apply schema DDL on the empty database from the bundled migration files.
2. Start the server with `UMBRA_DATA_DRIVER=supabase` (and the Supabase env vars, or
   `<storage>/supabase.json`). Catalog data is served through PostgREST views; media files
   stay local in `<UMBRA_STORAGE_DIR>/media`.
3. Backups now produce an archive containing the exported catalog JSON plus the media
   files referenced by it; restores repopulate every table via the PostgREST upsert API.

## Testing

`scripts/test-supabase-mode.mjs` runs against a small mock PostgREST HTTP server:
driver selection (`UMBRA_DATA_DRIVER=supabase` → `"supabase"`, default → `"local"`),
config fail-closed behavior and the CRUD/catalog flow exercised through the real
Express app.

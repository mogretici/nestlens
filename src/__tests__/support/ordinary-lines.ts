/**
 * Lines an application logs that open the way a driver's message does and
 * quote no failed query's value.
 */
export const ORDINARY_LINES: readonly string[] = [
  'Feature flag value "checkout_v2" is now enabled for tenant 42',
  'Migrating column "status" on table orders',
  'User 7 changed default value "dark" for theme',
  'Rendered template with Key (en)=(Welcome) and 3 others',
  'Config loaded: default value "eu-west-2" for AWS_REGION',
  'Feature flag "new-search" evaluated to value "on" for user 1934',
  'Added column "archived_at" to table invoices (migration 1732960000000-AddArchivedAt)',
  'Renaming column "name" to "full_name" in table users',
  'Migration AddIndex: column "email" of table users is now indexed',
  'i18n: missing translation for Key (checkout.title)=(Proceed to payment) in locale de',
  'i18n: Key (nav.home)=(Home) loaded from fallback locale en',
  'Cache Key (user:42)=(hit) served in 3ms',
  "Search query: 'running shoes size 42' returned 12 results",
  'Report where: region eu-west-2, parameters: none',
  // An application's own fields named like a driver's, with no database error around them.
  '{"level":30,"query":"red shoes size 42","where":"Berlin 10115","parameters":["a",1],"msg":"search"}',
  'Imported 5 rows, parameters: [1, 2, 3]',
  'query: "red shoes size 42"',
  'Filters applied, where: "city = 5"',
  'GraphQL {"query":"query { user(id: 5) { name } }"}',
];

# NestLens example application

A small shop — users, posts, products, orders — with every NestLens watcher
switched on. It is what the Playwright suite drives and what the documentation's
screenshots show, so each watcher records through the integration its
documentation tells you to wire. Nothing here writes an entry itself
(`src/__tests__/example-records-through-integrations.spec.ts` at the repository
root fails if anything does).

## Running it

```bash
# At the repository root: the example installs dist/, not src/
npm run build

cd example
rm -rf node_modules/nestlens && npm install   # after every rebuild
npm start                                     # http://localhost:3000/nestlens

./test-requests.sh                            # in a second terminal: traffic for every tab
```

Without Redis the job and redis watchers have nothing to record. The app says so
at startup, NestLens's own warning names them, and the dashboard marks their
tabs as recording nothing. To record them too:

```bash
REDIS_URL=redis://127.0.0.1:6379 npm start
```

Its keys are prefixed `nestlens-example:` (BullMQ's `nestlens-example`), so a
Redis holding other data is safe to use. A database number in the URL
(`redis://127.0.0.1:6379/14`) keeps them apart entirely.

`PORT` changes the port. The database is SQLite in memory, seeded at every
start: three users (Alice is an admin, Bob a member, Charlie a member without a
phone number), three posts, four products and four orders.

## What records what

| Watcher | Integration | Driven by |
|---|---|---|
| request, exception | global interceptor and filter | every route; `/status/*` for each status code |
| log | `NestLensLogger` as the app logger (`main.ts`) | everything |
| query | TypeORM 1.x on better-sqlite3, found by itself | every repository call; `/status/slow-query` |
| model | `ModelEventsSubscriber` under `NESTLENS_MODEL_SUBSCRIBER` | every entity loaded, inserted, updated or removed |
| cache | `@nestjs/cache-manager`, in memory | `GET /users/:id`, `GET /products/:id`, `DELETE /admin/cache` |
| event | `EventEmitter2` under `NESTLENS_EVENT_EMITTER` | `user.created`, `order.created`, `order.shipped`, `order.cancelled`, `product.viewed` |
| http-client | `HttpService` under `NESTLENS_HTTP_CLIENT` | `GET /products/:id/stock` calls the app's own `/warehouse` API; webhooks |
| mail | a nodemailer `jsonTransport` under `NESTLENS_MAILER_SERVICE` | welcome, order confirmation and invoice mail; nothing leaves the machine |
| notification | `NotificationService` under `NESTLENS_NOTIFICATION_SERVICE` | shipping or cancelling an order: email, SMS (logged), GraphQL subscription, webhook |
| command | `CommandBus` under `NESTLENS_COMMAND_BUS` | `POST /orders`, `POST /orders/:id/ship`, `POST /orders/:id/cancel`, `placeOrder` |
| gate | `AuthorizationService` under `NESTLENS_GATE_SERVICE` | routes that need an admin; send `x-user-id: 1` (admin) or `2` (member) |
| batch | `ProductImportService` under `NESTLENS_BATCH_PROCESSOR` | `POST /products/import` |
| dump | `ExportService` under `NESTLENS_DUMP_SERVICE` | `GET /reports/exports/:table`, `POST /reports/backup` |
| view | `ViewService` (Handlebars, `templates/`) under `NESTLENS_VIEW_ENGINE` | `GET /orders/:id/receipt?format=html\|xml` |
| schedule | `@nestjs/schedule`, found by itself | a timeout at startup, a 30-second interval, a one-minute cron, and an hourly `sales-report` job run now by `POST /reports/sales/run` (`{"failOnPurpose":true}` makes it fail) |
| graphql | Apollo, the plugin registered by itself | `POST /graphql`; `orders { items { product } }` is an N+1 |
| job | BullMQ `invoices` queue, `JobWatcher.setupBullMQQueue()` | every order queues three jobs. **Needs `REDIS_URL`**. On BullMQ 6 nothing is recorded yet: `setupBullMQQueue()` does not find the queue's connection or prefix (the `.fails` test in `test/app.e2e-spec.ts`) |
| redis | an ioredis client under `NESTLENS_REDIS_CLIENT` | product view counters, `GET /products/views/*`. **Needs `REDIS_URL`** |

Swagger lists every route at http://localhost:3000/api.

## Tests

```bash
npm run lint
npm test            # unit specs next to the code (src/**/*.spec.ts)
npm run test:e2e    # boots AppModule on a free port and drives it (test/)
```

The e2e project checks that every watcher is `recording` and has entries after
the traffic it sends. Run it with `REDIS_URL` set to cover jobs and Redis too.

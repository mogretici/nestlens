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

With `REDIS_URL` set but Redis unreachable, the application still starts and
still stops, and the job and redis watchers say `waiting`, with why. ioredis
retries an unreachable server for ever, so nothing in bootstrap or shutdown
waits on it: the invoice queue is emptied in the background, and a BullMQ
worker that never connected is closed with `worker.close(true)`. That last one
matters: `@nestjs/bullmq` closes workers with `close()`, which waits for the
jobs in flight, and a worker without a connection waits for ever to learn
there are none (measured: the application's close was still pending after
20 s). `test/unreachable-redis.e2e-spec.ts` boots and closes it against a port
nothing listens on.

`PORT` changes the port. The database is SQLite in memory, seeded at every
start: three users (Alice is an admin, Bob a member, Charlie a member without a
phone number), three posts, four products and four orders.

## What records what

| Watcher | Integration | Driven by |
|---|---|---|
| request, exception | global interceptor and filter | every route; `/status/*` for each status code |
| log | `NestLensLogger` as the app logger (`main.ts`) | everything |
| query | TypeORM 1.x on better-sqlite3, found by itself | every repository call; `/status/slow-query`; `GET /orders/lines` reads a product per line, an N+1 the request is tagged with |
| model | `ModelEventsSubscriber` under `NESTLENS_MODEL_SUBSCRIBER` | every entity loaded, inserted, updated or removed |
| cache | `@nestjs/cache-manager`, in memory | `GET /users/:id`, `GET /products/:id`, `DELETE /admin/cache` |
| event | `EventEmitter2` under `NESTLENS_EVENT_EMITTER` | `user.created`, `order.created`, `order.shipped`, `order.cancelled`, `product.viewed` |
| http-client | `HttpService` under `NESTLENS_HTTP_CLIENT`; the global `fetch` through Node's diagnostics channels, with nothing handed over | `GET /products/:id/stock` calls the app's own `/warehouse` API through `HttpService`, `GET /products/:id/shipping` through `fetch`; webhooks |
| mail | a nodemailer `jsonTransport` under `NESTLENS_MAILER_SERVICE` | welcome, order confirmation and invoice mail; nothing leaves the machine |
| notification | `NotificationService` under `NESTLENS_NOTIFICATION_SERVICE` | shipping or cancelling an order: email, SMS (logged), GraphQL subscription, webhook |
| command | `CqrsModule`'s `CommandBus`, `QueryBus` and `EventBus`, found by themselves | `POST /orders`, `POST /orders/:id/ship` (which publishes `OrderShippedEvent`), `POST /orders/:id/cancel`, `placeOrder`; `GET /orders/:id` is a query |
| gate | `AuthorizationService` under `NESTLENS_GATE_SERVICE` | routes that need an admin; send `x-user-id: 1` (admin) or `2` (member) |
| batch | `ProductImportService` under `NESTLENS_BATCH_PROCESSOR` | `POST /products/import` |
| dump | `ExportService` under `NESTLENS_DUMP_SERVICE` | `GET /reports/exports/:table`, `POST /reports/backup` |
| view | `ViewService` (Handlebars, `templates/`) under `NESTLENS_VIEW_ENGINE` | `GET /orders/:id/receipt?format=html\|xml` |
| schedule | `@nestjs/schedule`, found by itself | a timeout at startup, a 30-second interval, a one-minute cron, and an hourly `sales-report` job run now by `POST /reports/sales/run` (`{"failOnPurpose":true}` makes it fail) |
| graphql | Apollo, the plugin registered by itself | `POST /graphql`; `orders { items { product } }` is an N+1 |
| job | BullMQ `invoices` queue, `JobWatcher.setupBullMQQueue()` | every order queues three jobs; the ERP sync retries once, and fails for good on a guest order. **Needs `REDIS_URL`** |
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

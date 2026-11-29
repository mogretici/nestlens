#!/bin/bash

# NestLens test data generator.
#
# Drives the example's real endpoints, so every entry it produces is recorded by
# the watcher a user's application would have: TypeORM queries, cache-manager
# hits, EventEmitter2 events, HttpService calls, nodemailer mail, CQRS
# commands, the gate, batch, dump, view and notification services,
# @nestjs/schedule tasks, the TCP pricing microservice and the Socket.IO stock
# gateway. Nothing here writes an entry itself.
#
# Jobs (BullMQ) and Redis commands need Redis: start the app with REDIS_URL set
# and they are filled too; without it they are skipped, and the summary says so.
#
# Usage: ./test-requests.sh [base URL] [NestLens mount path]
# Needs curl, python3 and node (for the Socket.IO client the example installs),
# and the example app running.

set -u

BASE_URL="${1:-http://localhost:3000}"

# Where NestLens is mounted. 0.6.0 moved the API under it — `/__nestlens__/api`
# became `/nestlens/__nestlens__/api` — and the summary at the end of this
# script kept asking for the old path. A 404 there is a JSON body like any
# other, so `data.get(...)` found nothing and the run finished by printing a
# table of zeros. It had been doing that for every release since.
NESTLENS_PATH="${2:-/nestlens}"
API="$BASE_URL$NESTLENS_PATH/__nestlens__/api"

# Seeded users: Alice is an admin, Bob a member, Charlie a member without a
# phone number (so an SMS to him fails).
ADMIN=1
MEMBER=2
NO_PHONE=3

GREEN='\033[0;32m'
YELLOW='\033[1;33m'
RED='\033[0;31m'
BLUE='\033[0;34m'
CYAN='\033[0;36m'
MAGENTA='\033[0;35m'
NC='\033[0m'

# req METHOD PATH [JSON body] [x-user-id] — the response body is discarded.
req() {
  call "$@" > /dev/null
}

# call METHOD PATH [JSON body] [x-user-id] — prints the response body.
call() {
  local method=$1 path=$2 data=${3:-} user=${4:-}
  local args=(-s -X "$method" "$BASE_URL$path")
  [ -n "$data" ] && args+=(-H "Content-Type: application/json" -d "$data")
  [ -n "$user" ] && args+=(-H "x-user-id: $user")
  curl "${args[@]}" 2> /dev/null
}

# The `id` of the JSON object on stdin, or nothing.
id_of() {
  python3 -c "import json,sys
try: print(json.load(sys.stdin)['id'])
except Exception: pass"
}

gql() {
  req POST "/graphql" "$1"
}

watcher_state() {
  curl -s "$API/watchers" | python3 -c "import json,sys
try: print(next(w['state'] for w in json.load(sys.stdin)['data'] if w['type'] == '$1'))
except Exception: print('unknown')"
}

RUN="$(date +%s)-$$"

echo "========================================"
echo "NestLens Test Data Generator"
echo "========================================"
echo "Base URL: $BASE_URL"
echo "NestLens: $BASE_URL$NESTLENS_PATH"
echo ""

# ==========================================
# Requests and exceptions: status codes
# ==========================================
echo -e "${GREEN}[requests] HTTP status variety${NC}"
req GET "/"
req GET "/users"
req GET "/users/1"
req POST "/status/created"
req GET "/status/no-content"
req GET "/status/redirect"
req GET "/status/redirect-permanent"
req GET "/status/not-modified"
req GET "/status/bad-request"
req POST "/status/validation-error" '{"email":"invalid"}'
req GET "/status/unauthorized"
req GET "/status/forbidden"
req GET "/status/not-found"
req GET "/nonexistent"
req GET "/status/internal-error"
req GET "/error"
req GET "/status/slow" &
req GET "/status/slow" &
wait
echo "  2xx, 3xx, 4xx, 5xx and two slow requests sent"

# ==========================================
# Users: queries, cache, events, mail, gate
# ==========================================
echo ""
echo -e "${BLUE}[users] create, read through the cache, update, delete${NC}"
USER_ID=$(call POST "/users" "{\"name\":\"Script $RUN\",\"email\":\"script-$RUN@example.com\"}" | id_of)
echo "  created user ${USER_ID:-?} (INSERT, user.created event, welcome mail)"
req GET "/users/$USER_ID"
req GET "/users/$USER_ID"
echo "  read it twice (cache miss, then hit)"
req PUT "/users/$USER_ID" '{"name":"Updated"}'
req PATCH "/users/$USER_ID" '{"name":"Patched"}'
echo "  updated it twice (UPDATE, cache del)"
req POST "/users" '{"name":"Taken","email":"alice@example.com"}'
echo "  registered a taken email (failed INSERT, 409)"
req POST "/users" '{"name":"No email"}'
echo "  sent an invalid body (400)"
req DELETE "/users/$USER_ID" "" "$MEMBER"
echo "  a member tried to delete it (gate denied, 403)"
req DELETE "/users/$USER_ID" "" "$ADMIN"
echo "  an admin deleted it (gate allowed, DELETE)"
req DELETE "/admin/cache" "" "$MEMBER"
req DELETE "/admin/cache" "" "$ADMIN"
echo "  cleared the cache as a member (denied), then as an admin"

# ==========================================
# Products: cache, events, HTTP client, batch
# ==========================================
echo ""
echo -e "${CYAN}[products] views, warehouse stock, imports${NC}"
req GET "/products"
req GET "/products/1"
req GET "/products/2"
req GET "/products/1"
echo "  viewed products (cache, product.viewed events)"
req GET "/products/1/stock"
req GET "/products/2/stock"
req GET "/products/999/stock"
echo "  asked the warehouse for stock over HTTP (200, 200, 404)"
req GET "/products/1/shipping"
req GET "/products/999/shipping"
echo "  asked the warehouse for shipping with the global fetch (200, 404)"
req POST "/products/import" "{\"rows\":[{\"name\":\"Sprocket $RUN\",\"price\":4.5,\"stock\":40},{\"name\":\"Flange $RUN\",\"price\":7.25,\"stock\":12,\"category\":\"tools\"}]}"
req POST "/products/import" "{\"rows\":[{\"name\":\"Bracket $RUN\",\"price\":3,\"stock\":5},{\"name\":\"\",\"price\":1,\"stock\":1},{\"name\":\"Widget\",\"price\":2,\"stock\":2}]}"
req POST "/products/import" '{"rows":[{"name":"Free","price":0,"stock":1},{"name":"Negative","price":1,"stock":-1}]}'
echo "  imported three batches (all valid, partly valid, none valid)"

# ==========================================
# Orders: commands, events, notifications, views
# ==========================================
echo ""
echo -e "${MAGENTA}[orders] commands, notifications, receipts${NC}"
SHIPPED=$(call POST "/orders" '{"productIds":[1,2]}' "$MEMBER" | id_of)
echo "  Bob placed order ${SHIPPED:-?} (PlaceOrderCommand, order.created, confirmation mail)"
req POST "/orders/$SHIPPED/ship" "" "$MEMBER"
echo "  Bob tried to ship it (gate denied)"
req POST "/orders/$SHIPPED/ship" "" "$ADMIN"
echo "  Alice shipped it (ShipOrderCommand, OrderShippedEvent; email, SMS, socket and webhook notifications)"
req GET "/orders/$SHIPPED"
echo "  read it back (GetOrderQuery)"
req POST "/orders/$SHIPPED/ship" "" "$ADMIN"
echo "  Alice shipped it again (the command fails: it is not pending)"
CANCELLED=$(call POST "/orders" '{"productIds":[3]}' "$NO_PHONE" | id_of)
req POST "/orders/$CANCELLED/cancel" "" "$MEMBER"
echo "  Bob tried to cancel Charlie's order ${CANCELLED:-?} (gate denied)"
req POST "/orders/$CANCELLED/cancel" "" "$NO_PHONE"
echo "  Charlie cancelled it (CancelOrderCommand; the SMS fails, he has no phone)"
req POST "/orders" '{"productIds":[2]}'
echo "  placed a guest order (with Redis, its ERP sync job fails for good)"
req POST "/orders" '{"productIds":[999]}'
echo "  ordered a product that does not exist (the command fails)"
req GET "/orders"
req GET "/orders/lines"
echo "  listed every order line, a product read per line (an N+1 on purpose)"
req GET "/orders/1/receipt"
req GET "/orders/1/receipt?format=xml"
req GET "/orders/1/receipt?format=pdf"
echo "  rendered receipts (html, xml, and a pdf there is no template for)"

# ==========================================
# Reports: dumps, the scheduler, a slow query
# ==========================================
echo ""
echo -e "${YELLOW}[reports] exports, a backup, the sales report${NC}"
req GET "/reports/exports/users" "" "$ADMIN"
req GET "/reports/exports/products?format=csv" "" "$ADMIN"
req GET "/reports/exports/orders?format=json" "" "$ADMIN"
req GET "/reports/exports/secrets" "" "$ADMIN"
req POST "/reports/backup" "" "$ADMIN"
req GET "/reports/exports/users" "" "$MEMBER"
echo "  exported three tables, one that is not exportable, backed up, and was refused once"
req POST "/reports/sales/run" '{}' "$ADMIN"
req POST "/reports/sales/run" '{"failOnPurpose":true}' "$ADMIN"
echo "  ran the sales report cron job now (completed, then failed on purpose)"
req GET "/status/slow-query"
echo "  ran a slow SQL query"

# ==========================================
# GraphQL: operations, N+1, errors
# ==========================================
echo ""
echo -e "${MAGENTA}[graphql] operations, N+1, errors${NC}"
gql '{"query":"query GetUsers { users { id name email } }","operationName":"GetUsers"}'
gql '{"query":"query GetUser($id: ID!) { user(id: $id) { id name } }","operationName":"GetUser","variables":{"id":"1"}}'
gql '{"query":"query GetProducts { products { id name price } }","operationName":"GetProducts"}'
gql '{"query":"{ users { id } }"}'
gql '{"query":"{ products(limit: 2) { id price } }"}'
gql '{"query":"query Search { search(term: \"graphql\") { id title } }","operationName":"Search"}'
gql "{\"query\":\"mutation CreateUser(\$input: CreateUserInput!) { createUser(createUserInput: \$input) { id name } }\",\"operationName\":\"CreateUser\",\"variables\":{\"input\":{\"name\":\"GraphQL $RUN\",\"email\":\"graphql-$RUN@example.com\"}}}"
gql '{"query":"mutation UpdateProduct($id: ID!, $input: UpdateProductInput!) { updateProduct(id: $id, input: $input) { id } }","operationName":"UpdateProduct","variables":{"id":"1","input":{"price":31.99}}}'
gql '{"query":"mutation { placeOrder(items: [\"1\", \"3\"], userId: \"1\") { id total } }"}'
gql '{"query":"query Deep { users { id posts { id title author { name } comments { text } } } }","operationName":"Deep"}'
gql '{"query":"query OrdersDeep { orders { id items { quantity product { name } } } }","operationName":"OrdersDeep"}'
gql '{"query":"{ users { invalidField } }"}'
gql '{"query":"query Bad($id: ID!) { user(id: $id) { name } }","operationName":"Bad"}'
gql '{"query":"{ user(id: \"999\") { name } }"}'
gql '{"query":"{ syntax error }"}'
echo "  queries, mutations, two N+1 shapes and four errors sent"

# ==========================================
# Microservice and gateway: TCP messages, Socket.IO events
# ==========================================
echo ""
echo -e "${CYAN}[messaging] the pricing microservice and the stock gateway${NC}"
req GET "/pricing/1?quantity=2"
req GET "/pricing/3?quantity=5"
req GET "/pricing/999"
echo "  asked for two quotes and one for a product that does not exist (TCP, with an event each)"
# The example's own socket.io-client, resolved from this script's directory.
if (cd "$(dirname "$0")" && BASE_URL="$BASE_URL" node -e "
const { io } = require('socket.io-client');
const socket = io(process.env.BASE_URL + '/stock', { transports: ['websocket'], forceNew: true });
const done = (code) => { socket.close(); process.exit(code); };
socket.on('connect_error', () => done(1));
socket.on('connect', async () => {
  await socket.emitWithAck('stock.watch', { productId: 1 });
  await socket.emitWithAck('stock.watch', { productId: 2 });
  socket.once('exception', () => done(0));
  socket.emit('stock.reserve', { productId: 1, quantity: 3 });
});
setTimeout(() => done(1), 5000);
"); then
  echo "  watched stock twice and was refused a reservation (Socket.IO)"
else
  echo "  the stock gateway did not answer: run npm install in example/ first"
fi

# ==========================================
# Redis: jobs and commands, when the app has it
# ==========================================
echo ""
echo -e "${RED}[redis] BullMQ jobs and Redis commands${NC}"
if [ "$(watcher_state redis)" = "recording" ]; then
  req GET "/products/views/recent"
  req GET "/products/views/counts"
  echo "  read the view counters (the orders above queued invoice, ERP and reminder jobs)"
  # The ERP sync fails once and is retried after 500 ms; give the worker time.
  sleep 2
else
  echo "  skipped: the app runs without REDIS_URL, so jobs and Redis stay waiting"
fi

# ==========================================
# Done - fetch stats
# ==========================================
echo ""
echo "========================================"
echo "Done! Fetching stats..."
echo "========================================"
sleep 1

curl -s "$API/stats" | python3 -c "
import json, sys
try:
    body = json.load(sys.stdin)
    if 'data' not in body:
        # An error body parses as JSON too. Saying so beats a table of zeros.
        raise SystemExit(f'NestLens did not answer with stats: {body}')
    data = body['data']
    by_type = data.get('byType', {})
    print(f'''
Summary:
  Total entries: {data.get('total', 0)}

  By Type:
    Requests:      {by_type.get('request', 0):>4}    Queries:       {by_type.get('query', 0):>4}    GraphQL:       {by_type.get('graphql', 0):>4}
    Exceptions:    {by_type.get('exception', 0):>4}    Logs:          {by_type.get('log', 0):>4}    Jobs:          {by_type.get('job', 0):>4}
    Schedule:      {by_type.get('schedule', 0):>4}    Batch:         {by_type.get('batch', 0):>4}    Command:       {by_type.get('command', 0):>4}
    Cache:         {by_type.get('cache', 0):>4}    Redis:         {by_type.get('redis', 0):>4}    Model:         {by_type.get('model', 0):>4}
    HTTP Client:   {by_type.get('http-client', 0):>4}    Mail:          {by_type.get('mail', 0):>4}    Notification:  {by_type.get('notification', 0):>4}
    Event:         {by_type.get('event', 0):>4}    View:          {by_type.get('view', 0):>4}    Gate:          {by_type.get('gate', 0):>4}
    Dump:          {by_type.get('dump', 0):>4}    Message:       {by_type.get('message', 0):>4}    WebSocket:     {by_type.get('websocket', 0):>4}
''')
except Exception as e:
    print(f'Could not parse stats: {e}')
"

echo "Dashboard: $BASE_URL$NESTLENS_PATH"

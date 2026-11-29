#!/usr/bin/env bash
# Builds what the real-driver suites read, in a directory of its own:
#
#   drivers/       pg and mysql2, handed to TypeORM as its driver
#   prisma-*/      generated Prisma installs: 6.19 on its Rust query engine and
#                  with engineType = "client", and 7, on SQLite and on Postgres
#
# and prints the environment those suites look for, as KEY=value lines (CI
# appends them to $GITHUB_ENV). Nothing is written inside the repository.
#
#   scripts/setup-real-drivers.sh <dir> <postgres url for Prisma> <postgres urls> <mysql urls>
#
# The Postgres URL for Prisma names a server where this may create databases.
set -euo pipefail
export PRISMA_HIDE_UPDATE_MESSAGE=1

dir=$1
prisma_postgres=$2
postgres_urls=$3
mysql_urls=$4

prisma6=6.19.3
prisma7=7.10.1

mkdir -p "$dir"

(
  mkdir -p "$dir/drivers" && cd "$dir/drivers"
  echo '{"name":"real-drivers","private":true}' > package.json
  npm install --silent --no-audit --no-fund pg@8 mysql2@3 > /dev/null
) &

# install <name> <prisma version> <sqlite|postgresql> <rust|client> <url>
install() {
  local name=$1 version=$2 provider=$3 engine=$4 url=$5
  local target="$dir/$name" major=${2%%.*} adapter="" engine_line="" url_line=""
  mkdir -p "$target/prisma" && cd "$target"
  echo '{"name":"real-prisma","private":true}' > package.json

  if [ "$engine" = client ] || [ "$major" = 7 ]; then
    if [ "$provider" = sqlite ]; then adapter="@prisma/adapter-better-sqlite3@$version"
    else adapter="@prisma/adapter-pg@$version"; fi
  fi
  [ "$engine" = client ] && [ "$major" = 6 ] && engine_line='engineType = "client"'

  if [ "$major" = 7 ]; then
    printf "import { defineConfig } from 'prisma/config';\nexport default defineConfig({ schema: 'prisma/schema.prisma', datasource: { url: '%s' } });\n" "$url" > prisma.config.ts
  else
    url_line="url = \"$url\""
  fi

  cat > prisma/schema.prisma <<SCHEMA
generator client {
  provider = "prisma-client-js"
  $engine_line
}
datasource db {
  provider = "$provider"
  $url_line
}
model User {
  id    Int     @id @default(autoincrement())
  email String  @unique
  name  String?
}
SCHEMA

  npm install --silent --no-audit --no-fund "prisma@$version" "@prisma/client@$version" $adapter > /dev/null
  if [ "$major" = 7 ]; then npx prisma db push > /dev/null; else npx prisma db push --skip-generate > /dev/null; fi
  npx prisma generate > /dev/null
  if [ "$provider" = postgresql ]; then echo "$url" > database-url; fi
}

base=${prisma_postgres%/*}
wait

# The Postgres databases the two Postgres installs push their schema into.
node -e "
  const { Client } = require('$dir/drivers/node_modules/pg');
  (async () => {
    const client = new Client({ connectionString: '$prisma_postgres' });
    await client.connect();
    for (const name of ['nestlens_prisma6', 'nestlens_prisma7']) {
      await client.query('DROP DATABASE IF EXISTS ' + name);
      await client.query('CREATE DATABASE ' + name);
    }
    await client.end();
  })().catch((error) => { console.error(error); process.exit(1); });
"

(install prisma6-sqlite "$prisma6" sqlite rust "file:../dev.db") &
(install prisma6c-sqlite "$prisma6" sqlite client "file:../dev.db") &
(install prisma7-sqlite "$prisma7" sqlite client "file:./dev.db") &
(install prisma6-postgres "$prisma6" postgresql rust "$base/nestlens_prisma6") &
(install prisma7-postgres "$prisma7" postgresql client "$base/nestlens_prisma7") &
wait

echo "NESTLENS_PRISMA_DIRS=$dir/prisma6-sqlite:$dir/prisma6c-sqlite:$dir/prisma7-sqlite:$dir/prisma6-postgres:$dir/prisma7-postgres"
echo "NESTLENS_SQL_DRIVERS=$dir/drivers"
echo "NESTLENS_POSTGRES_URLS=$postgres_urls"
echo "NESTLENS_MYSQL_URLS=$mysql_urls"

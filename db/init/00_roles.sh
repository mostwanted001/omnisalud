#!/bin/bash
set -euo pipefail
psql -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname "$POSTGRES_DB" <<-EOSQL
  DO \$\$
  BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'omnisalud_app') THEN
      CREATE ROLE omnisalud_app LOGIN PASSWORD '${APP_DB_PASSWORD}'
        NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS;
    END IF;
  END
  \$\$;
  -- Cerrado por defecto: solo los roles con GRANT explícito pueden conectarse o crear tablas temporales
  REVOKE CONNECT, TEMPORARY ON DATABASE "$POSTGRES_DB" FROM PUBLIC;
  GRANT CONNECT ON DATABASE "$POSTGRES_DB" TO omnisalud_app;
EOSQL
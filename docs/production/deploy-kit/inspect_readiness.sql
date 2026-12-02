-- Read-only readiness inspection: catalog and migration-ledger facts only. No application row is read.
-- Run as postgres inside the database container:  psql -X -d nook -f inspect_readiness.sql
BEGIN TRANSACTION READ ONLY;
SELECT current_database() AS database, current_setting('server_version') AS version, current_setting('timezone') AS timezone,
       current_setting('ssl') AS ssl, system_identifier FROM pg_control_system();
SELECT rolname, rolsuper, rolcreatedb, rolcreaterole, rolreplication, rolbypassrls, rolcanlogin
  FROM pg_roles WHERE rolname = 'postgres' OR rolname LIKE 'nook%' ORDER BY rolname;
SELECT line_number, type, database, user_name, address, auth_method, error FROM pg_hba_file_rules ORDER BY line_number;
SELECT pg_get_userbyid(datdba) AS database_owner FROM pg_database WHERE datname = current_database();
SELECT count(*) AS public_tables FROM pg_tables WHERE schemaname = 'public';
SELECT to_regclass('public._prisma_migrations') IS NOT NULL AS has_ledger \gset
\if :has_ledger
  SELECT count(*) FILTER (WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL) AS applied,
         count(*) FILTER (WHERE finished_at IS NULL AND rolled_back_at IS NULL) AS unfinished FROM public._prisma_migrations;
  SELECT migration_name FROM public._prisma_migrations ORDER BY migration_name COLLATE "C";
\endif
ROLLBACK;

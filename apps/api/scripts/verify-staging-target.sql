\set ON_ERROR_STOP on
-- The operator must connect with sslmode=verify-full and verify TLS in psql.
-- Neon terminates TLS at its proxy, so pg_stat_ssl cannot attest client TLS.
-- Both identities must come from reviewed pins, never the connection under test.
SELECT current_database() = 'founders_lens_staging'
  AND NOT pg_catalog.pg_is_in_recovery()
  AND system_identifier::text || ':' || d.oid::text = :'expected_identity'
  AND system_identifier::text <> split_part(:'authority_identity', ':', 1)
  AND :'authority_identity' ~ '^[1-9][0-9]{0,19}:[1-9][0-9]{0,9}$'
  AND to_regnamespace('authority') IS NULL AS target_verified
FROM pg_catalog.pg_control_system(), pg_catalog.pg_database d
WHERE d.datname = current_database()
\gset

\if :target_verified
\else
  \echo STAGING_PRIMARY_TARGET_DENIED
  SELECT 1 / 0;
\endif

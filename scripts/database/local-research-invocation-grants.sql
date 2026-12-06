-- Isolated local execution login. The routine owner needs cluster identity for connection binding.
DO $$
DECLARE
  routine_owner name;
BEGIN
  SELECT pg_get_userbyid(proowner) INTO STRICT routine_owner
  FROM pg_proc WHERE oid =
    'm07_research.authorize_invocation(uuid,uuid,uuid,text,integer,text,timestamptz)'::regprocedure;
  EXECUTE format('GRANT EXECUTE ON FUNCTION pg_catalog.pg_control_system() TO %I', routine_owner);
END;
$$;
GRANT USAGE ON SCHEMA m07_research TO fl_research_worker;
GRANT EXECUTE ON FUNCTION m07_research.authorize_invocation(uuid, uuid, uuid, text, integer, text, timestamptz),
  m07_research.observe_usage(uuid, uuid, uuid, text, integer, text, timestamptz, integer)
  TO fl_research_worker;

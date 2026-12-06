-- Run with the operator connection after the restricted login has been created.
BEGIN;
DO $verify$
DECLARE other_database name;
BEGIN
  IF current_database() NOT IN ('founders_lens_dev_local','founders_lens_m05_e2e_test') THEN
    RAISE EXCEPTION 'Unexpected memory review target';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='fl_memory_review' AND rolcanlogin AND NOT rolinherit
    AND NOT rolsuper AND NOT rolcreatedb AND NOT rolcreaterole AND NOT rolreplication AND NOT rolbypassrls)
    OR EXISTS (SELECT 1 FROM pg_auth_members WHERE member='fl_memory_review'::regrole) THEN
    RAISE EXCEPTION 'Unrestricted memory review login';
  END IF;
  -- These isolated clusters need no public connection or temporary schema access.
  FOR other_database IN SELECT datname FROM pg_database WHERE datallowconn AND datname <> current_database() LOOP
    EXECUTE format('REVOKE CONNECT ON DATABASE %I FROM PUBLIC, fl_memory_review',other_database);
  END LOOP;
  EXECUTE format('REVOKE TEMPORARY ON DATABASE %I FROM PUBLIC, fl_memory_review',current_database());
  EXECUTE format('GRANT CONNECT ON DATABASE %I TO fl_memory_review',current_database());
END
$verify$;
GRANT USAGE ON SCHEMA public TO fl_memory_review;
GRANT USAGE ON SCHEMA p9_context TO fl_memory_review;
GRANT EXECUTE ON FUNCTION p9_context.approved_revision_lineage(uuid,uuid) TO fl_memory_review;
GRANT EXECUTE ON FUNCTION pg_catalog.pg_control_system() TO fl_memory_review;
GRANT SELECT (id,"clerkSubject","clerkInstanceId","subjectKey","subjectKeyVersion",status), UPDATE ("updatedAt")
  ON public."UserAccount" TO fl_memory_review;
GRANT SELECT (id,"ownerId",status,"contextEpoch"), UPDATE ("contextEpoch") ON public."Idea" TO fl_memory_review;
GRANT SELECT (id,kind,"ideaId","clerkInstanceId","ownerSubjectKey","subjectKeyVersion") ON public."DataOperation" TO fl_memory_review;
GRANT SELECT (id,"clerkInstanceId","subjectKey","subjectKeyVersion") ON public."IdentityTombstone" TO fl_memory_review;
GRANT SELECT (id,"ideaId",status) ON public."Conversation" TO fl_memory_review;
GRANT SELECT (id,"ideaId","conversationId",role) ON public."Message" TO fl_memory_review;
GRANT SELECT (id,"ideaId","sourceMessageId","targetMemoryId","expectedMemoryVersion",kind,candidate,version,status,
  "createdAt","reviewedById","reviewedAt","resultMemoryId"),
  UPDATE (version,status,"reviewedById","reviewedAt","resultMemoryId") ON public."MemoryProposal" TO fl_memory_review;
GRANT SELECT (id,"ideaId",kind,status,"currentVersion","currentContent","createdAt"),
  INSERT (id,"ideaId",kind,"currentContent","updatedAt"),
  UPDATE ("currentVersion","currentContent","updatedAt",status) ON public."ConfirmedMemory" TO fl_memory_review;
GRANT SELECT (id,"memoryId",version,content,provenance,"actorId","createdAt",reason),
  INSERT (id,"memoryId",version,content,provenance,"actorId",reason) ON public."MemoryRevision" TO fl_memory_review;
GRANT SELECT ("accountId","operationType","targetScope",key,"requestFingerprint","algorithmVersion",status,"responseStatus","responseRef","expiresAt"),
  INSERT (id,"accountId","operationType","targetScope",key,"requestFingerprint","algorithmVersion",status,"responseStatus","responseRef","createdAt","expiresAt")
  ON public."IdempotencyRecord" TO fl_memory_review;
COMMIT;

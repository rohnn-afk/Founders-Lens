-- Operator-only additive grants for three fresh, restricted LOGIN roles.
-- Run with psql over sslmode=verify-full after comparing migration checksums.
-- Supply expected_identity and authority_identity from the reviewed runtime pins.
-- pg_control_system() is used solely for the physical target identity check.
-- Narrow UPDATE grants on lock-only rows allow PostgreSQL row locks.
\set ON_ERROR_STOP on
BEGIN;
SET LOCAL search_path = pg_catalog, public, pg_temp;
\ir ../../apps/api/scripts/verify-staging-target.sql
DO $guard$
BEGIN
  IF (SELECT count(*) FROM pg_roles WHERE rolname IN
      ('fl_p7_idea_create', 'fl_idea_edit', 'fl_staging_conversation_write')
      AND rolcanlogin AND NOT (rolinherit OR rolsuper OR rolcreaterole OR rolcreatedb OR rolreplication OR rolbypassrls)) <> 3
     OR EXISTS (SELECT 1 FROM pg_auth_members WHERE member IN
      (SELECT oid FROM pg_roles WHERE rolname IN ('fl_p7_idea_create', 'fl_idea_edit', 'fl_staging_conversation_write'))) THEN
    RAISE EXCEPTION 'Unexpected staging writer role privileges';
  END IF;
END
$guard$;
GRANT CONNECT ON DATABASE founders_lens_staging TO fl_p7_idea_create;
GRANT USAGE ON SCHEMA public TO fl_p7_idea_create;
GRANT EXECUTE ON FUNCTION pg_catalog.pg_control_system() TO fl_p7_idea_create;

GRANT SELECT (id,status,"clerkSubject","clerkInstanceId","subjectKey","subjectKeyVersion")
  ON "UserAccount" TO fl_p7_idea_create;
GRANT UPDATE ("updatedAt") ON "UserAccount" TO fl_p7_idea_create;
GRANT SELECT (id,kind,"clerkInstanceId","ownerSubjectKey","subjectKeyVersion","ideaId")
  ON "DataOperation" TO fl_p7_idea_create;
GRANT SELECT (id,"clerkInstanceId","subjectKey","subjectKeyVersion")
  ON "IdentityTombstone" TO fl_p7_idea_create;

GRANT SELECT (id,"ownerId",status,title,summary,version,"createdAt","updatedAt") ON "Idea" TO fl_p7_idea_create;
GRANT UPDATE ("updatedAt") ON "Idea" TO fl_p7_idea_create;
GRANT INSERT (id,"ownerId",title,summary,"contextEpoch",status,version,"createdAt","updatedAt")
  ON "Idea" TO fl_p7_idea_create;

GRANT SELECT (id,"accountId","operationType","targetScope",key,"requestFingerprint","algorithmVersion",status,
  "responseStatus","responseRef","expiresAt") ON "IdempotencyRecord" TO fl_p7_idea_create;
GRANT INSERT (id,"accountId","operationType","targetScope",key,"requestFingerprint","algorithmVersion",status,
  "responseStatus","responseRef","createdAt","expiresAt") ON "IdempotencyRecord" TO fl_p7_idea_create;
GRANT UPDATE ("requestFingerprint","responseRef",status,"responseStatus","expiresAt")
  ON "IdempotencyRecord" TO fl_p7_idea_create;

GRANT CONNECT ON DATABASE founders_lens_staging TO fl_idea_edit;
GRANT USAGE ON SCHEMA public TO fl_idea_edit;
GRANT EXECUTE ON FUNCTION pg_catalog.pg_control_system() TO fl_idea_edit;

GRANT SELECT (id,status,"clerkSubject","clerkInstanceId","subjectKey","subjectKeyVersion")
  ON "UserAccount" TO fl_idea_edit;
GRANT UPDATE ("updatedAt") ON "UserAccount" TO fl_idea_edit;
GRANT SELECT (id,kind,"clerkInstanceId","ownerSubjectKey","subjectKeyVersion","ideaId")
  ON "DataOperation" TO fl_idea_edit;
GRANT SELECT (id,"clerkInstanceId","subjectKey","subjectKeyVersion")
  ON "IdentityTombstone" TO fl_idea_edit;
GRANT SELECT (id,"ownerId",status,title,summary,version,"createdAt","updatedAt") ON "Idea" TO fl_idea_edit;
GRANT UPDATE (title,summary,version,"updatedAt") ON "Idea" TO fl_idea_edit;

GRANT CONNECT ON DATABASE founders_lens_staging TO fl_staging_conversation_write;
GRANT USAGE ON SCHEMA public TO fl_staging_conversation_write;
GRANT EXECUTE ON FUNCTION pg_catalog.pg_control_system() TO fl_staging_conversation_write;
GRANT SELECT (id,status,"clerkSubject","clerkInstanceId","subjectKey","subjectKeyVersion") ON "UserAccount" TO fl_staging_conversation_write;
GRANT UPDATE ("updatedAt") ON "UserAccount" TO fl_staging_conversation_write;
GRANT SELECT (id,kind,"clerkInstanceId","ownerSubjectKey","subjectKeyVersion","ideaId") ON "DataOperation" TO fl_staging_conversation_write;
GRANT SELECT (id,"clerkInstanceId","subjectKey","subjectKeyVersion") ON "IdentityTombstone" TO fl_staging_conversation_write;
GRANT SELECT (id,"ownerId",status,title,summary,version,"createdAt","updatedAt") ON "Idea" TO fl_staging_conversation_write;
GRANT UPDATE ("updatedAt") ON "Idea" TO fl_staging_conversation_write;

GRANT SELECT (id,"ideaId",title,status,"metadataVersion","proactiveResearch","nextSequence","createdAt","updatedAt")
  ON "Conversation" TO fl_staging_conversation_write;
GRANT INSERT (id,"ideaId",title,status,"metadataVersion","proactiveResearch","nextSequence","createdAt","updatedAt")
  ON "Conversation" TO fl_staging_conversation_write;
GRANT UPDATE ("nextSequence","updatedAt") ON "Conversation" TO fl_staging_conversation_write;

GRANT SELECT (id,"ideaId","conversationId",sequence,role,content,"contentSchemaVersion","clientSubmissionKey",
  "submissionSha256","generationAttemptId","createdAt") ON "Message" TO fl_staging_conversation_write;
GRANT INSERT (id,"ideaId","conversationId",sequence,role,content,"clientSubmissionKey","submissionSha256","createdAt")
  ON "Message" TO fl_staging_conversation_write;
GRANT SELECT (id,"conversationId","triggerMessageId","selectedAt",status) ON "GenerationAttempt" TO fl_staging_conversation_write;
GRANT SELECT (id,"accountId","operationType","targetScope",key,"requestFingerprint","algorithmVersion",status,
  "responseStatus","responseRef") ON "IdempotencyRecord" TO fl_staging_conversation_write;
GRANT INSERT (id,"accountId","operationType","targetScope",key,"requestFingerprint","algorithmVersion",status,
  "responseStatus","responseRef","createdAt","expiresAt") ON "IdempotencyRecord" TO fl_staging_conversation_write;

COMMIT;

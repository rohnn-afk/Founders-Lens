GRANT USAGE ON SCHEMA public,m07_research TO fl_research_dispatch;
GRANT EXECUTE ON FUNCTION pg_catalog.pg_control_system() TO fl_research_dispatch;
GRANT SELECT (id,"ideaId",status,budget,"deadlineAt") ON public."ResearchJob" TO fl_research_dispatch;
GRANT SELECT (id,"ownerId",status) ON public."Idea" TO fl_research_dispatch;
GRANT SELECT (id,"clerkInstanceId","subjectKey","subjectKeyVersion",status)
  ON public."UserAccount" TO fl_research_dispatch;
GRANT SELECT (id,"clerkInstanceId","subjectKey","subjectKeyVersion") ON public."IdentityTombstone" TO fl_research_dispatch;
GRANT SELECT (kind,"ideaId","clerkInstanceId","ownerSubjectKey","subjectKeyVersion")
  ON public."DataOperation" TO fl_research_dispatch;
CREATE OR REPLACE VIEW m07_research.dispatch_outbox WITH (security_barrier=true) AS
  SELECT id,kind,"aggregateType","aggregateId",payload,status,"claimEpoch","dispatchAttempts","nextAttemptAt",
    "leaseUntil","publishedAt","createdAt","lastErrorCode"
  FROM public."OutboxEvent" WHERE kind='research.requested' AND "aggregateType"='research-job'
  WITH LOCAL CHECK OPTION;
REVOKE ALL ON m07_research.dispatch_outbox FROM PUBLIC;
GRANT SELECT (id,kind,"aggregateType","aggregateId",payload,status,"claimEpoch","dispatchAttempts","nextAttemptAt",
  "leaseUntil","publishedAt","createdAt","lastErrorCode"),
  UPDATE (status,"claimEpoch","dispatchAttempts","nextAttemptAt","leaseUntil","publishedAt","lastErrorCode")
  ON m07_research.dispatch_outbox TO fl_research_dispatch;

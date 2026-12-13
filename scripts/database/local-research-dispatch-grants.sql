GRANT USAGE ON SCHEMA public TO fl_research_dispatch;
GRANT EXECUTE ON FUNCTION pg_catalog.pg_control_system() TO fl_research_dispatch;
GRANT SELECT (id,"ideaId",status,budget,"deadlineAt") ON public."ResearchJob" TO fl_research_dispatch;
GRANT SELECT (id,"ownerId",status) ON public."Idea" TO fl_research_dispatch;
GRANT SELECT (id,"clerkInstanceId","subjectKey","subjectKeyVersion",status)
  ON public."UserAccount" TO fl_research_dispatch;
GRANT SELECT (id,"clerkInstanceId","subjectKey","subjectKeyVersion") ON public."IdentityTombstone" TO fl_research_dispatch;
GRANT SELECT (kind,"ideaId","clerkInstanceId","ownerSubjectKey","subjectKeyVersion")
  ON public."DataOperation" TO fl_research_dispatch;
GRANT SELECT (id,kind,"aggregateType","aggregateId",payload,status,"claimEpoch","dispatchAttempts","nextAttemptAt",
  "leaseUntil","publishedAt","createdAt","lastErrorCode"),
  UPDATE (status,"claimEpoch","dispatchAttempts","nextAttemptAt","leaseUntil","publishedAt","lastErrorCode")
  ON public."OutboxEvent" TO fl_research_dispatch;

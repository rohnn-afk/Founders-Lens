GRANT USAGE ON SCHEMA public TO fl_validation;
GRANT EXECUTE ON FUNCTION pg_catalog.pg_control_system() TO fl_validation;
GRANT SELECT (id,status,"clerkSubject","clerkInstanceId","subjectKey","subjectKeyVersion"),
  UPDATE ("updatedAt") ON public."UserAccount" TO fl_validation;
GRANT SELECT (id,"ownerId",status,title,summary,version,"createdAt","updatedAt"),
  UPDATE ("updatedAt") ON public."Idea" TO fl_validation;
GRANT SELECT (id,kind,"ideaId","clerkInstanceId","ownerSubjectKey","subjectKeyVersion")
  ON public."DataOperation" TO fl_validation;
GRANT SELECT (id,"clerkInstanceId","subjectKey","subjectKeyVersion") ON public."IdentityTombstone" TO fl_validation;
GRANT SELECT (id,"ideaId") ON public."EvidenceRecord" TO fl_validation;
GRANT SELECT (id,"ideaId","experimentId",observation,interpretation,"evidenceLinksRecorded","createdAt"),
  INSERT (id,"ideaId","experimentId",observation,interpretation,"approvedById","evidenceLinksRecorded","createdAt"),
  UPDATE (id) ON public."Learning" TO fl_validation;
GRANT SELECT ("learningId","ideaId","evidenceId"), INSERT ("learningId","ideaId","evidenceId")
  ON public."LearningEvidence" TO fl_validation;
GRANT SELECT (id,"ideaId",statement,status,version,"createdAt"),
  INSERT (id,"ideaId",statement,"createdAt","updatedAt"),
  UPDATE (statement,status,version,"updatedAt") ON public."Assumption" TO fl_validation;
GRANT SELECT (id,"ideaId","assumptionId",hypothesis,plan,"successCriteria",status,version,"createdAt"),
  INSERT (id,"ideaId","assumptionId",hypothesis,plan,"successCriteria","createdAt","updatedAt"),
  UPDATE (hypothesis,plan,status,version,"updatedAt","acceptedAt","completedAt") ON public."Experiment" TO fl_validation;
GRANT SELECT ("ideaId","assumptionId","evidenceId",relationship,"createdAt"),
  INSERT ("ideaId","assumptionId","evidenceId",relationship,"createdAt"), DELETE
  ON public."AssumptionEvidence" TO fl_validation;
REVOKE UPDATE ("algorithmVersion","requestFingerprint","responseStatus","responseRef",status,"expiresAt")
  ON public."IdempotencyRecord" FROM fl_validation;
GRANT SELECT (id,"accountId","operationType","targetScope",key,"algorithmVersion","requestFingerprint","responseStatus","responseRef",status,"expiresAt"),
  INSERT (id,"accountId","operationType","targetScope",key,"algorithmVersion","requestFingerprint","responseStatus","responseRef",status,"expiresAt","createdAt")
  ON public."IdempotencyRecord" TO fl_validation;

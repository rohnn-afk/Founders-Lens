GRANT USAGE ON SCHEMA public TO fl_research_admission;
GRANT EXECUTE ON FUNCTION pg_catalog.pg_control_system() TO fl_research_admission;
GRANT SELECT (id,status,"clerkSubject","clerkInstanceId","subjectKey","subjectKeyVersion"),
  UPDATE ("updatedAt") ON public."UserAccount" TO fl_research_admission;
GRANT SELECT (id,"ownerId",status,title,summary,version,"createdAt","updatedAt"),
  UPDATE ("updatedAt") ON public."Idea" TO fl_research_admission;
GRANT SELECT (id,kind,"ideaId","clerkInstanceId","ownerSubjectKey","subjectKeyVersion")
  ON public."DataOperation" TO fl_research_admission;
GRANT SELECT (id,"clerkInstanceId","subjectKey","subjectKeyVersion") ON public."IdentityTombstone" TO fl_research_admission;
GRANT SELECT (id,"ideaId",status,"proactiveResearch") ON public."Conversation" TO fl_research_admission;
GRANT SELECT (id,"ideaId","conversationId",role) ON public."Message" TO fl_research_admission;
GRANT SELECT (id,"ideaId",status,"createdAt","dedupeKey",query,budget,"errorCode"),
  INSERT (id,"ideaId","triggerMessageId",query,"dedupeKey",budget,"deadlineAt","createdAt")
  ON public."ResearchJob" TO fl_research_admission;
GRANT SELECT (id,"accountId","operationType",provider,"reservationState","reservedUnits","measuredUnits",unit,"occurredAt"),
  INSERT (id,"accountId","operationType",provider,"reservationId","reservedUnits","measuredUnits",unit,"reconciliationKey","occurredAt")
  ON public."UsageLedger" TO fl_research_admission;
GRANT SELECT (id), INSERT (id,kind,"aggregateType","aggregateId",payload,"createdAt","nextAttemptAt")
  ON public."OutboxEvent" TO fl_research_admission;
GRANT SELECT (id,"accountId","operationType","targetScope",key,"algorithmVersion","requestFingerprint","responseStatus","responseRef",status,"expiresAt"),
  INSERT (id,"accountId","operationType","targetScope",key,"algorithmVersion","requestFingerprint","responseStatus","responseRef",status,"expiresAt","createdAt"),
  UPDATE ("algorithmVersion","requestFingerprint","responseStatus","responseRef",status,"expiresAt")
  ON public."IdempotencyRecord" TO fl_research_admission;
GRANT SELECT (id,"ideaId","researchJobId","createdAt",finding,origin,trust,"sourceLocator","sourceTitle","sourcePublisher",
  "sourceObservedAt","retrievedAt",geography,"periodStart","periodEnd",limitations)
  ON public."EvidenceRecord" TO fl_research_admission;

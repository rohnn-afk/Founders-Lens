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
GRANT USAGE ON SCHEMA public,m07_research TO fl_research_worker;
GRANT EXECUTE ON FUNCTION pg_catalog.pg_control_system() TO fl_research_worker;
GRANT SELECT (id,"ideaId",status,budget,"deadlineAt","leaseUntil") ON public."ResearchJob" TO fl_research_worker;
GRANT SELECT (id,"ownerId",status) ON public."Idea" TO fl_research_worker;
GRANT SELECT (id,"clerkInstanceId","subjectKey","subjectKeyVersion",status)
  ON public."UserAccount" TO fl_research_worker;
GRANT EXECUTE ON FUNCTION m07_research.authorize_invocation(uuid, uuid, uuid, text, integer, text, timestamptz),
  m07_research.observe_usage(uuid, uuid, uuid, text, integer, text, timestamptz, integer)
  TO fl_research_worker;

-- Provisioned only on disposable and isolated development databases.
CREATE OR REPLACE FUNCTION m07_research.claim_job(
  p_account uuid, p_idea uuid, p_job uuid, p_claimant text, p_target text, p_clearance_until timestamptz
) RETURNS TABLE(epoch integer, "expiresAt" timestamptz)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
BEGIN
  IF session_user <> 'fl_research_worker' OR p_claimant IS NULL THEN RETURN; END IF;
  PERFORM 1 FROM public."UserAccount" WHERE id=p_account AND status='ACTIVE' FOR UPDATE;
  IF NOT FOUND THEN RETURN; END IF;
  PERFORM 1 FROM public."Idea" WHERE id=p_idea AND "ownerId"=p_account AND status='ACTIVE' FOR UPDATE;
  IF NOT FOUND THEN RETURN; END IF;
  UPDATE public."ResearchJob" j
  SET status='RUNNING', "startedAt"=coalesce(j."startedAt",clock_timestamp()),
    "leaseClaimant"=p_claimant, "leaseEpoch"=j."leaseEpoch"+1, "executionAttempts"=j."executionAttempts"+1,
    "lastHeartbeatAt"=clock_timestamp(),
    "leaseUntil"=least(j."deadlineAt",p_clearance_until,clock_timestamp()+interval '15 seconds')
  WHERE j.id=p_job AND j."ideaId"=p_idea AND j."deadlineAt">clock_timestamp()
    AND (j.status='QUEUED' OR (j.status='RUNNING' AND j."leaseUntil"<=clock_timestamp()))
    AND j."executionAttempts"<3 AND j.budget->>'profile'='synthetic-search-v1'
    AND EXISTS (SELECT 1 FROM public."UsageLedger" u WHERE u."reservationId"=j.id AND u."accountId"=p_account
      AND u."operationType"='RESEARCH' AND u.provider='synthetic-search-v1' AND u.unit='SEARCH'
      AND u."reconciliationKey"='research-v1:'||j.id::text)
    AND NOT EXISTS (SELECT 1 FROM public."ResearchProviderInvocation" r WHERE r."researchJobId"=j.id)
  RETURNING j."leaseEpoch",j."leaseUntil" INTO epoch,"expiresAt";
  IF NOT FOUND THEN RETURN; END IF;
  IF NOT m07_research.lock_execution(p_account,p_idea,p_job,p_claimant,epoch,p_target,p_clearance_until)
    THEN RAISE SQLSTATE 'P0724'; END IF;
  RETURN NEXT;
EXCEPTION WHEN SQLSTATE 'P0724' THEN
  -- Roll back the tentative claim if clearance expired while waiting for locks.
  RETURN;
END;
$$;

CREATE OR REPLACE FUNCTION m07_research.settle_job(p_account uuid,p_job uuid,p_release boolean)
RETURNS boolean
LANGUAGE plpgsql SET search_path = pg_catalog AS $$
DECLARE
  v_units smallint;
BEGIN
  SELECT "measuredUnits" INTO v_units FROM public."ResearchProviderInvocation" WHERE "researchJobId"=p_job;
  IF FOUND AND v_units IS NULL THEN RETURN false; END IF;
  IF v_units IS NULL AND NOT p_release THEN RETURN false; END IF;
  UPDATE public."UsageLedger" SET "reservationState"=CASE WHEN v_units IS NULL THEN 'RELEASED' ELSE 'SETTLED' END,
    "measuredUnits"=coalesce(v_units,0)
  WHERE "reservationId"=p_job AND "accountId"=p_account AND "operationType"='RESEARCH'
    AND provider='synthetic-search-v1' AND unit='SEARCH' AND "reconciliationKey"='research-v1:'||p_job::text
    AND "reservationState"='RESERVED' AND "reservedUnits"=1 AND "measuredUnits"=0;
  RETURN FOUND;
END;
$$;

CREATE OR REPLACE FUNCTION m07_research.publish_job(
  p_account uuid, p_idea uuid, p_job uuid, p_claimant text, p_epoch integer,
  p_target text, p_clearance_until timestamptz, p_outcome text, p_findings jsonb
) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE
  v_status public."ResearchStatus";
BEGIN
  IF NOT m07_research.lock_execution(p_account,p_idea,p_job,p_claimant,p_epoch,p_target,p_clearance_until)
    THEN RETURN false; END IF;
  IF p_outcome IS NULL OR p_outcome NOT IN ('succeeded','insufficient','invalid-result')
    OR jsonb_typeof(p_findings) IS DISTINCT FROM 'array' THEN RETURN false; END IF;
  IF (p_outcome='succeeded' AND jsonb_array_length(p_findings) NOT BETWEEN 1 AND 3)
    OR (p_outcome<>'succeeded' AND jsonb_array_length(p_findings)<>0) THEN RETURN false; END IF;
  IF EXISTS (SELECT 1 FROM jsonb_array_elements(p_findings) f
    WHERE jsonb_typeof(f->'finding') IS DISTINCT FROM 'string' OR jsonb_typeof(f->'limitations') IS DISTINCT FROM 'string'
      OR length(trim(f->>'finding')) NOT BETWEEN 1 AND 1500
      OR length(trim(f->>'limitations')) NOT BETWEEN 1 AND 500) THEN RETURN false; END IF;
  IF NOT EXISTS (SELECT 1 FROM public."ResearchProviderInvocation"
    WHERE "researchJobId"=p_job AND "leaseEpoch"=p_epoch AND "measuredUnits"=1)
    OR NOT m07_research.settle_job(p_account,p_job,false) THEN RETURN false; END IF;
  INSERT INTO public."EvidenceRecord" (id,"ideaId","researchJobId",origin,trust,finding,limitations)
    SELECT gen_random_uuid(),p_idea,p_job,'SYNTHETIC','UNASSESSED',f->>'finding',f->>'limitations'
    FROM jsonb_array_elements(p_findings) f;
  IF NOT m07_research.lock_execution(p_account,p_idea,p_job,p_claimant,p_epoch,p_target,p_clearance_until)
    THEN RAISE SQLSTATE 'P0724'; END IF;
  v_status := CASE p_outcome WHEN 'succeeded' THEN 'SUCCEEDED'::public."ResearchStatus"
    WHEN 'insufficient' THEN 'INSUFFICIENT_EVIDENCE'::public."ResearchStatus" ELSE 'FAILED'::public."ResearchStatus" END;
  UPDATE public."ResearchJob" SET status=v_status, "completedAt"=clock_timestamp(),
    "leaseUntil"=NULL,"leaseClaimant"=NULL,"errorCode"=CASE WHEN p_outcome='invalid-result' THEN 'INVALID_RESULT' END
  WHERE id=p_job;
  RETURN true;
EXCEPTION WHEN SQLSTATE 'P0724' THEN
  RETURN false;
END;
$$;

DROP FUNCTION IF EXISTS m07_research.recover_job(uuid,uuid,text);
CREATE OR REPLACE FUNCTION m07_research.recover_job(p_account uuid,p_job uuid,p_target text,p_clearance_until timestamptz)
RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE
  v_job public."ResearchJob"%ROWTYPE;
  v_idea uuid;
  v_target text;
  v_invoked boolean;
  v_settled boolean;
  v_cancelled boolean;
BEGIN
  IF session_user <> 'fl_research_worker' OR p_target IS NULL OR p_clearance_until IS NULL
    OR p_clearance_until <= clock_timestamp() THEN RETURN false; END IF;
  SELECT c.system_identifier::text || ':' || d.oid::text INTO v_target
  FROM pg_catalog.pg_control_system() c,pg_catalog.pg_database d WHERE d.datname=current_database();
  IF v_target IS DISTINCT FROM p_target THEN RETURN false; END IF;
  PERFORM 1 FROM public."UserAccount" WHERE id=p_account FOR UPDATE;
  IF NOT FOUND THEN RETURN false; END IF;
  SELECT i.id INTO v_idea FROM public."Idea" i JOIN public."ResearchJob" j ON j."ideaId"=i.id
    WHERE j.id=p_job AND i."ownerId"=p_account FOR UPDATE OF i;
  IF NOT FOUND THEN RETURN false; END IF;
  SELECT * INTO v_job FROM public."ResearchJob" WHERE id=p_job AND "ideaId"=v_idea FOR UPDATE;
  IF NOT FOUND OR p_clearance_until <= clock_timestamp() OR v_job.status NOT IN ('QUEUED','RUNNING')
    OR v_job.budget->>'profile' IS DISTINCT FROM 'synthetic-search-v1'
    OR NOT EXISTS (SELECT 1 FROM public."UsageLedger" u WHERE u."reservationId"=p_job AND u."accountId"=p_account
      AND u."operationType"='RESEARCH' AND u.provider='synthetic-search-v1' AND u.unit='SEARCH'
      AND u."reconciliationKey"='research-v1:'||p_job::text) THEN RETURN false; END IF;
  SELECT EXISTS (SELECT 1 FROM public."ResearchProviderInvocation" WHERE "researchJobId"=p_job) INTO v_invoked;
  SELECT EXISTS (SELECT 1 FROM public."UserAccount" a JOIN public."Idea" i ON i."ownerId"=a.id
    WHERE a.id=p_account AND i.id=v_idea AND (a.status<>'ACTIVE' OR i.status<>'ACTIVE'
      OR EXISTS (SELECT 1 FROM public."IdentityTombstone" t WHERE t."clerkInstanceId"=a."clerkInstanceId"
        AND t."subjectKey"=a."subjectKey" AND t."subjectKeyVersion"=a."subjectKeyVersion")
      OR EXISTS (SELECT 1 FROM public."DataOperation" d WHERE (d.kind='DELETE_IDEA' AND d."ideaId"=i.id)
        OR (d.kind='DELETE_ACCOUNT' AND (d."accountId"=a.id OR (d."clerkInstanceId"=a."clerkInstanceId"
          AND d."ownerSubjectKey"=a."subjectKey" AND d."subjectKeyVersion"=a."subjectKeyVersion")))))) INTO v_cancelled;
  IF NOT v_cancelled AND v_job."deadlineAt">clock_timestamp() THEN
    IF v_job.status='QUEUED' OR v_job."leaseUntil">clock_timestamp() THEN RETURN false; END IF;
    IF NOT v_invoked AND v_job."executionAttempts"<3 THEN
      UPDATE public."ResearchJob" SET status='QUEUED',"leaseUntil"=NULL,"leaseClaimant"=NULL WHERE id=p_job;
      IF p_clearance_until <= clock_timestamp() THEN RAISE SQLSTATE 'P0724'; END IF;
      RETURN true;
    END IF;
  END IF;
  v_settled := m07_research.settle_job(p_account,p_job,true);
  UPDATE public."ResearchJob" SET status=CASE WHEN v_cancelled THEN 'CANCELLED'::public."ResearchStatus"
      ELSE 'FAILED'::public."ResearchStatus" END,
    "completedAt"=clock_timestamp(),"leaseUntil"=NULL,"leaseClaimant"=NULL,
    "errorCode"=CASE WHEN v_cancelled THEN 'SCOPE_UNAVAILABLE'
      WHEN v_invoked AND NOT v_settled THEN 'PROVIDER_OUTCOME_UNKNOWN'
      WHEN v_invoked THEN 'PUBLICATION_UNAVAILABLE' ELSE 'EXECUTION_EXHAUSTED' END
  WHERE id=p_job;
  IF p_clearance_until <= clock_timestamp() THEN RAISE SQLSTATE 'P0724'; END IF;
  RETURN true;
EXCEPTION WHEN SQLSTATE 'P0724' THEN
  -- The function subtransaction rolls back both the job and ledger changes.
  RETURN false;
END;
$$;

REVOKE ALL ON FUNCTION m07_research.claim_job(uuid,uuid,uuid,text,text,timestamptz),
  m07_research.settle_job(uuid,uuid,boolean),
  m07_research.publish_job(uuid,uuid,uuid,text,integer,text,timestamptz,text,jsonb),
  m07_research.recover_job(uuid,uuid,text,timestamptz) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION m07_research.claim_job(uuid,uuid,uuid,text,text,timestamptz),
  m07_research.publish_job(uuid,uuid,uuid,text,integer,text,timestamptz,text,jsonb),
  m07_research.recover_job(uuid,uuid,text,timestamptz) TO fl_research_worker;

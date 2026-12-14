ALTER TYPE public."EvidenceOrigin" ADD VALUE 'SYNTHETIC';

ALTER TABLE public."ResearchJob" ADD COLUMN "leaseClaimant" varchar(63);

CREATE TABLE public."ResearchProviderInvocation" (
  "researchJobId" uuid PRIMARY KEY REFERENCES public."ResearchJob"(id) ON DELETE CASCADE,
  "leaseEpoch" integer NOT NULL CHECK ("leaseEpoch" > 0),
  "authorizedAt" timestamptz(3) NOT NULL DEFAULT clock_timestamp(),
  "measuredUnits" smallint,
  "observedAt" timestamptz(3),
  CHECK (
    ("measuredUnits" IS NULL AND "observedAt" IS NULL)
    OR ("measuredUnits" IS NOT NULL AND "measuredUnits" = 1
      AND "observedAt" IS NOT NULL AND "observedAt" >= "authorizedAt")
  )
);

REVOKE ALL ON public."ResearchProviderInvocation" FROM PUBLIC;

CREATE SCHEMA m07_research;
REVOKE ALL ON SCHEMA m07_research FROM PUBLIC;

CREATE FUNCTION m07_research.lock_execution(
  p_account uuid, p_idea uuid, p_job uuid, p_claimant text, p_epoch integer,
  p_target text, p_clearance_until timestamptz
) RETURNS boolean
LANGUAGE plpgsql SET search_path = pg_catalog AS $$
DECLARE
  v_job public."ResearchJob"%ROWTYPE;
  v_account public."UserAccount"%ROWTYPE;
  v_target text;
  v_now timestamptz;
BEGIN
  IF session_user <> 'fl_research_worker' OR p_claimant IS NULL OR p_epoch IS NULL
    OR p_target IS NULL OR p_clearance_until IS NULL THEN
    RETURN false;
  END IF;
  SELECT c.system_identifier::text || ':' || d.oid::text INTO v_target
  FROM pg_catalog.pg_control_system() c, pg_catalog.pg_database d
  WHERE d.datname = current_database();
  IF v_target IS DISTINCT FROM p_target THEN RETURN false; END IF;

  SELECT * INTO v_account FROM public."UserAccount" WHERE id = p_account AND status = 'ACTIVE' FOR UPDATE;
  IF NOT FOUND THEN RETURN false; END IF;
  PERFORM 1 FROM public."Idea" WHERE id = p_idea AND "ownerId" = p_account AND status = 'ACTIVE' FOR UPDATE;
  IF NOT FOUND THEN RETURN false; END IF;
  SELECT * INTO v_job FROM public."ResearchJob" WHERE id = p_job AND "ideaId" = p_idea FOR UPDATE;
  IF NOT FOUND THEN RETURN false; END IF;

  v_now := clock_timestamp();
  IF v_job.status <> 'RUNNING' OR v_job."leaseClaimant" IS DISTINCT FROM p_claimant
    OR v_job."leaseEpoch" <> p_epoch OR v_job."leaseUntil" IS NULL
    OR v_job."leaseUntil" <= v_now OR v_job."deadlineAt" <= v_now OR p_clearance_until <= v_now THEN
    RETURN false;
  END IF;
  RETURN NOT EXISTS (
    SELECT 1 FROM public."IdentityTombstone" t
    WHERE t."clerkInstanceId" = v_account."clerkInstanceId" AND t."subjectKey" = v_account."subjectKey"
      AND t."subjectKeyVersion" = v_account."subjectKeyVersion"
  ) AND NOT EXISTS (
    SELECT 1 FROM public."DataOperation" o
    WHERE (o.kind = 'DELETE_IDEA' AND o."ideaId" = p_idea)
      OR (o.kind = 'DELETE_ACCOUNT' AND (
        o."accountId" = p_account OR (o."clerkInstanceId" = v_account."clerkInstanceId"
          AND o."ownerSubjectKey" = v_account."subjectKey" AND o."subjectKeyVersion" = v_account."subjectKeyVersion")))
  );
END;
$$;

CREATE FUNCTION m07_research.authorize_invocation(
  p_account uuid, p_idea uuid, p_job uuid, p_claimant text, p_epoch integer,
  p_target text, p_clearance_until timestamptz
) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
BEGIN
  IF NOT m07_research.lock_execution(p_account, p_idea, p_job, p_claimant, p_epoch, p_target, p_clearance_until)
    THEN RETURN false; END IF;
  INSERT INTO public."ResearchProviderInvocation" ("researchJobId", "leaseEpoch")
  SELECT p_job, p_epoch FROM public."UsageLedger" u
  WHERE u."reservationId" = p_job AND u."accountId" = p_account
    AND u."operationType" = 'RESEARCH' AND u.provider = 'synthetic-search-v1'
    AND u.unit = 'SEARCH' AND u."reservationState" = 'RESERVED'
    AND u."reservedUnits" = 1 AND u."measuredUnits" = 0
    AND u."reconciliationKey" = 'research-v1:' || p_job::text
  ON CONFLICT ("researchJobId") DO NOTHING;
  RETURN FOUND;
END;
$$;

CREATE FUNCTION m07_research.observe_usage(
  p_account uuid, p_idea uuid, p_job uuid, p_claimant text, p_epoch integer,
  p_target text, p_clearance_until timestamptz, p_units integer
) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
BEGIN
  IF p_units IS DISTINCT FROM 1 OR NOT m07_research.lock_execution(
    p_account, p_idea, p_job, p_claimant, p_epoch, p_target, p_clearance_until)
    THEN RETURN false; END IF;
  UPDATE public."ResearchProviderInvocation" SET "measuredUnits" = p_units, "observedAt" = clock_timestamp()
  WHERE "researchJobId" = p_job AND "leaseEpoch" = p_epoch AND "measuredUnits" IS NULL;
  IF FOUND THEN RETURN true; END IF;
  RETURN EXISTS (
    SELECT 1 FROM public."ResearchProviderInvocation"
    WHERE "researchJobId" = p_job AND "leaseEpoch" = p_epoch AND "measuredUnits" = p_units
  );
END;
$$;

REVOKE ALL ON ALL FUNCTIONS IN SCHEMA m07_research FROM PUBLIC;

-- Resolve a bounded lineage anchor. The caller owns authorization and locks.
-- INVOKER prevents this function from exposing rows to roles without table grants.
CREATE FUNCTION p9_context.approved_revision_lineage(memory_id uuid, revision_id uuid)
RETURNS TABLE ("rootRevisionId" uuid, "proposalId" uuid, "sourceMessageId" uuid)
LANGUAGE sql STABLE SECURITY INVOKER SET search_path = pg_catalog AS $$
  SELECT root.id, proposal.id, source.id
  FROM public."ConfirmedMemory" m
  JOIN public."Idea" i ON i.id=m."ideaId" AND i.status='ACTIVE'
  JOIN public."MemoryRevision" r ON r.id=revision_id AND r."memoryId"=m.id AND r."actorId"=i."ownerId"
  LEFT JOIN public."MemoryRevision" prev ON prev."memoryId"=m.id AND prev.version=r.version-1
    AND prev."actorId"=i."ownerId"
  JOIN public."MemoryRevision" root ON root."memoryId"=m.id AND root."actorId"=i."ownerId"
    AND root.id=CASE
      WHEN r.provenance->>'proposalId' IS NOT NULL THEN r.id
      WHEN r.provenance->>'rootRevisionId' ~ '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$'
        THEN (r.provenance->>'rootRevisionId')::uuid END
  JOIN public."MemoryProposal" proposal ON proposal.id=CASE
      WHEN root.provenance->>'proposalId' ~ '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$'
        THEN (root.provenance->>'proposalId')::uuid END
    AND proposal."ideaId"=i.id AND proposal."resultMemoryId"=m.id AND proposal."reviewedById"=i."ownerId"
    AND proposal.status IN ('ACCEPTED','EDITED_AND_ACCEPTED') AND proposal."reviewedAt" IS NOT NULL
  JOIN public."Message" source ON source.id=proposal."sourceMessageId" AND source."ideaId"=i.id AND source.role='USER'
  JOIN public."Conversation" sc ON sc.id=source."conversationId" AND sc."ideaId"=i.id AND sc.status='ACTIVE'
  WHERE m.id=memory_id
    AND jsonb_typeof(r.content->'text')='string' AND length(r.content->>'text')>0
    AND jsonb_typeof(root.content->'text')='string' AND length(root.content->>'text')>0
    AND (
      root.id=r.id
      OR (root.version<r.version
        AND r.provenance=jsonb_build_object('origin','FOUNDER_CORRECTION','previousRevisionId',prev.id,'rootRevisionId',root.id)
        AND jsonb_typeof(prev.content->'text')='string' AND length(prev.content->>'text')>0
        AND (prev.id=root.id OR (root.version<prev.version AND EXISTS (
          SELECT 1 FROM public."MemoryRevision" predecessor
          WHERE predecessor."memoryId"=m.id AND predecessor.version=prev.version-1
            AND predecessor."actorId"=i."ownerId"
            AND prev.provenance=jsonb_build_object('origin','FOUNDER_CORRECTION','previousRevisionId',predecessor.id,'rootRevisionId',root.id)
        )))
      )
    )
$$;
REVOKE ALL ON FUNCTION p9_context.approved_revision_lineage(uuid,uuid) FROM PUBLIC;

CREATE FUNCTION p9_context.guard_review_memory_status()
RETURNS trigger LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog AS $$
BEGIN
  IF session_user='fl_memory_review' AND OLD.status='REMOVED' THEN
    RAISE EXCEPTION 'Removed memory cannot be changed by memory review' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION p9_context.guard_review_memory_status() FROM PUBLIC;
CREATE TRIGGER memory_review_removed_immutable BEFORE UPDATE ON public."ConfirmedMemory"
  FOR EACH ROW EXECUTE FUNCTION p9_context.guard_review_memory_status();

CREATE OR REPLACE FUNCTION p9_context.read_with_approved_memory(attempt uuid, lease integer, context_version integer)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE base jsonb;
DECLARE approved jsonb;
DECLARE lineage jsonb;
DECLARE evidence_deadline timestamptz;
BEGIN
  SELECT valid_until INTO evidence_deadline FROM p9_context.context_grant
    WHERE attempt_id=attempt AND lease_epoch=lease AND context_epoch=context_version;
  IF evidence_deadline IS NULL OR evidence_deadline<=clock_timestamp() THEN RETURN NULL; END IF;
  base := p9_context.read_attempt(attempt, lease, context_version);
  IF base IS NULL THEN RETURN NULL; END IF;
  -- The grant reader holds the account, idea, conversation and attempt locks
  -- for this transaction. Approval and removal must serialize on the idea.
  SELECT COALESCE(jsonb_agg(jsonb_build_object(
      'id', selected.id, 'version', selected.version, 'text', left(selected.body,400),
      'truncated', length(selected.body)>400) ORDER BY selected.id), '[]'::jsonb),
    COALESCE(jsonb_agg(jsonb_build_object(
      'memoryId', selected.id, 'revisionId', selected.revision, 'version', selected.version,
      'proposalId', selected.proposal, 'sourceMessageId', selected.source) ORDER BY selected.id), '[]'::jsonb)
  INTO approved, lineage
  FROM (
    SELECT m.id,r.version,r.id AS revision,source."proposalId" AS proposal,source."sourceMessageId" AS source,r.content->>'text' AS body
    FROM public."GenerationAttempt" g
    JOIN public."Conversation" c ON c.id=g."conversationId"
    JOIN public."Idea" i ON i.id=c."ideaId"
    JOIN public."ConfirmedMemory" m ON m."ideaId"=i.id AND m.status='ACTIVE'
    JOIN public."MemoryRevision" r ON r."memoryId"=m.id AND r.version=m."currentVersion"
      AND r."actorId"=i."ownerId" AND r.content=m."currentContent"
    JOIN LATERAL p9_context.approved_revision_lineage(m.id,r.id) source ON true
    WHERE g.id=attempt AND jsonb_typeof(r.content->'text')='string'
      AND length(r.content->>'text')>0
    ORDER BY m.id LIMIT 3
  ) selected;
  UPDATE public."GenerationAttempt" g
  SET "orchestrationMetadata" = jsonb_set(COALESCE(g."orchestrationMetadata",'{}'::jsonb),
      '{memoryLineage}',lineage,true)
  WHERE g.id=attempt AND g."leaseEpoch"=lease AND g."contextEpoch"=context_version
    AND g."leaseClaimant"=session_user::text AND g.status='RUNNING'
    AND g."leaseUntil">clock_timestamp() AND g."deadlineAt">clock_timestamp()
    AND evidence_deadline>clock_timestamp()
    AND (NOT COALESCE(g."orchestrationMetadata" ? 'memoryLineage',false)
      OR g."orchestrationMetadata"->'memoryLineage'=lineage);
  IF NOT FOUND THEN RETURN NULL; END IF;
  RETURN jsonb_set(base,'{memory}',approved,true);
END $$;

REVOKE ALL ON FUNCTION p9_context.read_with_approved_memory(uuid,integer,integer) FROM PUBLIC;

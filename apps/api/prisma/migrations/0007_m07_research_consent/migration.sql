BEGIN;

ALTER TABLE public."Conversation" ALTER COLUMN "proactiveResearch" SET DEFAULT false;

-- The previous default does not establish affirmative consent.
UPDATE public."Conversation"
SET "proactiveResearch" = false, "metadataVersion" = "metadataVersion" + 1
WHERE "proactiveResearch" IS TRUE;

COMMIT;

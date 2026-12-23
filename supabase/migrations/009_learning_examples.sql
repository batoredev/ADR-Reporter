-- Apply after the chat schema. Keep the optional training data private.
BEGIN;
DO $upgrade$
BEGIN
IF NOT EXISTS (SELECT 1 FROM "_prisma_migrations" WHERE migration_name='202611260001_learning_examples' AND finished_at IS NOT NULL AND rolled_back_at IS NULL) THEN
-- CreateEnum
CREATE TYPE "LearningStatus" AS ENUM ('SUBMITTED', 'APPROVED', 'EXCLUDED');

-- CreateTable
CREATE TABLE "LearningExample" (
    "id" TEXT NOT NULL,
    "caseId" TEXT NOT NULL,
    "runId" TEXT NOT NULL,
    "documentType" TEXT NOT NULL,
    "textModel" TEXT NOT NULL,
    "transcript" TEXT NOT NULL,
    "reading" JSONB NOT NULL,
    "target" JSONB NOT NULL,
    "corrections" JSONB NOT NULL,
    "trainable" BOOLEAN NOT NULL,
    "status" "LearningStatus" NOT NULL DEFAULT 'SUBMITTED',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "LearningExample_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "LearningExample_runId_key" ON "LearningExample"("runId");

-- CreateIndex
CREATE INDEX "LearningExample_caseId_idx" ON "LearningExample"("caseId");

-- CreateIndex
CREATE INDEX "LearningExample_status_trainable_idx" ON "LearningExample"("status", "trainable");

-- AddForeignKey
ALTER TABLE "LearningExample" ADD CONSTRAINT "LearningExample_caseId_fkey" FOREIGN KEY ("caseId") REFERENCES "AdrCase"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "LearningExample" ADD CONSTRAINT "LearningExample_runId_fkey" FOREIGN KEY ("runId") REFERENCES "ExtractionRun"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

INSERT INTO "_prisma_migrations" (id,checksum,finished_at,migration_name,started_at,applied_steps_count)
VALUES (gen_random_uuid()::text,'a4c10174e312e4cc3efeff20268af430aaae3f2bd390106d60114338aed3812a',now(),'202611260001_learning_examples',now(),1);
END IF;
END
$upgrade$;

ALTER TABLE public."LearningExample" ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public."LearningExample" FROM PUBLIC, anon, authenticated;
COMMIT;

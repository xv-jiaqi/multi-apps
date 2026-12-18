-- Expand-only (CH-310 review round 2): a monotonic creation order for email_tokens.
-- Existing rows get increasing values in an unspecified order; only relative order of
-- rows created after this migration matters. Old servers ignore the column.

-- AlterTable
ALTER TABLE "email_tokens" ADD COLUMN "seq" BIGSERIAL NOT NULL;

-- CreateIndex
CREATE UNIQUE INDEX "email_tokens_seq_key" ON "email_tokens"("seq");

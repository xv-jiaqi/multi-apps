-- CH-254: expand only. Marks an IMAGE check whose mediaCheckAsync submit
-- failed after its retry. The row keeps result = 'pending', so code from
-- before this column still reads it as pending (REVIEW, the stricter side).
ALTER TABLE "content_safety_checks" ADD COLUMN "submitFailedAt" TIMESTAMP(3);

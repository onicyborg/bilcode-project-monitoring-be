CREATE TABLE "BidGenerationLog" (
  "id" TEXT NOT NULL PRIMARY KEY,
  "projectId" INTEGER NOT NULL,
  "attempt" INTEGER NOT NULL,
  "model" TEXT NOT NULL,
  "status" TEXT NOT NULL,
  "prompt" TEXT NOT NULL,
  "response" TEXT,
  "reason" TEXT,
  "httpStatus" INTEGER,
  "finishReason" TEXT,
  "durationMs" INTEGER NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX "BidGenerationLog_projectId_createdAt_id_idx" ON "BidGenerationLog" ("projectId", "createdAt" DESC, "id");

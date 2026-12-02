CREATE TABLE "ChatCursor" (
  "threadId" INTEGER PRIMARY KEY,
  "lastId" INTEGER NOT NULL DEFAULT 0,
  "observedAt" TIMESTAMP(3),
  "startedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
-- Global lower bound for the first scan, including conversations discovered later.
INSERT INTO "ChatCursor" ("threadId") VALUES (0);

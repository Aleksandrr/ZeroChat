-- Privacy flags (feature: privacy, Telegram-style symmetry):
--   readReceipts   = false → the user's reads are not broadcast to message
--                            authors, and they are not notified about reads
--                            of their own messages (double checks stop in
--                            both directions).
--   showOnlineStatus = false → presence broadcasts for this user are
--                            suppressed entirely and (symmetrically) they
--                            do not receive others' presence.
-- Clean HEAD migration (the quarantined 20260906050700 original also carried
-- index-renames from the parallel line's schema drift — not applicable here).
ALTER TABLE "users" ADD COLUMN "readReceipts" BOOLEAN NOT NULL DEFAULT true;
ALTER TABLE "users" ADD COLUMN "showOnlineStatus" BOOLEAN NOT NULL DEFAULT true;

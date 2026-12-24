-- Per-user chat archive (chats feature, directive 2026-09-23).
-- Archiving is the ARCHIVING USER's private state: it must never be written
-- to the chat-global chats."isArchived" column (other participants could
-- infer that someone hid the chat). Same pattern as chat_user_mutes: the
-- per-user flag lives on the membership row (chat_users), one row per
-- (user, chat) by the existing unique constraint.

ALTER TABLE "chat_users" ADD COLUMN "isArchived" BOOLEAN NOT NULL DEFAULT false;

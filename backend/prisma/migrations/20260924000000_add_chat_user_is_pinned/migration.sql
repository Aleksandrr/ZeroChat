-- Per-user chat pin (chats feature, directive 2026-09-24, iteration #62).
-- Pinning is the PINNING USER's private list-ordering state: it must never
-- be written to the chat-global chats."isPinned" column (other participants
-- must not learn that someone pinned the chat). Same pattern as
-- chat_users."isArchived" (migration 20260923000000): the per-user flag
-- lives on the membership row, one row per (user, chat) by the existing
-- unique constraint.

ALTER TABLE "chat_users" ADD COLUMN "isPinned" BOOLEAN NOT NULL DEFAULT false;

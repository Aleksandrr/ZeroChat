-- Per-user chat mutes (notifications/mutes feature).
-- A mute is the MUTING USER's private state: it must never be written to the
-- chat-global chats."isMuted" column (other participants could infer that
-- someone muted the chat). This table stores one row per (user, chat).

-- CreateTable
CREATE TABLE "chat_user_mutes" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "chatId" TEXT NOT NULL,
    "mutedUntil" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "chat_user_mutes_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "chat_user_mutes_userId_idx" ON "chat_user_mutes"("userId");

-- CreateIndex (one mute per user per chat)
CREATE UNIQUE INDEX "chat_user_mutes_userId_chatId_key" ON "chat_user_mutes"("userId", "chatId");

-- AddForeignKey
ALTER TABLE "chat_user_mutes" ADD CONSTRAINT "chat_user_mutes_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "chat_user_mutes" ADD CONSTRAINT "chat_user_mutes_chatId_fkey" FOREIGN KEY ("chatId") REFERENCES "chats"("id") ON DELETE CASCADE ON UPDATE CASCADE;

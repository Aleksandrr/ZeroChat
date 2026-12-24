-- CreateEnum
CREATE TYPE "AccessLevel" AS ENUM ('OWNER_ONLY', 'ADMIN_AND_OWNER', 'ALL_MEMBERS');

-- CreateEnum
CREATE TYPE "InviteLinkAccess" AS ENUM ('ADMIN_AND_OWNER', 'ALL_MEMBERS', 'DISABLED');

-- CreateEnum
CREATE TYPE "MemberStatus" AS ENUM ('ACTIVE', 'PENDING');

-- AlterTable
ALTER TABLE "chat_users" ADD COLUMN     "status" "MemberStatus" NOT NULL DEFAULT 'ACTIVE';

-- AlterTable
ALTER TABLE "chats" ADD COLUMN     "attributesAccess" "AccessLevel" NOT NULL DEFAULT 'ADMIN_AND_OWNER',
ADD COLUMN     "inviteLinkAccess" "InviteLinkAccess" NOT NULL DEFAULT 'ADMIN_AND_OWNER',
ADD COLUMN     "inviteLinkRevokedAt" TIMESTAMP(3),
ADD COLUMN     "memberAddAccess" "AccessLevel" NOT NULL DEFAULT 'ADMIN_AND_OWNER';

-- CreateTable
CREATE TABLE "ChatBan" (
    "id" TEXT NOT NULL,
    "chatId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "bannedById" TEXT NOT NULL,
    "reason" TEXT,
    "bannedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ChatBan_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "ChatBan_userId_idx" ON "ChatBan"("userId");

-- CreateIndex
CREATE UNIQUE INDEX "ChatBan_chatId_userId_key" ON "ChatBan"("chatId", "userId");

-- AddForeignKey
ALTER TABLE "ChatBan" ADD CONSTRAINT "ChatBan_chatId_fkey" FOREIGN KEY ("chatId") REFERENCES "chats"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ChatBan" ADD CONSTRAINT "ChatBan_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ChatBan" ADD CONSTRAINT "ChatBan_bannedById_fkey" FOREIGN KEY ("bannedById") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

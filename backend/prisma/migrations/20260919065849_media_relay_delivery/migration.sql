-- DropIndex
DROP INDEX "idx_messages_metadata_pending";

-- CreateTable
CREATE TABLE "media_deliveries" (
    "id" TEXT NOT NULL,
    "mediaId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "deviceId" TEXT NOT NULL,
    "at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "media_deliveries_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "media_deliveries_mediaId_idx" ON "media_deliveries"("mediaId");

-- CreateIndex
CREATE UNIQUE INDEX "media_deliveries_mediaId_deviceId_key" ON "media_deliveries"("mediaId", "deviceId");

-- AddForeignKey
ALTER TABLE "media_deliveries" ADD CONSTRAINT "media_deliveries_mediaId_fkey" FOREIGN KEY ("mediaId") REFERENCES "media_objects"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- RenameIndex
ALTER INDEX "idx_messages_author_id" RENAME TO "messages_authorId_idx";

-- RenameIndex
ALTER INDEX "idx_messages_chat_id_created_at" RENAME TO "messages_chatId_createdAt_idx";

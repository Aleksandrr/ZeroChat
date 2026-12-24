-- E2EE media objects (security-audit recommendation P1-2): opaque
-- client-encrypted blobs streamed out-of-band instead of base64-in-JSON
-- inside WS frames.

-- CreateTable
CREATE TABLE "media_objects" (
    "id" TEXT NOT NULL,
    "ownerId" TEXT NOT NULL,
    "chatId" TEXT,
    "size" INTEGER NOT NULL,
    "sha256" TEXT NOT NULL,
    "mimeType" TEXT,
    "storageKey" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "media_objects_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "media_objects_storageKey_key" ON "media_objects"("storageKey");

-- CreateIndex
CREATE INDEX "media_objects_ownerId_idx" ON "media_objects"("ownerId");

-- CreateIndex
CREATE INDEX "media_objects_chatId_idx" ON "media_objects"("chatId");

-- AddForeignKey
ALTER TABLE "media_objects" ADD CONSTRAINT "media_objects_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "media_objects" ADD CONSTRAINT "media_objects_chatId_fkey" FOREIGN KEY ("chatId") REFERENCES "chats"("id") ON DELETE SET NULL ON UPDATE CASCADE;

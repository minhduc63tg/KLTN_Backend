BEGIN;
SET LOCAL lock_timeout = '10s';

CREATE TYPE "ai_chat_document_type" AS ENUM ('CONTRACT_VERSION', 'APPENDIX');
CREATE TYPE "ai_chat_role" AS ENUM ('USER', 'ASSISTANT');

CREATE TABLE "ai_conversations" (
  "id" UUID NOT NULL,
  "user_id" UUID NOT NULL,
  "contract_id" UUID NOT NULL,
  "document_type" "ai_chat_document_type" NOT NULL,
  "document_id" UUID NOT NULL,
  "document_hash" VARCHAR(66) NOT NULL,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(6) NOT NULL,
  CONSTRAINT "ai_conversations_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "ai_messages" (
  "id" UUID NOT NULL,
  "conversation_id" UUID NOT NULL,
  "role" "ai_chat_role" NOT NULL,
  "content" TEXT NOT NULL,
  "found" BOOLEAN,
  "citations" JSONB,
  "model" VARCHAR(100),
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "ai_messages_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "ai_conversations_user_id_document_type_document_id_key"
  ON "ai_conversations"("user_id", "document_type", "document_id");
CREATE INDEX "ai_conversations_contract_id_idx" ON "ai_conversations"("contract_id");
CREATE INDEX "ai_messages_conversation_id_created_at_idx"
  ON "ai_messages"("conversation_id", "created_at");

ALTER TABLE "ai_conversations"
  ADD CONSTRAINT "ai_conversations_user_id_fkey"
  FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "ai_conversations"
  ADD CONSTRAINT "ai_conversations_contract_id_fkey"
  FOREIGN KEY ("contract_id") REFERENCES "contracts"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "ai_messages"
  ADD CONSTRAINT "ai_messages_conversation_id_fkey"
  FOREIGN KEY ("conversation_id") REFERENCES "ai_conversations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

COMMIT;

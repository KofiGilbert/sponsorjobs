-- Security batch 1 (2026-12-22): a website chat session's bot check holds only on the network that
-- passed it (src/site_chat.ts botCheck). verified_net is that network's salted hash (ipKeyOf, the
-- same key the per-network limits use; never a raw IP). NULL until the next passed check.
ALTER TABLE site_chat_sessions ADD COLUMN verified_net TEXT;

-- A new message moves its conversation's updated_at forward.
--
-- Nothing did this before, so updated_at stayed at the chat's creation time.
-- qc's periodic chat-list refresh compares updated_at to find chats with news
-- when the live events stream has missed something, and the chat list orders
-- by it; both were blind to new messages.

CREATE OR REPLACE FUNCTION public.touch_conversation_on_message()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
	UPDATE public.conversations
	SET updated_at = GREATEST(COALESCE(updated_at, NEW.created_at), COALESCE(NEW.created_at, now()))
	WHERE id = NEW.conversation_id;
	RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.touch_conversation_on_message() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trigger_touch_conversation_on_message ON public.messages;
CREATE TRIGGER trigger_touch_conversation_on_message
	AFTER INSERT ON public.messages
	FOR EACH ROW EXECUTE FUNCTION public.touch_conversation_on_message();

-- Bring existing chats up to their newest message once. The BEFORE UPDATE
-- trigger update_conversations_updated_at would stamp now() instead, so it is
-- paused for this one statement.
ALTER TABLE public.conversations DISABLE TRIGGER update_conversations_updated_at;
UPDATE public.conversations c
SET updated_at = m.latest
FROM (SELECT conversation_id, max(created_at) AS latest FROM public.messages GROUP BY conversation_id) m
WHERE m.conversation_id = c.id AND (c.updated_at IS NULL OR c.updated_at < m.latest);
ALTER TABLE public.conversations ENABLE TRIGGER update_conversations_updated_at;

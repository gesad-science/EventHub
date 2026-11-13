CREATE FUNCTION enqueue_registration_snapshot() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  message_id uuid := gen_random_uuid();
  message_type text := 'registration.updated';
BEGIN
  IF TG_OP = 'UPDATE' AND NEW.status IS NOT DISTINCT FROM OLD.status THEN
    RETURN NEW;
  END IF;
  INSERT INTO outbox_events(event_id, type, envelope)
  VALUES (message_id, message_type, jsonb_build_object(
    'eventId', message_id, 'type', message_type, 'version', 1,
    'occurredAt', clock_timestamp(), 'traceparent', NULL,
    'payload', jsonb_build_object('id', NEW.id, 'participantId', NEW.user_id,
      'eventId', NEW.event_id, 'activityId', CASE WHEN NEW.kind = 'activity' THEN NEW.target_id END,
      'kind', NEW.kind, 'status', NEW.status, 'createdAt', NEW.created_at)
  ));
  RETURN NEW;
END $$;

CREATE TRIGGER registration_snapshot_changed AFTER INSERT OR UPDATE OF status ON registrations
  FOR EACH ROW EXECUTE FUNCTION enqueue_registration_snapshot();

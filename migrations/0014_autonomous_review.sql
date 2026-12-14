-- A public autonomous run ID identifies exactly one immutable draft.
CREATE TRIGGER autonomous_draft_locked BEFORE UPDATE ON public_assessment_drafts
WHEN EXISTS (SELECT 1 FROM public_agent_runs WHERE id=OLD.run_id AND provider='autonomous-gemini')
BEGIN SELECT RAISE(ABORT,'Immutable autonomous draft'); END;

CREATE TRIGGER autonomous_draft_delete BEFORE DELETE ON public_assessment_drafts
WHEN EXISTS (SELECT 1 FROM public_agent_runs a WHERE a.id=OLD.run_id AND a.provider='autonomous-gemini'
  AND NOT EXISTS (SELECT 1 FROM public_request_management_events m WHERE m.request_id=a.request_id AND m.action='delete'))
BEGIN SELECT RAISE(ABORT,'Immutable autonomous draft'); END;

CREATE TRIGGER autonomous_review_gate BEFORE INSERT ON public_review_decisions
WHEN NEW.decision='Approved' AND EXISTS (
  SELECT 1 FROM public_agent_runs a WHERE a.id=NEW.run_id AND a.provider='autonomous-gemini'
) AND NOT EXISTS (
  SELECT 1 FROM public_agent_runs a JOIN agent_execution e ON e.id=a.id AND e.request_id=a.request_id
  JOIN public_assessment_drafts d ON d.run_id=a.id
  WHERE a.id=NEW.run_id AND a.request_id=NEW.request_id AND a.status='completed'
    AND e.status='awaiting_human_review'
)
BEGIN SELECT RAISE(ABORT,'Incomplete autonomous execution'); END;

-- The public lease sweeper also closes a stranded internal owner, even after flag rollback.
CREATE TRIGGER autonomous_expiry AFTER UPDATE OF status ON public_agent_runs
WHEN OLD.provider='autonomous-gemini' AND OLD.status='running' AND NEW.failure_code='LEASE_EXPIRED'
BEGIN
  UPDATE agent_execution SET owner=NULL,status='interrupted',sequence=sequence+1,
    delta='[{"type":"execution_interrupted","outcome":"lease_expired"}]'
    WHERE id=OLD.id AND request_id=OLD.request_id AND status='running';
END;

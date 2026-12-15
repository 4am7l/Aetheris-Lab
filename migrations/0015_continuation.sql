-- Original deadline remains the first slice deadline. The immutable lease caps the entire run.
ALTER TABLE agent_execution ADD COLUMN retry_at INTEGER;
ALTER TABLE agent_execution ADD COLUMN slice_until INTEGER;
CREATE INDEX agent_due ON agent_execution(retry_at) WHERE status='running';
CREATE TABLE model_cooldown(model TEXT PRIMARY KEY, until_ms INTEGER NOT NULL);
CREATE TRIGGER agent_cooldown AFTER UPDATE OF retry_at ON agent_execution
WHEN NEW.retry_at IS NOT NULL AND json_extract(NEW.snapshot,'$.state.resume.cooldown') IS NOT NULL BEGIN
  INSERT INTO model_cooldown(model,until_ms)
  VALUES(json_extract(NEW.snapshot,'$.state.resume.model'),json_extract(NEW.snapshot,'$.state.resume.cooldown'))
  ON CONFLICT(model) DO UPDATE SET until_ms=max(until_ms,excluded.until_ms);
END;

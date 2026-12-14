-- Internal preflight only. No triggers on the public workflow.
CREATE TABLE agent_execution (
  id TEXT PRIMARY KEY NOT NULL,
  request_id TEXT NOT NULL UNIQUE REFERENCES public_request_workflow(request_id) ON DELETE CASCADE,
  schema_version INTEGER NOT NULL DEFAULT 1 CHECK(schema_version = 1),
  status TEXT NOT NULL CHECK(status IN ('running','interrupted','failed','awaiting_human_review')),
  owner TEXT,
  started INTEGER NOT NULL,
  lease_until INTEGER NOT NULL,
  deadline INTEGER NOT NULL CHECK(deadline <= started + 180000 AND deadline <= lease_until - 15000),
  generation INTEGER NOT NULL DEFAULT 0,
  sequence INTEGER NOT NULL,
  snapshot TEXT NOT NULL CHECK(json_valid(snapshot) AND length(CAST(snapshot AS BLOB)) <= 524288),
  digest TEXT NOT NULL,
  delta TEXT NOT NULL CHECK(json_array_length(delta) > 0),
  CHECK((status = 'running') = (owner IS NOT NULL))
);
CREATE INDEX agent_expiry ON agent_execution(lease_until) WHERE status = 'running';

CREATE TABLE agent_activity (
  run_id TEXT NOT NULL,
  request_id TEXT NOT NULL,
  sequence INTEGER NOT NULL,
  occurred_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  kind TEXT NOT NULL,
  plan_version INTEGER,
  detail TEXT NOT NULL CHECK(json_valid(detail)),
  digest TEXT NOT NULL,
  PRIMARY KEY(run_id,sequence),
  FOREIGN KEY(run_id) REFERENCES agent_execution(id) ON DELETE CASCADE
);

CREATE TRIGGER agent_created AFTER INSERT ON agent_execution BEGIN
  INSERT INTO agent_activity(run_id,request_id,sequence,kind,detail,digest)
  VALUES(NEW.id,NEW.request_id,1,'run_created','{}',NEW.digest);
END;

CREATE TRIGGER agent_fixed_context BEFORE UPDATE OF id,request_id,started,deadline,lease_until ON agent_execution BEGIN
  SELECT RAISE(ABORT,'Immutable execution context');
END;
CREATE TRIGGER agent_terminal BEFORE UPDATE OF status ON agent_execution
WHEN OLD.status != 'running' BEGIN
  SELECT RAISE(ABORT,'Terminal execution');
END;

CREATE TRIGGER agent_checkpoint AFTER UPDATE OF sequence ON agent_execution BEGIN
  INSERT INTO agent_activity(run_id,request_id,sequence,kind,plan_version,detail,digest)
  SELECT NEW.id,NEW.request_id,OLD.sequence + 1 + key,json_extract(value,'$.type'),
    json_extract(NEW.snapshot,'$.version'),value,NEW.digest FROM json_each(NEW.delta);
END;
CREATE TRIGGER agent_history_update BEFORE UPDATE ON agent_activity BEGIN
  SELECT RAISE(ABORT,'Immutable activity');
END;
CREATE TRIGGER agent_history_delete BEFORE DELETE ON agent_activity
WHEN NOT EXISTS (SELECT 1 FROM public_request_management_events WHERE request_id=OLD.request_id AND action='delete') BEGIN
  SELECT RAISE(ABORT,'Immutable activity');
END;

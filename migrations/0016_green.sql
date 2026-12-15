CREATE TABLE IF NOT EXISTS prevention_confirmations (
 request_id TEXT PRIMARY KEY REFERENCES public_requests(id),
 decision_id TEXT NOT NULL REFERENCES public_review_decisions(id),
 action TEXT NOT NULL CHECK(action IN ('prevented','reused')),
 confirmed_at TEXT NOT NULL,
 estimate TEXT NOT NULL CHECK(json_valid(estimate))
);

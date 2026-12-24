import { Fold, Assessment, Controls } from "../../src/components/Assessment";
import { AgentActivity } from "./AgentActivity";
import Button from "@mui/material/Button";
import Checkbox from "@mui/material/Checkbox";
import MenuItem from "@mui/material/MenuItem";
import TextField from "@mui/material/TextField";
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { lazy, Suspense, useState } from "react";
import { Link, useNavigate, useParams, useSearchParams } from "react-router-dom";
import { AgentReport } from "./AgentReport";
import { ApprovedResultPanel } from "../../src/components/ApprovedResultPanel";
import PageHeading from "../../src/components/PageHeading";
import { ReviewForm } from "./ReviewForm";
import { RequestManagement } from "./RequestManagement";
import { publicRequestStatuses, type PublicRequestStatus, type Solution } from "../../src/domain";
import { submittedSolutionFields } from "../../src/chemistryLabels";
import { adminManageLimit } from "../../src/review";
import { statusLabel } from "../../src/reviewText";
import { adminAction, adminDetail, AdminError, adminImage, adminList, sessionQueryKey } from "./api";
import { useAdminText as useText } from "./text";
import { Icon, Notice } from "../../src/ui";
import { useLanguage } from "../../src/text";
import { labApi } from "../../src/impact/client";

const ReviewImpact = lazy(() => import("../../src/impact/Operation").then((module) => ({ default: module.ReviewImpact })));

function DateLabel({ value }: { value: string }) {
  return <time dateTime={value}>{new Date(value).toLocaleString(document.documentElement.lang || undefined)}</time>;
}

function ReadError({ error, retry }: { error: unknown; retry: () => void }) {
  const t = useText();
  return (
    <Notice kind="error">
      {t(error instanceof AdminError && ![401, 403, 503].includes(error.status)
        ? "adminReadError" : "adminUnavailable")}
      <div><Button onClick={retry}>{t("retry")}</Button></div>
    </Notice>
  );
}

function ReviewQueue({ csrfToken }: { csrfToken: string }) {
  const t = useText();
  const [params, setParams] = useSearchParams();
  const archived = params.get("view") === "archive";
  const [status, setStatus] = useState<PublicRequestStatus | "">("");
  const [managing, setManaging] = useState(false);
  const [selected, setSelected] = useState<string[]>([]);
  const queue = useInfiniteQuery({
    queryKey: ["admin", "queue", status, archived],
    queryFn: ({ pageParam, signal }) => adminList(status, archived, pageParam, signal),
    initialPageParam: null as string | null,
    getNextPageParam: ({ next }) => next ?? undefined,
    retry: false,
    gcTime: 0,
  });
  const requests = queue.data?.pages.flatMap((page) => page.requests) ?? [];
  const ids = selected.filter((id) => requests.some((request) => request.id === id));

  function showArchive(show: boolean) {
    setSelected([]);
    setParams(show ? { view: "archive" } : {}, { replace: true });
  }

  return (
    <div className="page">
      <PageHeading title={t("adminQueue")} />
      <div className="button-row admin-request-controls" role="group" aria-label={t("requestViews")}>
        <Button variant={archived ? "outlined" : "contained"} aria-pressed={!archived} onClick={() => showArchive(false)}>
          {t("activeRequests")}
        </Button>
        <Button variant={archived ? "contained" : "outlined"} aria-pressed={archived} onClick={() => showArchive(true)}>
          {t("archivedRequests")}
        </Button>
      </div>
      <div className="admin-toolbar">
        <TextField select fullWidth label={t("reviewerFilter")} value={status || "all"}
          onChange={(event) => {
            setSelected([]);
            setStatus(event.target.value === "all" ? "" : event.target.value as PublicRequestStatus);
          }}>
          <MenuItem value="all">{t("all")}</MenuItem>
          {publicRequestStatuses.map((value) =>
            <MenuItem key={value} value={value}>{t(statusLabel[value])}</MenuItem>,
          )}
        </TextField>
        <Button variant="outlined" disabled={queue.isFetching} onClick={() => void queue.refetch()}>
          {t("refreshReceipt")}
        </Button>
        <Button variant="outlined" disabled={!managing && !requests.length} onClick={() => {
          setSelected([]);
          setManaging(!managing);
        }}>
          {t(managing ? "doneManaging" : "manageRecords")}
        </Button>
      </div>
      <div className="admin-request-controls">
        {managing && <p>{t("selectedRequests").replace("{count}", String(ids.length))}</p>}
        <RequestManagement ids={ids} archived={archived} csrfToken={csrfToken}
          onSaved={(_action, targets) => setSelected((current) => current.filter((id) => !targets.includes(id)))} />
      </div>
      {queue.isPending && <p role="status">{t("loading")}</p>}
      {queue.isError && <ReadError error={queue.error} retry={() => void queue.refetch()} />}
      {queue.isSuccess && (
        requests.length ? (
          <div className="request-list">
            {requests.map((request) => (
              <div className="admin-queue-entry" key={request.id}>
                {managing && <Checkbox size="small" checked={ids.includes(request.id)}
                  disabled={!ids.includes(request.id) && ids.length >= adminManageLimit}
                  slotProps={{ input: { "aria-label": t("selectRequest").replace("{id}", request.id.slice(0, 8)) } }}
                  onChange={(_event, checked) => setSelected((current) => checked
                    ? [...current, request.id] : current.filter((id) => id !== request.id))} />}
                <Link to={"/requests/" + request.id} className="request-row">
                  <span className="request-icon"><Icon name="assignment" /></span>
                  <div>
                    <strong><bdi>{request.nameA}</bdi> · <bdi>{request.nameB}</bdi></strong>
                    <small><bdi>{request.id.slice(0, 8)}</bdi> · <DateLabel value={request.createdAt} /></small>
                  </div>
                  <span className="status-pill">{t(statusLabel[request.status])}</span>
                </Link>
              </div>
            ))}
          </div>
        ) : <div className="empty-state">{t("adminEmpty")}</div>
      )}
      {queue.hasNextPage && !queue.isError && <Button variant="outlined" disabled={queue.isFetching}
        onClick={() => void queue.fetchNextPage()}>
        {queue.isFetchingNextPage ? t("loading") : t("loadMore")}
      </Button>}
    </div>
  );
}

const solutionFields = [
  "name", "formula", "cas", "concentration", "unit",
  "state", "temperature", "quantity", "quantityUnit", "notes",
] as const;

function SubmittedSolution({ data }: { data: Solution }) {
  const t = useText();
  const language = useLanguage();
  return (
    <section>

      <dl className="admin-fields">
        {solutionFields.map((field) => (
          <div key={field}>
            <dt>{t(field)}</dt>
            <dd dir="auto">{data[field] === "Unknown" ? t("unknown") : data[field] || "—"}</dd>
          </div>
        ))}
        {submittedSolutionFields(data, language).map(([key, value]) => (
          <div key={key}><dt>{t(key)}</dt><dd dir="auto">{value}</dd></div>
        ))}
        <div>
          <dt>{t("submittedSource")}</dt>
          <dd>{t(data.source === "Manual entry" ? "manualSource" : "catalogSource")}</dd>
        </div>
      </dl>
    </section>
  );
}

function RequestReview({ id, csrfToken }: { id: string; csrfToken: string }) {
  const t = useText();
  const navigate = useNavigate();
  const client = useQueryClient();
  const queryKey = ["admin", "request", id];
  const detail = useQuery({
    queryKey,
    queryFn: ({ signal }) => adminDetail(id, signal),
    refetchInterval: ({ state }) => !state.error &&
      (state.data?.status === "Submitted" || state.data?.status === "Analyzing") ? 15_000 : false,
    retry: false,
    gcTime: 0,
  });
  const mutation = useMutation({
    mutationFn: ({ action, body }: { action: "decision" | "retry"; body: unknown }) =>
      adminAction(id, action, body, csrfToken),
    retry: false,
    // Keep an unsuccessful review mounted. A failed refetch would discard unsaved fields.
    onSettled: (_, error, variables) => {
      if (error instanceof AdminError && [401, 403].includes(error.status)) {
        void client.invalidateQueries({ queryKey: sessionQueryKey });
      }
      if (variables.action === "decision" && error &&
        !(error instanceof AdminError && error.code === "STALE_REVIEW")) return;
      return Promise.all([
        client.invalidateQueries({ queryKey }),
        client.invalidateQueries({ queryKey: ["admin", "queue"] }),
        client.invalidateQueries({ queryKey: ["impact-overview"] }),
      ]);
    },
    gcTime: 0,
  });
  const request = detail.isSuccess ? detail.data : undefined;
  const language = useLanguage();
  const conclusion = request?.report?.mixtureConclusion;
  const archived = Boolean(request?.archivedAt);
  const queuePath = archived ? "/?view=archive" : "/";

  return (
    <div className="page">
      <Link to={queuePath} className="text-link">{t("back")} · {t("adminQueue")}</Link>
      <PageHeading title={t("adminRequest")} />
      {detail.isPending && <p role="status">{t("loading")}</p>}
      {detail.isError && <ReadError error={detail.error} retry={() => void detail.refetch()} />}
      {mutation.isError && (mutation.variables.action === "retry" || request?.status !== "Pending Review") && <Notice kind="error">
        {t(mutation.error instanceof AdminError && mutation.error.status === 409 ? "adminStale" : "adminWriteError")}
      </Notice>}
      {mutation.isSuccess && <div role="status">
        <Notice>{t(mutation.variables.action === "retry" ? "agentRetryQueued" : "adminSaved")}</Notice>
      </div>}
      {request && (
        <Assessment><div className="admin-review-cards">
          <div className="admin-request-controls">
            {archived && <p>{t("archivedRequest")}</p>}
            <RequestManagement ids={[id]} archived={archived} csrfToken={csrfToken}
              onSaved={async (action) => {
                if (action === "delete") await navigate(queuePath, { replace: true });
                else await detail.refetch();
              }} />
          </div>
          <div className="panel request-metadata">
            <div><span>{t("requestId")}</span><strong className="mono"><bdi>{id}</bdi></strong></div>
            <div><span>{t("created")}</span><strong><DateLabel value={request.createdAt} /></strong></div>
            <div><span>{t("status")}</span><strong className="assessment-badge">{t(statusLabel[request.status])}</strong></div>
          </div>
          {request.run?.status === "completed" && conclusion && (
            <section className="panel admin-section" aria-labelledby="mixture-result">
              <h2 id="mixture-result">{language === "ar" ? "ناتج دمج المواد" : "Mixture Result"}</h2>
              <p className="muted">{[request.input.a,request.input.b].map((s,i) =>
                <span key={i}>{i === 1 && " + "}<bdi>{s.name}</bdi>{s.concentration !== "Unknown" && s.unit !== "Unknown" &&
                  <> · <bdi dir="ltr">{s.concentration} {s.unit}</bdi></>}</span>)}</p>
              <p>{conclusion[language]}</p>
            </section>
          )}
          {request.approvedResult && <ApprovedResultPanel admin result={request.approvedResult} />}
          <AgentReport request={request}>
            <div className="assessment-actions">
              {!archived && request.status==="Pending Review" && request.run &&
                <a className="text-link" href="#review-decision">{t("reviewDecision")} ↓</a>}
              <Controls />
            </div>
            <Fold title={t("submittedDetails")} icon="assignment" count="A · B">
              {(["A","B"] as const).map(side => {
                const data = side === "A" ? request.input.a : request.input.b;
                return <Fold key={side} title={t("solution")+" "+side+" · "+data.name}><SubmittedSolution data={data} /></Fold>;
              })}
              <Fold title={t("conditions")}>
              <p dir="auto">{request.input.conditions || "—"}</p>
              {request.input.calculation && <p>
                {t(request.input.calculation.kind === "aqueous-dilution" ? "dilutionOptIn" : "saltOptIn")}
                {" · "}{t("dilutionFinalVolume")}{" "}
                {request.input.calculation.finalVolume
                  ? <bdi dir="ltr">{request.input.calculation.finalVolume.value} {request.input.calculation.finalVolume.unit}</bdi>
                  : t("unknown")}
              </p>}
            </Fold>
              <Fold title={t("privatePhotos")} count={request.images.length}>
              {!request.images.length && <p className="muted">{t("adminPhotoMissing")}</p>}
              <div className="admin-grid">
                {request.images.map((image) => (
                  <figure className="admin-photo" key={image.id}>
                    <img src={adminImage(id, image.id)} loading="lazy" alt={`${t("photo")} · ${t("solution")} ${image.solution}`} />
                    <figcaption>{t("solution")} {image.solution}</figcaption>
                  </figure>
                ))}
              </div>
            </Fold>
            </Fold>
          </AgentReport>
          {request.run?.provider === "autonomous-gemini" && <AgentActivity key={request.status} id={id} />}

          {request.canRetry && request.run && <div>
            <Button variant="outlined" disabled={mutation.isPending}
              onClick={() => mutation.mutate({ action: "retry", body: { runId: request.run?.id } })}>
              {t("retryAgent")}
            </Button>
          </div>}
          {!archived && request.status === "Pending Review" && request.run && (
            <ReviewForm key={request.run.id} request={request} busy={mutation.isPending}
              failure={mutation.isError && mutation.variables.action === "decision" ? mutation.error : undefined}
              onSubmit={(body) => mutation.mutate({ action: "decision", body })} />
          )}
          {request.review && (
            <section className="panel admin-section">
              <h2>{t("reviewDecision")}</h2>
              <p><strong>{t(statusLabel[request.review.decision])}</strong> · <bdi>{request.review.reviewerId}</bdi> · <DateLabel value={request.review.createdAt} /></p>
              <h3>{t("reviewerNotes")}</h3>
              <p dir="auto">{request.review.notes}</p>
            </section>
          )}
          <>

            <Suspense fallback={<p role="status">{t("loading")}</p>}>
              <ReviewImpact mixture={request.approvedResult?.mixture} approved={!!request.approvedResult} id={id} api={labApi("/api/admin/impact", { csrf: csrfToken })} />
            </Suspense>
          </>
          <section className="panel admin-section">
            <Fold icon="assignment" title={t("history")} count={request.history.length}>
            {!request.history.length && <p>{t("noHistory")}</p>}
            <ol className="admin-history">
              {request.history.map((item) => (
                <li key={item.id}>
                  <strong>{t(statusLabel[item.status])}</strong> · <DateLabel value={item.createdAt} /> ·{" "}
                  <bdi>{item.actor === "requester" ? t("requesterActor") : item.actor === "agent" ? t("agentActor") : item.actor}</bdi>
                </li>
              ))}
            </ol></Fold>
          </section>
        </div></Assessment>
      )}
    </div>
  );
}

export default function ReviewWorkspace({ csrfToken }: { csrfToken: string }) {
  const { id } = useParams();
  return id ? <RequestReview key={id} id={id} csrfToken={csrfToken} /> : <ReviewQueue csrfToken={csrfToken} />;
}

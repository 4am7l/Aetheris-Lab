import TextField from "@mui/material/TextField";
import InputAdornment from "@mui/material/InputAdornment";
import Button from "@mui/material/Button";
import Checkbox from "@mui/material/Checkbox";
import FormControlLabel from "@mui/material/FormControlLabel";
import { useLanguage, useText } from "../text";
import { useEffect, useRef, useState } from "react";
import { usePublicCatalog } from "../services/publicCatalog";
import { matchesCatalogChemical, normalizeCatalogTerm } from "../impact/catalogSearch";
import { labLabel } from "../impact/labels";
import {
  blankSolution,
  chemicalClassifications,
  hasPurity,
  notApplicable,
  submissionSolutionSchema,
  solventOption,
  solventOptions,
  unknown,
  validateImage,
  type Solution,
} from "../domain";
import { classificationLabels, solventLabels, submittedSolutionFields } from "../chemistryLabels";
import { Icon, Modal, Notice } from "../ui";
import SearchField from "./SearchField";
type Method = "manual" | "search" | "camera" | null;
type TextFieldKey = "name" | "formula" | "cas" | "concentration" | "temperature" | "quantity";
export interface ImageAttachment {
  file: File;
  url: string;
}
export function SolutionCard({
  letter,
  value,
  onChange,
  image,
  onImage,
  initialMethod,
}: {
  letter: "A" | "B";
  value: Solution | null;
  onChange: (v: Solution | null) => void;
  image: ImageAttachment | null;
  onImage: (v: ImageAttachment | null) => void;
  initialMethod?: string | null;
}) {
  const t = useText();
  const language = useLanguage();
  const [method, setMethod] = useState<Method>(
    initialMethod === "camera"
      ? "camera"
      : initialMethod === "manual"
        ? "manual"
        : null,
  );
  const [form, setForm] = useState<Solution>(value ?? { ...blankSolution });
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [query, setQuery] = useState("");
  const [error, setError] = useState("");
  const fileRef = useRef<HTMLInputElement>(null);
  const results = usePublicCatalog(method === "search");
  const matches = results.data?.filter((c) => matchesCatalogChemical(c, normalizeCatalogTerm(query))) ?? [];
  const update = <K extends keyof Solution,>(key: K, v: Solution[K]) =>
    setForm((f) => ({
      ...f,
      [key]: v,
      source: ["name", "formula", "cas"].includes(key)
        ? "Manual entry"
        : f.source,
    }));
  function accept(file?: File) {
    if (!file) return;
    const issue = validateImage(file);
    if (issue) {
      setError(issue);
      return;
    }
    onImage({ file, url: URL.createObjectURL(file) });
    setForm(value ?? { ...blankSolution });
    setErrors({});
    setError("");
    setMethod("manual");
  }
  function manual() {
    setForm(value ?? { ...blankSolution });
    setErrors({});
    setMethod("manual");
  }
  function submit(e: React.FormEvent) {
    e.preventDefault();
    const parsed = submissionSolutionSchema.safeParse({
      ...form,
      ph: form.ph ?? unknown,
      purity: hasPurity(form.solvent) ? form.purity?.trim() || unknown : undefined,
      customClassification: form.customClassification?.trim() || undefined,
    });
    if (!parsed.success) {
      setErrors(
        Object.fromEntries(
          parsed.error.issues.map((i) => [String(i.path[0]), language === "ar" ? t("submissionInvalid") : i.message]),
        ),
      );
      return;
    }
    onChange(parsed.data);
    setMethod(null);
  }
  const field = (key: TextFieldKey, label: string, numeric = false) => (
    <TextField
      key={key}
      id={"input-" + letter + "-" + key}
      fullWidth
      label={label}
      value={numeric && key !== "temperature" && form[key] === unknown ? "" : form[key]}
      required={["name", "quantity", "concentration"].includes(key)}
      error={!!errors[key]}
      helperText={errors[key]}
      onChange={(e) => update(key, e.target.value)}
      slotProps={{
        htmlInput: { inputMode: numeric ? "decimal" : "text", maxLength: 200 },
        input: {
          endAdornment:
            ["name", "quantity", "concentration"].includes(key) ? undefined : (
              <InputAdornment position="end">
                <Button
                  className="unknown-action"
                  type="button"
                  size="small"
                  aria-label={t("unknown") + ": " + label}
                  onClick={() =>
                    update(key, form[key] === unknown ? "" : unknown)
                  }
                >
                  {form[key] === unknown ? t("editUnknown") : t("unknown")}
                </Button>
              </InputAdornment>
            ),
        },
      }}
    />
  );
  const selection = <K extends "unit" | "state" | "quantityUnit",>(
    key: K,
    label: string,
    options: Solution[K][],
  ) => (
    <TextField
      fullWidth
      select required={["unit", "quantityUnit", "state"].includes(key)}
      label={label}
      value={form[key]}
      onChange={(e) => update(key, e.target.value as Solution[K])}
      error={!!errors[key]}
      helperText={errors[key]}
      slotProps={{ select: { native: true } }}
    >
      {options.map((v) => (
        <option key={v} value={v}>
          {v === "Unknown" ? t("unknown") : key === "state" && language === "ar"
            ? ({ Liquid: "سائل", Solid: "صلب", Gas: "غاز" } as Record<string, string>)[v] : v}
        </option>
      ))}
    </TextField>
  );
  const selectedSolvent = solventOption(form.solvent);
  const customSolvent = form.solvent === "Other" ? form.customSolvent ?? "" : form.solvent;
  const phStatus = form.ph === notApplicable ? notApplicable
    : form.ph === undefined || form.ph === unknown ? unknown : "manual";
  return (
    <>
      <section className={`solution-card ${value ? "filled" : ""}`}>
        <div className="solution-top">
          <span className={`solution-letter ${letter.toLowerCase()}`}>
            {letter}
          </span>
          <div>
            <h3>
              {t("solution")} {letter}
            </h3>
            <span className="muted small">
              {value ? t("ready") : t("selectText")}
            </span>
          </div>
          {value && (
            <button
              className="icon-button ml-auto"
              onClick={() => onChange(null)}
              aria-label={`${t("remove")} ${t("solution")} ${letter}`}
            >
              <Icon name="close" />
            </button>
          )}
        </div>
        {image && (
          <div className="image-strip">
            <img src={image.url} alt={`${t("photo")} ${letter}`} />
            <div>
              <strong>{t("photo")}</strong>
              <p>{t("imageUnavailable")}</p>
            </div>
            <button
              className="icon-button"
              aria-label={t("clearImage")}
              onClick={() => onImage(null)}
            >
              <Icon name="delete" />
            </button>
          </div>
        )}
        {value ? (
          <div className="chemical-summary">
            <div className="formula">{value.formula}</div>
            <h3>{value.name}</h3>
            <div className="summary-grid">
              <span>
                {t("cas")}
                <strong>{value.cas}</strong>
              </span>
              <span>
                {t("concentration")}
                <strong>
                  {value.concentration === "Unknown"
                    ? t("unknown")
                    : `${value.concentration} ${value.unit}`}
                </strong>
              </span>
              <span>
                {t("state")}
                <strong>{value.state === unknown ? t("unknown") : language === "ar"
                  ? { Liquid: "سائل", Solid: "صلب", Gas: "غاز" }[value.state] : value.state}</strong>
              </span>
              <span>
                {t("identifySource")}
                <strong>{value.source}</strong>
              </span>
              {submittedSolutionFields(value, language).map(([key, text]) => (
                <span key={key}>{t(key)}<strong dir="auto">{text}</strong></span>
              ))}
            </div>
            <p className="small muted">{t("confidence")}</p>
            <button className="button subtle full" onClick={manual}>
              <Icon name="edit" />
              {t("replace")}
            </button>
          </div>
        ) : (
          <div className="solution-empty">
            <div className={`flask-icon ${letter.toLowerCase()}`}>
              <Icon name={letter === "A" ? "science" : "experiment"} />
            </div>
            <h3>{t("select")}</h3>
            <p>{t("selectText")}</p>
          </div>
        )}
        <div className="method-grid">
          <Button
            variant="outlined"
            onClick={() => setMethod("camera")}
            startIcon={<Icon name="photo_camera" />}
          >
            {t("camera")}
          </Button>
          <Button
            variant="outlined"
            onClick={() => fileRef.current?.click()}
            startIcon={<Icon name="upload" />}
          >
            {t("upload")}
          </Button>
          <Button
            variant="outlined"
            onClick={() => setMethod("search")}
            startIcon={<Icon name="search" />}
          >
            {t("search")}
          </Button>
          <Button
            variant="outlined"
            onClick={manual}
            startIcon={<Icon name="edit_note" />}
          >
            {t("manual")}
          </Button>
        </div>
        <input
          ref={fileRef}
          className="sr-only"
          type="file"
          accept="image/jpeg,image/png,image/webp"
          onChange={(e) => {
            accept(e.target.files?.[0]);
            e.target.value = "";
          }}
          aria-label={`${t("upload")} ${letter}`}
        />
        {error && <Notice kind="error">{error}</Notice>}
      </section>
      {method === "camera" && (
        <Camera
          onClose={() => setMethod(null)}
          onCapture={accept}
          onFallback={() => {
            setMethod(null);
            fileRef.current?.click();
          }}
        />
      )}
      {method === "search" && (
        <Modal
          title={`${t("searchSelect")} · ${letter}`}
          onClose={() => setMethod(null)}
        >
          <SearchField
            autoFocus
            accessibleName={t("searchSelect")}
            placeholder={t("catalogSearchPlaceholder")}
            helperText={t("sourceSelection")}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
          <div className="search-results" style={{ maxHeight: "50vh", overflowY: "auto" }}>
            {results.isPending ? (
              <div className="skeleton" />
            ) : results.isError ? (
              <Notice kind="error">{t("catalogUnavailable")} <Button onClick={() => void results.refetch()}>{t("retry")}</Button></Notice>
            ) : matches.length ? (
              matches.map((c) => (
                <button
                  className="search-result"
                  key={c.id}
                  onClick={() => {
                    setForm({
                      ...blankSolution,
                      name: c.nameEn,
                      formula: c.formula ?? unknown,
                      cas: c.cas ?? unknown,
                      source: "Manual entry",
                    });
                    setMethod("manual");
                    setErrors({});
                  }}
                >
                  <span className="mini-formula">{c.formula}</span>
                  <span>
                    <strong>{language === "ar" ? c.nameAr : c.nameEn}</strong>
                    <small>
                      CAS {c.cas ?? "—"} · {c.category ? labLabel(language, c.category) : t("catalogNotRecorded")}
                      {c.concentration && <> · {c.concentration}</>}
                    </small>
                  </span>
                  <Icon name="add_circle" />
                </button>
              ))
            ) : (
              <p>{t("empty")}</p>
            )}
          </div>
        </Modal>
      )}
      {method === "manual" && (
        <Modal
          title={`${t("solution")} ${letter} · ${t("manual")}`}
          onClose={() => setMethod(null)}
        >
          <form onSubmit={submit}>
            <p className="muted small">{t("unknownHint")}</p>
            {image && <Notice>{t("imageNotice")}</Notice>}
            <div className="form-grid">
              {field("name", t("name"))}
              {field("formula", t("formula"))}
              {field("cas", t("cas"))}
              {field("concentration", t("concentration"), true)}
              {selection("unit", t("unit"), [
                "Unknown",
                "% w/w",
                "% v/v",
                "mol/L",
                "g/L",
              ])}
              <TextField id={`input-${letter}-solvent`} fullWidth select label={t("solvent")}
                value={selectedSolvent} slotProps={{ select: { native: true } }}
                onChange={(event) => setForm((current) => ({
                  ...current, solvent: event.target.value, customSolvent: undefined, purity: undefined,
                }))}>
                {solventOptions.map((option) => <option key={option} value={option}>{solventLabels[option][language]}</option>)}
              </TextField>
              {selectedSolvent === "Other" && <TextField id={`input-${letter}-custom-solvent`} fullWidth
                label={t("customSolvent")} value={customSolvent} error={Boolean(errors.customSolvent)} helperText={errors.customSolvent}
                slotProps={{ htmlInput: { maxLength: 200, dir: "auto" } }}
                onChange={(event) => setForm((current) => ({ ...current, solvent: "Other", customSolvent: event.target.value }))} />}
              {hasPurity(selectedSolvent) && <TextField id={`input-${letter}-purity`} fullWidth
                label={t("purity")} value={form.purity === unknown ? "" : form.purity ?? ""} placeholder={t("unknown")}
                error={Boolean(errors.purity)} helperText={t(errors.purity ? "purityInvalid" : "purityHint")}
                slotProps={{ htmlInput: { inputMode: "decimal", maxLength: 64 } }}
                onChange={(event) => update("purity", event.target.value)} />}
              <TextField id={`input-${letter}-ph-status`} fullWidth select label={t("phStatus")}
                value={phStatus} helperText={t("phHint")} slotProps={{ select: { native: true } }}
                onChange={(event) => update("ph", event.target.value === "manual" ? "" : event.target.value)}>
                <option value={unknown}>{t("unknown")}</option>
                <option value={notApplicable}>{t("notApplicable")}</option>
                <option value="manual">{t("enterPh")}</option>
              </TextField>
              {phStatus === "manual" && <TextField id={`input-${letter}-ph`} fullWidth
                label={t("preMixingPh")} value={form.ph} error={Boolean(errors.ph)}
                helperText={errors.ph && t("phInvalid")}
                slotProps={{ htmlInput: { inputMode: "decimal", maxLength: 64 } }}
                onChange={(event) => { update("ph", event.target.value); setErrors((previous) => ({ ...previous, ph: "" })); }} />}
              {selection("state", t("state"), [
                "Unknown",
                "Liquid",
                "Solid",
                "Gas",
              ])}
              {field("temperature", t("temperature"), true)}
              {field("quantity", t("quantity"), true)}
              {selection("quantityUnit", t("quantityUnit"), [
                "Unknown",
                "mL",
                "L",
                "g",
                "kg",
              ])}
              <fieldset className="wide request-fields" aria-describedby={`classifications-${letter}-hint`}>
                <legend>{t("chemicalClassification")}</legend>
                <p id={`classifications-${letter}-hint`} className="small muted">{t("classificationHint")}</p>
                <div className="chemical-choices">
                  {chemicalClassifications.map((classification) => (
                    <FormControlLabel key={classification} label={classificationLabels[classification][language]}
                      control={<Checkbox size="small" checked={form.classifications?.includes(classification) ?? false}
                        onChange={(_, checked) => setForm((current) => {
                          const labels = (current.classifications ?? []).filter((item) => item !== classification && (!checked || item !== unknown));
                          const classifications: Solution["classifications"] = checked && classification === unknown ? [unknown] : checked ? [...labels, classification] : labels;
                          return { ...current, classifications,
                            customClassification: classifications.includes("Other") ? current.customClassification : undefined };
                        })} />} />
                  ))}
                </div>
                {errors.classifications && <p role="alert">{errors.classifications}</p>}
                {form.classifications?.includes("Other") && <TextField id={`input-${letter}-custom-classification`} fullWidth
                  label={t("customClassification")} value={form.customClassification ?? ""}
                  slotProps={{ htmlInput: { maxLength: 200, dir: "auto" } }}
                  onChange={(event) => update("customClassification", event.target.value)} />}
              </fieldset>
              <TextField
                className="wide"
                label={t("notes")}
                multiline
                rows={3}
                value={form.notes}
                onChange={(e) => update("notes", e.target.value)}
                slotProps={{ htmlInput: { maxLength: 2000 } }}
              />
            </div>
            <div className="modal-actions">
              <Button type="button" onClick={() => setMethod(null)}>
                {t("cancel")}
              </Button>
              <Button variant="contained" type="submit">
                {t("confirm")}
              </Button>
            </div>
          </form>
        </Modal>
      )}
    </>
  );
}
function Camera({
  onClose,
  onCapture,
  onFallback,
}: {
  onClose: () => void;
  onCapture: (f: File) => void;
  onFallback: () => void;
}) {
  const t = useText();
  const video = useRef<HTMLVideoElement>(null);
  const stream = useRef<MediaStream | null>(null);
  const [error, setError] = useState(() =>
    typeof navigator.mediaDevices?.getUserMedia === "function"
      ? ""
      : "Camera access is unavailable. Use image upload instead.",
  );
  const [ready, setReady] = useState(false);
  const [preview, setPreview] = useState<ImageAttachment | null>(null);
  useEffect(() => {
    let active = true;
    if (!navigator.mediaDevices?.getUserMedia) return;
    navigator.mediaDevices
      .getUserMedia({
        video: { facingMode: { ideal: "environment" } },
        audio: false,
      })
      .then((s) => {
        if (!active) {
          s.getTracks().forEach((track) => track.stop());
          return;
        }
        stream.current = s;
        if (video.current) video.current.srcObject = s;
      })
      .catch((e) => {
        if (active)
          setError(
            e instanceof DOMException && e.name === "NotAllowedError"
              ? "Camera permission was denied. Allow camera access in your browser or upload an image."
              : "No camera is available or the camera is in use. Upload an image instead.",
          );
      });
    return () => {
      active = false;
      stream.current?.getTracks().forEach((track) => track.stop());
    };
  }, []);
  useEffect(
    () => () => {
      if (preview) URL.revokeObjectURL(preview.url);
    },
    [preview],
  );
  function capture() {
    const v = video.current;
    if (!v?.videoWidth) return;
    const canvas = document.createElement("canvas");
    const scale = Math.min(1, 2000 / v.videoWidth);
    canvas.width = v.videoWidth * scale;
    canvas.height = v.videoHeight * scale;
    canvas.getContext("2d")?.drawImage(v, 0, 0, canvas.width, canvas.height);
    canvas.toBlob(
      (blob) => {
        if (blob) {
          const file = new File([blob], "label-photo.jpg", {
            type: "image/jpeg",
          });
          setPreview({ file, url: URL.createObjectURL(file) });
        }
      },
      "image/jpeg",
      0.85,
    );
  }
  return (
    <Modal title={t("camera")} onClose={onClose}>
      <Notice>{t("imageNotice")}</Notice>
      {error ? (
        <Notice kind="error">{error}</Notice>
      ) : (
        <>
          <video
            ref={video}
            autoPlay
            playsInline
            muted
            onLoadedData={() => setReady(true)}
            className={preview ? "hidden" : "camera-video"}
          />
          {preview && (
            <img
              className="camera-preview"
              src={preview.url}
              alt={t("photo")}
            />
          )}
        </>
      )}
      <div className="modal-actions">
        {preview ? (
          <>
            <button className="button subtle" onClick={() => setPreview(null)}>
              {t("retake")}
            </button>
            <button
              className="button primary"
              onClick={() => {
                onCapture(preview.file);
              }}
            >
              {t("confirm")}
            </button>
          </>
        ) : (
          <button
            className="button primary"
            disabled={!ready || !!error}
            onClick={capture}
          >
            <Icon name="photo_camera" />
            {t("capture")}
          </button>
        )}
        <button className="button subtle" onClick={onFallback}>
          {t("upload")}
        </button>
      </div>
    </Modal>
  );
}

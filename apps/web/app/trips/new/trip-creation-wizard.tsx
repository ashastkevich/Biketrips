"use client";

import type { City, DifficultyLevel, OrganizerContext, UnpavedSurfaceDetail } from "@biketrips/domain";
import { useRouter } from "next/navigation";
import { useEffect, useMemo, useRef, useState } from "react";

import { savePostAuthReturnTo } from "../../auth/post-auth-return";
import { unpavedSurfaceDetailLabels } from "../../lib/labels";
import { isAvailableOrganizerContext } from "../../lib/organizer-contexts";
import { Button, Card, LinkButton, TripCard } from "../../ui/components";
import {
  Chip,
  DifficultySelect,
  FileField,
  FormField,
  Stepper,
  Switch,
  TextareaField,
  TextField,
  type StepperSaveStatus,
} from "../../ui/form-controls";
import type { AuthProvider } from "../../ui/auth-options";
import { AuthOptionsDialog } from "../../ui/auth-options-dialog";
import componentStyles from "../../ui/components.module.css";
import { getMapTilerApiKey } from "../../maps/map-config";
import { parseGpxRoute } from "../../maps/gpx";
import { isValidMapPoint } from "../../maps/map-types";
import { RouteMapLoader } from "../../maps/route-map-loader";
import { formatDistance, getRouteStartDistance, isFarRouteStart } from "../../maps/route-start";
import { DEFAULT_TRIP_TIME_ZONE, getTodayInTimeZone, toTripStartAt } from "../../lib/trip-time";
import { StartLocationPicker } from "./start-location-picker";
import { NEW_TRIP_DRAFT_KEY } from "./draft-storage";
import styles from "./trip-creation-wizard.module.css";

function classes(...values: Array<string | false | null | undefined>) {
  return values.filter(Boolean).join(" ");
}

const coverTemplates = [
  { src: "/img/trip-cover-forest-road.webp", label: "Велосипедисты на лесной дороге" },
  { src: "/img/trip-cover-group-ride.webp", label: "Группа в загородной поездке" },
  { src: "/img/trip-cover-route.webp", label: "Велосипедный маршрут" },
  { src: "/img/trip-cover-social-ride.webp", label: "Совместная велопрогулка" },
];
const defaultCoverImage = coverTemplates[1]!.src;
const maxRouteGpxBytes = 1_000_000;

export interface TripDraft {
  organizerId: string;
  cityId: string;
  title: string;
  date: string;
  time: string;
  startLocationName: string;
  startLat: string;
  startLng: string;
  distanceKm: string;
  averageSpeed: string;
  paceMin: string;
  paceMax: string;
  difficulty: string;
  asphaltPercent: string;
  unpavedPercent: string;
  unpavedSurfaceDetails: UnpavedSurfaceDetail[];
  hasParticipantLimit: boolean;
  maxParticipants: string;
  registrationMode: string;
  coverImage: string;
  description: string;
  routeDescription: string;
  routeGpxFileName: string;
  routeGpxDownloadUrl: string;
  equipmentRequirements: string;
  rules: string;
}

const initialDraft: TripDraft = {
  organizerId: "",
  cityId: "",
  title: "",
  date: "",
  time: "10:00",
  startLocationName: "",
  startLat: "",
  startLng: "",
  distanceKm: "40",
  averageSpeed: "21",
  paceMin: "18",
  paceMax: "24",
  difficulty: "medium",
  asphaltPercent: "100",
  unpavedPercent: "0",
  unpavedSurfaceDetails: [],
  hasParticipantLimit: false,
  maxParticipants: "12",
  registrationMode: "automatic",
  coverImage: defaultCoverImage,
  description: "",
  routeDescription: "",
  routeGpxFileName: "",
  routeGpxDownloadUrl: "",
  equipmentRequirements: "",
  rules: "",
};

function getPersistableDraft(draft: TripDraft): TripDraft {
  return {
    ...draft,
    routeGpxFileName: "",
    routeGpxDownloadUrl: "",
  };
}

function getDisplayRouteGpxUrl(url: string): string {
  return url.startsWith("/trips/") ? `/api${url}` : url;
}

function getDisplayCoverImage(coverImage: string): string {
  return coverImage.startsWith("/trips/") &&
    (coverImage.includes("/cover-image") || coverImage.includes("/pending-cover-image"))
    ? `/api${coverImage}`
    : coverImage;
}

interface TripCreationWizardProps {
  action: (formData: FormData) => void | Promise<void>;
  canPublish: boolean;
  mode?: "create" | "edit";
  /** Edit mode for an unpublished draft: offer both "save draft" and "submit for review". */
  isDraft?: boolean;
  cancelHref?: string;
  isRegistered?: boolean;
  initialStep?: 1 | 2 | 3;
  initialValues?: Partial<TripDraft>;
  persistDraft?: boolean;
  cities: City[];
  organizerContexts?: OrganizerContext[];
  /**
   * Imported trips: distance, difficulty, surface and coordinates may stay "Не указано",
   * and sign-up happens outside the site, so there is no participant limit.
   */
  allowUnknownConditions?: boolean;
}

export function TripCreationWizard({
  action,
  canPublish,
  mode = "create",
  isDraft = false,
  cancelHref = "/",
  isRegistered = false,
  initialStep = 1,
  initialValues,
  persistDraft = true,
  cities,
  organizerContexts = [],
  allowUnknownConditions = false,
}: TripCreationWizardProps) {
  const defaultDraft = useMemo(() => ({ ...initialDraft, ...initialValues }), [initialValues]);
  const router = useRouter();
  const [step, setStep] = useState<number>(initialStep);
  const [draft, setDraft] = useState<TripDraft>(() => defaultDraft);
  const [saveStatus, setSaveStatus] = useState<StepperSaveStatus>("idle");
  const [showDetails, setShowDetails] = useState(
    Boolean(
      initialValues?.routeDescription ||
      initialValues?.routeGpxFileName ||
      initialValues?.equipmentRequirements ||
      initialValues?.rules
    )
  );
  const [stepError, setStepError] = useState("");
  const [showAuth, setShowAuth] = useState(false);
  const [customCoverUrl, setCustomCoverUrl] = useState("");
  const [customCoverName, setCustomCoverName] = useState("");
  const [isTitleEdited, setIsTitleEdited] = useState(Boolean(defaultDraft.title));
  const [routeGpxError, setRouteGpxError] = useState("");
  const [showRouteMap, setShowRouteMap] = useState(false);
  const [routeGpxPreviewContent, setRouteGpxPreviewContent] = useState("");
  const routeGpxPreview = useMemo(
    () => (routeGpxPreviewContent ? parseGpxRoute(routeGpxPreviewContent) : null),
    [routeGpxPreviewContent]
  );
  // When editing, the already saved GPX is loaded too, so the distance check covers it.
  const [savedRouteGpx, setSavedRouteGpx] = useState<{ url: string; content: string } | null>(null);
  const savedRoute = useMemo(
    () =>
      savedRouteGpx && savedRouteGpx.url === draft.routeGpxDownloadUrl
        ? parseGpxRoute(savedRouteGpx.content)
        : null,
    [draft.routeGpxDownloadUrl, savedRouteGpx]
  );
  const [confirmedFarStartKey, setConfirmedFarStartKey] = useState("");
  const farStartConfirmationRef = useRef<HTMLInputElement>(null);
  const [removeRouteGpx, setRemoveRouteGpx] = useState(false);
  const coverFileRef = useRef<HTMLInputElement>(null);
  const routeGpxFileRef = useRef<HTMLInputElement>(null);
  const initialPersistSkippedRef = useRef(false);
  const restoredDraftPendingRef = useRef(false);

  useEffect(() => {
    if (!persistDraft) return;

    const saved = window.localStorage.getItem(NEW_TRIP_DRAFT_KEY);
    if (saved) {
      try {
        const savedDraft = JSON.parse(saved) as Partial<TripDraft>;
        setDraft({
          ...defaultDraft,
          ...savedDraft,
          hasParticipantLimit: savedDraft.hasParticipantLimit ?? defaultDraft.hasParticipantLimit,
          routeGpxFileName: defaultDraft.routeGpxFileName,
          routeGpxDownloadUrl: defaultDraft.routeGpxDownloadUrl,
        });
        restoredDraftPendingRef.current = true;
      } catch {
        window.localStorage.removeItem(NEW_TRIP_DRAFT_KEY);
      }
    }
  }, [defaultDraft, persistDraft]);

  useEffect(() => {
    if (mode !== "create") return;
    setDraft((current) => isAvailableOrganizerContext(organizerContexts, current.organizerId)
      ? current
      : { ...current, organizerId: organizerContexts[0]?.organizer.id ?? "" });
  }, [mode, organizerContexts]);

  useEffect(() => {
    if (!persistDraft) return;

    if (!initialPersistSkippedRef.current) {
      initialPersistSkippedRef.current = true;
      return;
    }

    if (restoredDraftPendingRef.current) {
      restoredDraftPendingRef.current = false;
      return;
    }

    setSaveStatus("saving");
    const timeout = window.setTimeout(() => {
      try {
        window.localStorage.setItem(NEW_TRIP_DRAFT_KEY, JSON.stringify(getPersistableDraft(draft)));
        setSaveStatus("saved");
      } catch {
        setSaveStatus("error");
      }
    }, 250);

    return () => window.clearTimeout(timeout);
  }, [draft, persistDraft]);

  useEffect(
    () => () => {
      if (customCoverUrl) URL.revokeObjectURL(customCoverUrl);
    },
    [customCoverUrl]
  );

  useEffect(() => {
    const url = draft.routeGpxDownloadUrl;
    if (!url || routeGpxPreviewContent || savedRouteGpx?.url === url) return;

    let cancelled = false;
    fetch(getDisplayRouteGpxUrl(url))
      .then((response) => (response.ok ? response.text() : Promise.reject(new Error("GPX"))))
      .then((content) => {
        if (!cancelled) setSavedRouteGpx({ url, content });
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [draft.routeGpxDownloadUrl, routeGpxPreviewContent, savedRouteGpx?.url]);

  const suggestedTitle = useMemo(() => {
    const distance = draft.distanceKm ? ` · ${draft.distanceKm} км` : "";
    return `Велопоездка${distance}`;
  }, [draft.distanceKm]);

  function update<K extends keyof TripDraft>(key: K, value: TripDraft[K]) {
    setDraft((current) => ({ ...current, [key]: value }));
    setStepError("");
  }

  function updateAverageSpeed(value: string) {
    setDraft((current) => ({
      ...current,
      averageSpeed: value,
      paceMin: value,
      paceMax: value,
    }));
    setStepError("");
  }

  function updateAsphaltPercent(rawValue: string) {
    const asphaltPercent = Math.min(100, Math.max(0, Number(rawValue) || 0));
    setDraft((current) => ({
      ...current,
      asphaltPercent: String(asphaltPercent),
      unpavedPercent: String(100 - asphaltPercent),
      unpavedSurfaceDetails: asphaltPercent === 100 ? [] : current.unpavedSurfaceDetails,
    }));
    setStepError("");
  }

  function toggleUnpavedSurfaceDetail(value: UnpavedSurfaceDetail) {
    setDraft((current) => ({
      ...current,
      unpavedSurfaceDetails: current.unpavedSurfaceDetails.includes(value)
        ? current.unpavedSurfaceDetails.filter((detail) => detail !== value)
        : [...current.unpavedSurfaceDetails, value],
    }));
  }

  async function updateRouteGpx(file: File | undefined) {
    setRouteGpxError("");
    setShowRouteMap(false);
    setRouteGpxPreviewContent("");

    if (!file) return;
    if (!file.name.toLowerCase().endsWith(".gpx")) {
      setRouteGpxError("Загрузите файл с расширением .gpx.");
      if (routeGpxFileRef.current) routeGpxFileRef.current.value = "";
      return;
    }
    if (file.size > maxRouteGpxBytes) {
      setRouteGpxError("GPX-файл должен быть не больше 1 МБ.");
      if (routeGpxFileRef.current) routeGpxFileRef.current.value = "";
      return;
    }

    const content = await file.text();
    if (!/<gpx[\s>]/i.test(content)) {
      setRouteGpxError("Не удалось найти GPX-разметку в файле.");
      if (routeGpxFileRef.current) routeGpxFileRef.current.value = "";
      return;
    }

    setDraft((current) => ({
      ...current,
      routeGpxFileName: file.name,
    }));
    setRouteGpxPreviewContent(content);
    setRemoveRouteGpx(false);
    setShowRouteMap(true);
  }

  function clearRouteGpx() {
    const shouldRemoveSavedFile = Boolean(draft.routeGpxDownloadUrl);
    setDraft((current) => ({
      ...current,
      routeGpxFileName: "",
      routeGpxDownloadUrl: "",
    }));
    setRouteGpxPreviewContent("");
    setRemoveRouteGpx(shouldRemoveSavedFile);
    setRouteGpxError("");
    setShowRouteMap(false);
    if (routeGpxFileRef.current) routeGpxFileRef.current.value = "";
  }

  function validateStep(currentStep: number): boolean {
    const effectiveTitle = draft.title || (isTitleEdited ? "" : suggestedTitle);

    if (
      currentStep === 1 &&
      allowUnknownConditions &&
      (!effectiveTitle.trim() || !draft.date || !draft.time || !draft.startLocationName)
    ) {
      setStepError("Заполните название, дату, время и место старта.");
      return false;
    }

    if (
      currentStep === 1 &&
      !allowUnknownConditions &&
      (!effectiveTitle.trim() ||
        !draft.date ||
        !draft.time ||
        !draft.startLocationName ||
        !draft.startLat ||
        !draft.startLng ||
        !draft.distanceKm ||
        !draft.averageSpeed)
    ) {
      setStepError("Заполните название, дату, время, место старта, дистанцию и среднюю скорость.");
      return false;
    }

    if (currentStep === 1 && new Date(startAt).getTime() <= Date.now()) {
      setStepError("Дата и время старта должны быть в будущем.");
      return false;
    }

    if (currentStep === 1 && draft.averageSpeed && Number(draft.averageSpeed) <= 0) {
      setStepError("Средняя скорость должна быть больше нуля.");
      return false;
    }

    return true;
  }

  function goNext() {
    if (!validateStep(step)) return;
    setStep((current) => Math.min(3, current + 1));
    window.scrollTo({ top: 0, behavior: "smooth" });
  }

  function goBack() {
    setStep((current) => Math.max(1, current - 1));
    setStepError("");
    window.scrollTo({ top: 0, behavior: "smooth" });
  }

  function startAuthorization(provider: AuthProvider) {
    const returnTo = mode === "edit" ? cancelHref : "/trips/new?step=3";
    if (mode === "create") savePostAuthReturnTo(returnTo);
    router.push(`/auth/${provider}?returnTo=${encodeURIComponent(returnTo)}`);
  }

  const title = draft.title || (isTitleEdited ? "" : suggestedTitle);
  const selectedCity = cities.find((city) => city.id === draft.cityId) ?? cities[0];
  const startAt =
    draft.date && draft.time
      ? toTripStartAt(draft.date, draft.time, selectedCity?.timezone ?? DEFAULT_TRIP_TIME_ZONE)
      : "";
  const todayInCity = getTodayInTimeZone(selectedCity?.timezone ?? DEFAULT_TRIP_TIME_ZONE);
  const localStartAt = draft.date && draft.time ? `${draft.date}T${draft.time}` : "";
  const selectedCover = customCoverUrl || draft.coverImage || defaultCoverImage;
  const previewCover =
    customCoverUrl || getDisplayCoverImage(draft.coverImage || defaultCoverImage);
  const mapTilerApiKey = getMapTilerApiKey();
  const draftStartPoint = { lat: Number(draft.startLat), lng: Number(draft.startLng) };
  const routeMapStart =
    draft.startLat && draft.startLng && isValidMapPoint(draftStartPoint) ? draftStartPoint : null;
  const checkedRoute = routeGpxPreview ?? savedRoute;
  const routeStartDistance = getRouteStartDistance(routeMapStart, checkedRoute);
  const isFarStart = isFarRouteStart(routeStartDistance);
  // A new meeting point or GPX file needs a new confirmation.
  const farStartKey =
    isFarStart && checkedRoute
      ? `${draft.startLat},${draft.startLng}|${checkedRoute.points[0]!.lat},${checkedRoute.points[0]!.lng}`
      : "";
  const isFarStartConfirmed = farStartKey !== "" && confirmedFarStartKey === farStartKey;

  return (
    <form
      action={action}
      className={styles.layout}
      onSubmit={(event) => {
        // Saving a draft is not publishing, so it does not need the confirmation yet.
        const submitter = (event.nativeEvent as SubmitEvent).submitter as HTMLButtonElement | null;
        if (isFarStart && !isFarStartConfirmed && submitter?.value !== "draft") {
          event.preventDefault();
          setStep(3);
          setStepError("Подтвердите расстояние от места сбора до начала маршрута.");
          farStartConfirmationRef.current?.focus();
          return;
        }
        if (!canPublish) {
          event.preventDefault();
          if (isRegistered) {
            router.push("/profile?verifyPhone=1");
          } else {
            setShowAuth(true);
          }
          return;
        }
      }}
    >
      {allowUnknownConditions ? (
        <input name="allowUnknownConditions" type="hidden" value="true" />
      ) : null}
      {mode === "create" ? <input name="organizerId" type="hidden" value={draft.organizerId} /> : null}
      <input name="cityId" type="hidden" value={draft.cityId} />
      <input name="title" type="hidden" value={title} />
      <input name="startAt" type="hidden" value={startAt} />
      <input name="localStartAt" type="hidden" value={localStartAt} />
      <input name="startLocationName" type="hidden" value={draft.startLocationName} />
      <input name="startLat" type="hidden" value={draft.startLat} />
      <input name="startLng" type="hidden" value={draft.startLng} />
      <input name="distanceKm" type="hidden" value={draft.distanceKm} />
      <input name="paceMin" type="hidden" value={draft.paceMin} />
      <input name="paceMax" type="hidden" value={draft.paceMax} />
      <input name="difficulty" type="hidden" value={draft.difficulty} />
      <input name="asphaltPercent" type="hidden" value={draft.asphaltPercent} />
      <input name="unpavedPercent" type="hidden" value={draft.unpavedPercent} />
      {draft.unpavedSurfaceDetails.map((detail) => (
        <input name="unpavedSurfaceDetails" type="hidden" value={detail} key={detail} />
      ))}
      <input name="hasParticipantLimit" type="hidden" value={String(draft.hasParticipantLimit)} />
      {draft.hasParticipantLimit ? (
        <input name="maxParticipants" type="hidden" value={draft.maxParticipants} />
      ) : null}
      <input name="registrationMode" type="hidden" value={draft.registrationMode} />
      <input name="coverImage" type="hidden" value={customCoverUrl ? "" : selectedCover} />
      <input name="removeRouteGpx" type="hidden" value={String(removeRouteGpx)} />

      <div className={styles.main}>
        <Stepper
          steps={[
            { id: "1", label: "Когда и где" },
            { id: "2", label: "Условия" },
            { id: "3", label: "Публикация" },
          ]}
          currentStep={String(step)}
          saveStatus={saveStatus}
          onStepChange={(stepId) => setStep(Number(stepId))}
        />

        <Card className={styles.panel} padding="large">
          {step === 1 ? (
            <>
              <div className={styles.heading}>
                <p className={styles.eyebrow}>
                  {mode === "edit" ? "Редактирование · шаг 1 из 3" : "Шаг 1 из 3"}
                </p>
                <h1>Когда и где встречаемся?</h1>
                <p>Начните с главного — участники сразу поймут, подходит ли им поездка.</p>
              </div>
              <div className={styles.formGrid}>
                {mode === "create" && organizerContexts.length > 1 ? <FormField className={styles.span2} label="Кто организует поездку" hint="Клубная поездка сохранит доступ всей команды клуба согласно её ролям." required>
                  <select className={componentStyles.input} required value={draft.organizerId} onChange={(event) => update("organizerId", event.target.value)}>
                    {organizerContexts.map((context) => <option value={context.organizer.id} key={context.organizer.id}>{context.organizer.kind === "club" ? `Клуб · ${context.organizer.displayName}` : `Лично · ${context.organizer.displayName}`}</option>)}
                  </select>
                </FormField> : null}
                <FormField className={styles.span2} label="Город" required>
                  <select
                    className={componentStyles.input}
                    required
                    value={draft.cityId}
                    onChange={(event) => update("cityId", event.target.value)}
                  >
                    {cities.map((city) => (
                      <option value={city.id} key={city.id}>
                        {city.name}
                      </option>
                    ))}
                  </select>
                </FormField>
                <FormField
                  className={styles.span2}
                  label="Название"
                  hint={!draft.title ? "Мы предложили название — его можно изменить" : undefined}
                  required
                >
                  <TextField
                    name="title"
                    minLength={4}
                    required
                    value={title}
                    onChange={(event) => {
                      setIsTitleEdited(true);
                      update("title", event.target.value);
                    }}
                  />
                </FormField>
                <FormField label="Дата" required>
                  <TextField
                    type="date"
                    required
                    min={todayInCity}
                    value={draft.date}
                    onChange={(event) => update("date", event.target.value)}
                  />
                </FormField>
                <FormField label="Время старта" required>
                  <TextField
                    type="time"
                    required
                    value={draft.time}
                    onChange={(event) => update("time", event.target.value)}
                  />
                </FormField>
                <div className={styles.span2}>
                  <StartLocationPicker
                    cityCenter={
                      selectedCity?.centerLat != null && selectedCity?.centerLng != null
                        ? { lat: selectedCity.centerLat, lng: selectedCity.centerLng }
                        : undefined
                    }
                    value={{
                      name: draft.startLocationName,
                      lat: draft.startLat,
                      lng: draft.startLng,
                    }}
                    onChange={(location) => {
                      update("startLocationName", location.name);
                      update("startLat", location.lat);
                      update("startLng", location.lng);
                    }}
                  />
                </div>
                <FormField
                  label="Дистанция, км"
                  hint={
                    allowUnknownConditions ? "Оставьте пустым, если в анонсе не указана" : undefined
                  }
                  required={!allowUnknownConditions}
                >
                  <TextField
                    name="distanceKm"
                    type="number"
                    min="1"
                    step="0.1"
                    required={!allowUnknownConditions}
                    value={draft.distanceKm}
                    onChange={(event) => update("distanceKm", event.target.value)}
                  />
                </FormField>
                <FormField label="Средняя скорость, км/ч" required={!allowUnknownConditions}>
                  <TextField
                    type="number"
                    min="1"
                    required={!allowUnknownConditions}
                    value={draft.averageSpeed}
                    onChange={(event) => updateAverageSpeed(event.target.value)}
                  />
                </FormField>
              </div>
            </>
          ) : null}

          {step === 2 ? (
            <>
              <div className={styles.heading}>
                <p className={styles.eyebrow}>
                  {mode === "edit" ? "Редактирование · шаг 2 из 3" : "Шаг 2 из 3"}
                </p>
                <h1>Кому подойдёт поездка?</h1>
                <p>Темп и покрытие помогут собрать совместимую группу.</p>
              </div>
              <div className={`${styles.formGrid} ${styles.conditionsForm}`}>
                <div className={styles.conditionField}>
                  <span>Сложность маршрута</span>
                  {allowUnknownConditions ? (
                    <Switch
                      label="Не указано"
                      checked={!draft.difficulty}
                      onChange={(checked) => update("difficulty", checked ? "" : "medium")}
                    />
                  ) : null}
                  {draft.difficulty ? (
                    <DifficultySelect
                      name="difficulty"
                      value={draft.difficulty as DifficultyLevel}
                      onChange={(value) => update("difficulty", value)}
                    />
                  ) : null}
                </div>
                <div className={`${styles.conditionField} ${styles.surfaceConditionField}`}>
                  <span>Покрытие</span>
                  {allowUnknownConditions ? (
                    <Switch
                      label="Не указано"
                      checked={!draft.asphaltPercent}
                      onChange={(checked) =>
                        setDraft((current) => ({
                          ...current,
                          asphaltPercent: checked ? "" : "100",
                          unpavedPercent: checked ? "" : "0",
                          unpavedSurfaceDetails: checked ? [] : current.unpavedSurfaceDetails,
                        }))
                      }
                    />
                  ) : null}
                  {draft.asphaltPercent ? (
                    <div className={styles.surfaceComposition}>
                      <div className={styles.surfaceFields}>
                        <FormField label="Грунт">
                          <div className={styles.surfacePercentField}>
                            <TextField
                              className={styles.surfaceInput}
                              name="unpavedPercent"
                              type="number"
                              min="0"
                              max="100"
                              value={draft.unpavedPercent}
                              onChange={(event) =>
                                updateAsphaltPercent(String(100 - Number(event.target.value)))
                              }
                            />
                            <span>%</span>
                          </div>
                        </FormField>
                        <FormField label="Асфальт">
                          <div className={styles.surfacePercentField}>
                            <TextField
                              className={styles.surfaceInput}
                              name="asphaltPercent"
                              type="number"
                              min="0"
                              max="100"
                              value={draft.asphaltPercent}
                              onChange={(event) => updateAsphaltPercent(event.target.value)}
                            />
                            <span>%</span>
                          </div>
                        </FormField>
                      </div>
                      <div className={styles.surfaceRangeWrap}>
                        <span className={styles.surfaceRangeTrack} aria-hidden="true">
                          <span style={{ width: `${draft.asphaltPercent}%` }} />
                        </span>
                        <input
                          className={styles.surfaceRange}
                          type="range"
                          min="0"
                          max="100"
                          step="10"
                          aria-label="Доля асфальта на маршруте"
                          aria-valuetext={`${draft.asphaltPercent}% асфальта, ${draft.unpavedPercent}% грунта`}
                          value={draft.asphaltPercent}
                          onChange={(event) => updateAsphaltPercent(event.target.value)}
                        />
                      </div>
                    </div>
                  ) : null}
                  {Number(draft.unpavedPercent) > 0 ? (
                    <div className={styles.unpavedDetails}>
                      <span>
                        Что встретится на грунтовой части? <small>Необязательно</small>
                      </span>
                      <div
                        className={styles.conditionChips}
                        role="group"
                        aria-label="Уточнение грунтовой части"
                      >
                        {(
                          Object.entries(unpavedSurfaceDetailLabels) as Array<
                            [UnpavedSurfaceDetail, string]
                          >
                        ).map(([value, label]) => (
                          <Chip
                            key={value}
                            selected={draft.unpavedSurfaceDetails.includes(value)}
                            onClick={() => toggleUnpavedSurfaceDetail(value)}
                          >
                            {label}
                          </Chip>
                        ))}
                      </div>
                      {draft.unpavedSurfaceDetails.map((detail) => (
                        <input
                          name="unpavedSurfaceDetails"
                          type="hidden"
                          value={detail}
                          key={detail}
                        />
                      ))}
                    </div>
                  ) : null}
                </div>
                {allowUnknownConditions ? null : (
                  <div className={styles.participantLimitField}>
                    <Switch
                      label="Лимит мест"
                      checked={draft.hasParticipantLimit}
                      onChange={(checked) => update("hasParticipantLimit", checked)}
                    />
                    {draft.hasParticipantLimit ? (
                      <FormField className={styles.conditionField} label="Количество мест" required>
                        <TextField
                          name="maxParticipants"
                          type="number"
                          min="1"
                          max="500"
                          required
                          value={draft.maxParticipants}
                          onChange={(event) => update("maxParticipants", event.target.value)}
                        />
                      </FormField>
                    ) : null}
                  </div>
                )}
                <input name="registrationMode" type="hidden" value={draft.registrationMode} />
              </div>
            </>
          ) : null}

          {step === 3 ? (
            <>
              <div className={styles.heading}>
                <p className={styles.eyebrow}>
                  {mode === "edit" ? "Редактирование · шаг 3 из 3" : "Шаг 3 из 3"}
                </p>
                <h1>Расскажите о поездке</h1>
                <p>
                  Короткого описания достаточно. Остальные детали можно добавить сейчас или позже.
                </p>
              </div>
              <fieldset className={styles.coverPicker}>
                <legend>Обложка поездки</legend>
                <div className={styles.coverTemplates}>
                  {coverTemplates.map((cover) => (
                    <button
                      className={classes(
                        selectedCover === cover.src && !customCoverUrl && styles.coverSelected
                      )}
                      type="button"
                      key={cover.src}
                      aria-label={cover.label}
                      aria-pressed={selectedCover === cover.src && !customCoverUrl}
                      style={{ backgroundImage: `url("${cover.src}")` }}
                      onClick={() => {
                        setCustomCoverUrl("");
                        setCustomCoverName("");
                        update("coverImage", cover.src);
                        if (coverFileRef.current) coverFileRef.current.value = "";
                      }}
                    >
                      <span aria-hidden="true">✓</span>
                    </button>
                  ))}
                </div>
                <FileField
                  inputRef={coverFileRef}
                  name="coverImageFile"
                  accept="image/jpeg,image/png,image/webp"
                  selected={Boolean(customCoverUrl)}
                  label={customCoverName || "Загрузить свою"}
                  hint={customCoverUrl ? "Своя обложка выбрана" : "JPEG, PNG или WebP"}
                  onChange={(event) => {
                    const file = event.target.files?.[0];
                    if (!file) return;
                    setCustomCoverUrl(URL.createObjectURL(file));
                    setCustomCoverName(file.name);
                  }}
                />
              </fieldset>
              <FormField label="Краткое описание" required>
                <TextareaField
                  name="description"
                  required
                  minLength={20}
                  rows={5}
                  placeholder="Куда едем, какие будут остановки и чего ожидать участникам"
                  value={draft.description}
                  onChange={(event) => update("description", event.target.value)}
                />
              </FormField>
              <div className={styles.routeGpxField}>
                <FileField
                  inputRef={routeGpxFileRef}
                  name="routeGpxFile"
                  accept=".gpx,application/gpx+xml,application/xml,text/xml"
                  selected={Boolean(draft.routeGpxFileName)}
                  label={draft.routeGpxFileName || "Загрузить GPX-маршрут"}
                  hint={draft.routeGpxFileName ? "Файл маршрута выбран" : "Необязательно, до 1 МБ"}
                  onChange={(event) => void updateRouteGpx(event.target.files?.[0])}
                />
                {draft.routeGpxFileName ? (
                  <div className={styles.routeGpxActions}>
                    {routeGpxPreviewContent || savedRoute ? (
                      <Button
                        tone="secondary"
                        type="button"
                        onClick={() => setShowRouteMap((open) => !open)}
                      >
                        {showRouteMap ? "Скрыть карту" : "Открыть карту"}
                      </Button>
                    ) : null}
                    <Button tone="ghost" type="button" onClick={clearRouteGpx}>
                      Удалить GPX
                    </Button>
                  </div>
                ) : null}
                {routeGpxError ? (
                  <p className={styles.routeGpxError} role="alert">
                    {routeGpxError}
                  </p>
                ) : null}
                {isFarStart && routeStartDistance !== null ? (
                  <div className={styles.farStartWarning} role="alert">
                    <p>
                      <strong>
                        Место сбора в {formatDistance(routeStartDistance)} от начала маршрута.
                      </strong>{" "}
                      Проверьте место старта на шаге 1 и GPX-файл: возможно, выбран не тот адрес или
                      маршрут.
                    </p>
                    <p>
                      Если всё верно, подтвердите это и опишите в кратком описании, почему старт так
                      далеко и как участники доберутся до начала маршрута.
                    </p>
                    <label className={styles.farStartConfirm}>
                      <input
                        ref={farStartConfirmationRef}
                        type="checkbox"
                        checked={isFarStartConfirmed}
                        onChange={(event) => {
                          setConfirmedFarStartKey(event.target.checked ? farStartKey : "");
                          setStepError("");
                        }}
                      />
                      <span>
                        Это не ошибка: место сбора в {formatDistance(routeStartDistance)} от начала
                        маршрута, я объясню это в описании
                      </span>
                    </label>
                    <Button tone="ghost" type="button" onClick={() => setStep(1)}>
                      Изменить место старта
                    </Button>
                  </div>
                ) : null}
                {showRouteMap && routeGpxPreviewContent && !routeGpxPreview ? (
                  <p className={styles.routeGpxError} role="alert">
                    Не удалось прочитать координаты из GPX.
                  </p>
                ) : showRouteMap && checkedRoute ? (
                  mapTilerApiKey ? (
                    <div className={styles.routeGpxMap}>
                      <RouteMapLoader
                        apiKey={mapTilerApiKey}
                        start={routeMapStart}
                        route={checkedRoute}
                        label={`Карта маршрута из файла ${draft.routeGpxFileName}`}
                      />
                    </div>
                  ) : (
                    <p className={styles.routeGpxError}>
                      Карта недоступна: не задан ключ MapTiler.
                    </p>
                  )
                ) : null}
              </div>
              <Button
                className={styles.detailsToggle}
                tone="ghost"
                type="button"
                aria-expanded={showDetails}
                onClick={() => setShowDetails((current) => !current)}
              >
                <span className={styles.detailsToggleLabel}>
                  <span>Дополнительные детали</span>
                  <span>{showDetails ? "−" : "+"}</span>
                </span>
              </Button>
              {showDetails ? (
                <div className={`${styles.formGrid} ${styles.optionalFields}`}>
                  <FormField className={styles.span2} label="Маршрут">
                    <TextareaField
                      name="routeDescription"
                      rows={3}
                      value={draft.routeDescription}
                      onChange={(event) => update("routeDescription", event.target.value)}
                    />
                  </FormField>
                  <FormField label="Снаряжение">
                    <TextareaField
                      name="equipmentRequirements"
                      rows={3}
                      value={draft.equipmentRequirements}
                      onChange={(event) => update("equipmentRequirements", event.target.value)}
                    />
                  </FormField>
                  <FormField label="Правила группы">
                    <TextareaField
                      name="rules"
                      rows={3}
                      value={draft.rules}
                      onChange={(event) => update("rules", event.target.value)}
                    />
                  </FormField>
                </div>
              ) : (
                <>
                  <input name="routeDescription" type="hidden" value={draft.routeDescription} />
                  <input
                    name="equipmentRequirements"
                    type="hidden"
                    value={draft.equipmentRequirements}
                  />
                  <input name="rules" type="hidden" value={draft.rules} />
                </>
              )}
            </>
          ) : null}

          {stepError ? (
            <div className={styles.inlineError} role="alert">
              {stepError}
            </div>
          ) : null}

          <div className={styles.actions}>
            {step > 1 ? (
              <Button
                className={styles.actionButton}
                tone="secondary"
                type="button"
                onClick={goBack}
              >
                Назад
              </Button>
            ) : (
              <LinkButton className={styles.actionButton} href={cancelHref} tone="secondary">
                Отмена
              </LinkButton>
            )}
            {step < 3 ? (
              <Button
                className={styles.actionButton}
                key="next-step"
                type="button"
                onClick={(event) => {
                  event.preventDefault();
                  goNext();
                }}
              >
                Продолжить
              </Button>
            ) : mode === "edit" && isDraft ? (
              <div className={styles.submitActions}>
                <Button
                  className={styles.actionButton}
                  key="save-draft"
                  name="intent"
                  tone="secondary"
                  type="submit"
                  value="draft"
                >
                  Сохранить черновик
                </Button>
                <Button
                  className={styles.actionButton}
                  key="submit-trip"
                  name="intent"
                  type="submit"
                  value="submit"
                >
                  Отправить на модерацию
                </Button>
              </div>
            ) : (
              <Button className={styles.actionButton} key="submit-trip" type="submit">
                {mode === "edit" ? "Сохранить изменения" : "Отправить на модерацию"}
              </Button>
            )}
          </div>
        </Card>
      </div>

      <aside className={styles.preview} aria-label="Предпросмотр поездки">
        <p className={styles.previewLabel}>
          {mode === "edit" ? "Так поездка будет выглядеть" : "Так поездку увидят участники"}
        </p>
        <TripCard
          title={title}
          date={draft.date}
          time={draft.time}
          startLocationName={draft.startLocationName}
          distanceKm={allowUnknownConditions && !draft.distanceKm ? null : draft.distanceKm}
          difficulty={(draft.difficulty || null) as DifficultyLevel | null}
          averageSpeed={draft.averageSpeed}
          maxParticipants={draft.hasParticipantLimit ? draft.maxParticipants : undefined}
          coverImage={previewCover}
        />
      </aside>
      {showAuth ? (
        <AuthOptionsDialog onClose={() => setShowAuth(false)} onSelect={startAuthorization} />
      ) : null}
    </form>
  );
}

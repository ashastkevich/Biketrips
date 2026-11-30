import type {
  CreateTripInput,
  DifficultyLevel,
  ParticipantStatus,
  RegistrationMode,
  UnpavedSurfaceDetail,
  UpdateTripInput,
} from "@biketrips/domain";

export function readString(formData: FormData, name: string): string {
  const value = formData.get(name);
  return typeof value === "string" ? value.trim() : "";
}

export function readOptionalString(formData: FormData, name: string): string | undefined {
  const value = readString(formData, name);
  return value || undefined;
}

export function readNumber(formData: FormData, name: string): number {
  const value = Number(readString(formData, name));

  if (!Number.isFinite(value)) {
    throw new Error(`Поле ${name} должно быть числом`);
  }

  return value;
}

export function readOptionalNumber(formData: FormData, name: string): number | undefined {
  const rawValue = readOptionalString(formData, name);

  if (!rawValue) return undefined;

  const value = Number(rawValue);

  if (!Number.isFinite(value)) {
    throw new Error(`Поле ${name} должно быть числом`);
  }

  return value;
}

export function readTripInput(formData: FormData): CreateTripInput {
  return {
    title: readString(formData, "title"),
    description: readString(formData, "description"),
    startAt: readString(formData, "startAt"),
    startLocationName: readString(formData, "startLocationName"),
    startLat: readOptionalNumber(formData, "startLat"),
    startLng: readOptionalNumber(formData, "startLng"),
    distanceKm: readNumber(formData, "distanceKm"),
    paceMin: readOptionalNumber(formData, "paceMin"),
    paceMax: readOptionalNumber(formData, "paceMax"),
    difficulty: readString(formData, "difficulty") as DifficultyLevel,
    asphaltPercent: readNumber(formData, "asphaltPercent"),
    unpavedPercent: readNumber(formData, "unpavedPercent"),
    unpavedSurfaceDetails: formData.getAll("unpavedSurfaceDetails") as UnpavedSurfaceDetail[],
    routeDescription: readOptionalString(formData, "routeDescription"),
    equipmentRequirements: readOptionalString(formData, "equipmentRequirements"),
    rules: readOptionalString(formData, "rules"),
    maxParticipants: readOptionalNumber(formData, "maxParticipants"),
    registrationMode: readString(formData, "registrationMode") as RegistrationMode,
    coverImage: readOptionalString(formData, "coverImage"),
    organizerId: readOptionalString(formData, "organizerId"),
    cityId: readString(formData, "cityId"),
  };
}

export function readOptionalFile(formData: FormData, name: string): File | undefined {
  const value = formData.get(name);

  return value instanceof File && value.size > 0 ? value : undefined;
}

export function readTripUpdateInput(formData: FormData): UpdateTripInput {
  const { organizerId: _organizerId, ...input } = readTripInput(formData);
  const update: UpdateTripInput = {
    ...input,
    maxParticipants:
      readString(formData, "hasParticipantLimit") === "true"
        ? input.maxParticipants
        : null,
  };
  // Imported trips may keep these empty; the form then sends blank values ("Не указано").
  if (readString(formData, "allowUnknownConditions") === "true") {
    update.distanceKm = readOptionalNumber(formData, "distanceKm") ?? null;
    update.difficulty = (readOptionalString(formData, "difficulty") as DifficultyLevel) ?? null;
    update.asphaltPercent = readOptionalNumber(formData, "asphaltPercent") ?? null;
    update.unpavedPercent = readOptionalNumber(formData, "unpavedPercent") ?? null;
    update.maxParticipants = null;
  }
  return update;
}

export function readParticipantStatus(formData: FormData): ParticipantStatus {
  return readString(formData, "status") as ParticipantStatus;
}

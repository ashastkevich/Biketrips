export interface NotificationJob {
  id: string;
  channel: "telegram" | "email";
  type:
    | "registration_confirmed"
    | "registration_waitlisted"
    | "registration_pending"
    | "registration_approved"
    | "registration_declined"
    | "participant_promoted"
    | "trip_updated"
    | "trip_cancelled"
    | "participant_joined"
    | "moderation_submitted"
    | "import_summary"
    | "trip_approved"
    | "trip_changes_requested"
    | "trip_rejected"
    | "membership_invited"
    | "membership_accepted"
    | "membership_revoked"
    | "ownership_transfer_requested"
    | "ownership_transferred"
    | "trip_leader_invited"
    | "trip_leader_accepted"
    | "trip_leader_revoked"
    | "claim_submitted"
    | "claim_approved"
    | "claim_rejected"
    | "reverification_required"
    | "trip_taken_over"
    | "attribution_reviewed"
    | "source_revision_applied"
    | "source_revision_dismissed";
  destination: string | null;
  payload: Record<string, unknown>;
}

interface NotificationText {
  subject: string;
  text: string;
}

type TripKeyChange =
  | { field: "startAt"; before: string; after: string }
  | { field: "startLocation"; before: string; after: string }
  | { field: "startPoint" }
  | { field: "distance"; before: number; after: number }
  | { field: "route"; before: string | null; after: string | null };

function stringField(payload: Record<string, unknown>, key: string): string | null {
  const value = payload[key];
  return typeof value === "string" && value ? value : null;
}

function formatStartAt(iso: string, timezone: string): string {
  return new Intl.DateTimeFormat("ru-RU", {
    weekday: "short",
    day: "numeric",
    month: "long",
    hour: "2-digit",
    minute: "2-digit",
    timeZone: timezone,
  }).format(new Date(iso));
}

function countField(payload: Record<string, unknown>, key: string): number {
  const value = payload[key];
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : 0;
}

function pluralizeTrips(count: number): string {
  const lastTwo = count % 100;
  const last = count % 10;
  if (lastTwo >= 11 && lastTwo <= 14) return `${count} поездок`;
  if (last === 1) return `${count} поездка`;
  if (last >= 2 && last <= 4) return `${count} поездки`;
  return `${count} поездок`;
}

function formatKm(value: number): string {
  return `${new Intl.NumberFormat("ru-RU", { maximumFractionDigits: 1 }).format(value)} км`;
}

function describeChange(change: TripKeyChange, timezone: string): string {
  switch (change.field) {
    case "startAt":
      return `Время старта: ${formatStartAt(change.before, timezone)} → ${formatStartAt(change.after, timezone)}`;
    case "startLocation":
      return `Место старта: ${change.before} → ${change.after}`;
    case "startPoint":
      return "Точка старта на карте перенесена";
    case "distance":
      return `Дистанция: ${formatKm(change.before)} → ${formatKm(change.after)}`;
    case "route":
      if (!change.after) return "GPX-маршрут удалён";
      return change.before ? "GPX-маршрут заменён" : "Добавлен GPX-маршрут";
  }
}

export function notificationText(job: NotificationJob, publicWebUrl: string): NotificationText {
  const title = stringField(job.payload, "title") ?? "Поездка";
  const organizerName = stringField(job.payload, "organizerName") ?? "организатора";
  const tripTitle = stringField(job.payload, "tripTitle") ?? title;
  const slug = stringField(job.payload, "publicSlug") ?? "";
  const comment = stringField(job.payload, "comment") ?? "";
  const timezone = stringField(job.payload, "timezone") ?? "Europe/Moscow";
  const startAt = stringField(job.payload, "startAt");
  const startLocationName = stringField(job.payload, "startLocationName");
  const tripUrl = slug ? `${publicWebUrl}/trips/${encodeURIComponent(slug)}` : publicWebUrl;
  const tripDetails = [
    startAt ? `Старт: ${formatStartAt(startAt, timezone)}` : null,
    startLocationName ? `Место: ${startLocationName}` : null,
  ].filter(Boolean).join("\n");
  const withDetails = (lead: string) => [lead, tripDetails, tripUrl].filter(Boolean).join("\n");

  switch (job.type) {
    case "registration_confirmed":
      return {
        subject: "Вы записаны на поездку",
        text: withDetails(`Вы записаны на поездку «${title}».`),
      };
    case "registration_waitlisted": {
      const position = job.payload.waitlistPosition;
      const positionText = typeof position === "number" ? `, ваше место в очереди: ${position}` : "";
      return {
        subject: "Вы в листе ожидания",
        text: withDetails(
          `Мест в поездке «${title}» пока нет — вы в листе ожидания${positionText}. ` +
            "Напишем, если место освободится.",
        ),
      };
    }
    case "registration_pending":
      return {
        subject: "Заявка отправлена организатору",
        text: withDetails(`Заявка на поездку «${title}» отправлена. Напишем, когда организатор её рассмотрит.`),
      };
    case "registration_approved":
      return {
        subject: "Заявка подтверждена",
        text: withDetails(`Организатор подтвердил вашу заявку — вы участник поездки «${title}».`),
      };
    case "registration_declined":
      return {
        subject: "Заявка отклонена",
        text: `Организатор не подтвердил ваше участие в поездке «${title}».\n${tripUrl}`,
      };
    case "participant_promoted":
      return {
        subject: "Освободилось место в поездке",
        text: withDetails(`Освободилось место — вы переведены из листа ожидания в участники поездки «${title}».`),
      };
    case "trip_cancelled":
      return {
        subject: `Поездка «${title}» отменена`,
        text: withDetails(`Организатор отменил поездку «${title}».`),
      };
    case "trip_updated": {
      const changes = Array.isArray(job.payload.changes) ? job.payload.changes as TripKeyChange[] : [];
      const lines = changes.map((change) => `• ${describeChange(change, timezone)}`);
      return {
        subject: `Изменения в поездке «${title}»`,
        text: [`Организатор изменил поездку «${title}»:`, ...lines, tripUrl].join("\n"),
      };
    }
    case "participant_joined": {
      const name = stringField(job.payload, "participantName") ?? "Участник";
      const status = job.payload.participantStatus;
      if (status === "pending") {
        return {
          subject: "Новая заявка на поездку",
          text: `Новая заявка на поездку «${title}»: ${name}. Подтвердите или отклоните её.\n${tripUrl}#participants`,
        };
      }
      if (status === "waitlisted") {
        return {
          subject: "Новый участник в листе ожидания",
          text: `В лист ожидания поездки «${title}» добавлен участник: ${name}.\n${tripUrl}#participants`,
        };
      }
      return {
        subject: "Новый участник поездки",
        text: `Новый участник поездки «${title}»: ${name}.\n${tripUrl}#participants`,
      };
    }
    case "moderation_submitted":
      return {
        subject: "Новая поездка на модерации",
        text: `Новая поездка «${title}» ожидает проверки.\n${publicWebUrl}/admin/moderation`,
      };
    case "import_summary": {
      const source = stringField(job.payload, "sourceHandle");
      const created = countField(job.payload, "created");
      const updated = countField(job.payload, "updated");
      const cancelled = countField(job.payload, "cancelled");
      const lines = [
        `Импорт из Telegram${source ? ` @${source}` : ""}:`,
        created > 0 ? `• новые — ${pluralizeTrips(created)}, ждут проверки` : null,
        updated > 0 ? `• изменены в канале — ${pluralizeTrips(updated)}` : null,
        cancelled > 0 ? `• отменены в канале — ${pluralizeTrips(cancelled)}` : null,
        `${publicWebUrl}/admin/moderation`,
      ];
      return {
        subject: created > 0 ? "Новые поездки из Telegram на модерации" : "Изменения в импортированных поездках",
        text: lines.filter(Boolean).join("\n"),
      };
    }
    case "trip_approved":
      return {
        subject: "Поездка одобрена",
        text: `Поездка «${title}» одобрена и опубликована.\n${tripUrl}`,
      };
    case "trip_changes_requested":
      return {
        subject: "Поездку нужно исправить",
        text: `Поездка «${title}» возвращена на исправление.\nКомментарий: ${comment}\n${publicWebUrl}/profile`,
      };
    case "trip_rejected":
      return {
        subject: "Поездка отклонена",
        text: `Поездка «${title}» отклонена.\nКомментарий: ${comment}\n${publicWebUrl}/profile`,
      };
    case "membership_invited":
    case "ownership_transfer_requested":
      return { subject: "Приглашение в BikeTrips", text: `Вас пригласили в клуб «${organizerName}». Откройте полученную от инициатора личную ссылку приглашения.` };
    case "membership_accepted":
      return { subject: "Приглашение принято", text: `Пользователь принял приглашение в клуб «${organizerName}».\n${publicWebUrl}/clubs/${job.payload.organizerId ?? ""}` };
    case "membership_revoked":
      return { subject: "Доступ к клубу отозван", text: `Ваш доступ к клубу «${organizerName}» отозван.\n${publicWebUrl}/profile` };
    case "ownership_transferred":
      return { subject: "Владение клубом передано", text: `Передача владения клубом «${organizerName}» завершена.\n${publicWebUrl}/clubs/${job.payload.organizerId ?? ""}` };
    case "trip_leader_invited":
      return { subject: "Приглашение стать ведущим", text: `Вас пригласили ведущим поездки «${tripTitle}»${organizerName === "организатора" ? "" : ` от ${organizerName}`}. Используйте полученную личную ссылку.` };
    case "trip_leader_accepted":
      return { subject: "Ведущий принял приглашение", text: `Приглашение ведущего поездки «${tripTitle}» принято.` };
    case "trip_leader_revoked":
      return { subject: "Назначение ведущим отозвано", text: `Ваше назначение ведущим поездки «${tripTitle}» отозвано.` };
    case "claim_submitted":
      if (job.payload.role === "trip_organizer") return {
        subject: "Запрос доступа к клубу",
        text: `В клуб «${organizerName}» поступил запрос на роль организатора поездок.\n${publicWebUrl}/clubs/${job.payload.organizerId}`,
      };
      return { subject: "Новая заявка на профиль", text: `Поступила заявка на профиль «${organizerName}».\n${publicWebUrl}/admin/claims` };
    case "claim_approved":
      if (job.payload.role === "trip_organizer") return {
        subject: "Запрос одобрен",
        text: `Вы организатор поездок клуба «${organizerName}».\n${publicWebUrl}/clubs/${job.payload.organizerId}`,
      };
      return { subject: "Профиль подтверждён", text: `Заявка на профиль «${organizerName}» подтверждена.\n${publicWebUrl}/profile` };
    case "claim_rejected":
      return { subject: "Заявка отклонена", text: `Заявка на профиль «${organizerName}» отклонена. Причина доступна в личном кабинете.\n${publicWebUrl}/profile` };
    case "reverification_required":
      return { subject: "Нужно повторно подтвердить клуб", text: `Подтверждение клуба «${organizerName}» требует повторной проверки.\n${publicWebUrl}/profile` };
    case "trip_taken_over":
      return { subject: "Поездка под управлением клуба", text: `Поездка «${tripTitle}» переведена под управление клуба «${organizerName}».` };
    case "attribution_reviewed":
      return { subject: "Атрибуция поездки проверена", text: `Администратор проверил организатора поездки «${tripTitle}».` };
    case "source_revision_applied":
      return { subject: "Версия источника применена", text: `Изменения источника применены к поездке «${tripTitle}».` };
    case "source_revision_dismissed":
      return { subject: "Версия источника отклонена", text: `Изменения источника для поездки «${tripTitle}» отклонены.` };
  }
}

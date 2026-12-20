import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  NotFoundException,
} from "@nestjs/common";
import { InjectDataSource } from "@nestjs/typeorm";
import type { ImportPreviewPost, ImportSourceInput, ImportSourceOptions } from "@biketrips/domain";
import { DataSource } from "typeorm";
import { ImportSourceEntity } from "../../infrastructure/database/entities/import-source.entity.js";
import { OrganizerEntity } from "../../infrastructure/database/entities/organizer.entity.js";
import { CityEntity } from "../../infrastructure/database/entities/city.entity.js";
import { UserEntity } from "../../infrastructure/database/entities/user.entity.js";
import { AuditService } from "../audit/audit.service.js";
import { TripImportGateway } from "./trip-import.gateway.js";
import { buildTripDraft } from "./trip-post-extraction.js";
import { isTripImportEnabled, readTripImportIntervalMs } from "./import-schedule.js";

export function channelHandle(value: string) {
  const match = /^(?:@|https?:\/\/t\.me\/(?:s\/)?|t\.me\/)?([a-z][a-z0-9_]{3,31})\/?$/i.exec(value.trim());
  if (!match) throw new BadRequestException("Укажите @имя или публичную ссылку на канал без номера поста");
  return match[1]!;
}

const eligibleClub = `o.kind='club' AND o.archived_at IS NULL AND o.merged_into_organizer_id IS NULL
  AND NOT EXISTS (SELECT FROM import_sources s WHERE s.fallback_organizer_id=o.id)`;

@Injectable()
export class ImportSettingsService {
  constructor(
    @InjectDataSource() private readonly db: DataSource,
    @Inject(TripImportGateway) private readonly gateway: TripImportGateway
  ) {}

  async options(): Promise<ImportSourceOptions> {
    return {
      schedulerEnabled: isTripImportEnabled(),
      intervalMinutes: readTripImportIntervalMs() / 60000,
      clubs: await this.db
        .query(`SELECT o.id, o.display_name AS name, c.name AS city, o.telegram_username AS handle
        FROM organizers o LEFT JOIN cities c ON c.id=o.city_id WHERE ${eligibleClub} ORDER BY o.display_name,o.id`),
    };
  }

  private async read(handle: string, limit: number) {
    const posts = await this.gateway.fetchPosts(handle, limit).catch(() => null);
    if (!posts?.length || posts.some((p) => p.channel.toLowerCase() !== handle.toLowerCase())) {
      throw new BadRequestException("Не удалось прочитать публикации. Проверьте адрес и публичность канала.");
    }
    return posts;
  }

  async preview(value: string, extract: boolean): Promise<ImportPreviewPost[]> {
    const posts = await this.read(channelHandle(value), extract ? 3 : 1);
    const review: ImportPreviewPost[] = [];
    for (const post of posts) {
      let result = "Канал доступен";
      if (extract && !post.text.trim()) result = "Нет текста";
      else if (extract) {
        try {
          const { extraction } = await this.gateway.extract(post);
          if (!extraction) result = "Нет результата распознавания";
          else if (extraction.kind !== "single_trip" || !extraction.trip)
            result = extraction.kindReason || "Нет отдельной поездки";
          else {
            const { draft, missingRequired } = buildTripDraft(post, extraction.trip);
            const status = missingRequired.length
              ? "Не хватает данных"
              : draft.startAt && Date.parse(draft.startAt) <= Date.now()
                ? "Поездка прошла"
                : "Анонс поездки";
            result = [
              status,
              draft.title,
              extraction.trip.startDate,
              extraction.trip.startTime,
              draft.startLocationName,
            ]
              .filter(Boolean)
              .join(" · ");
          }
        } catch {
          result = "Ошибка распознавания. Проверьте настройки сервиса.";
        }
      }
      review.push({ url: post.url, excerpt: post.text.replace(/<\/?[bius]>/g, "").slice(0, 160), result });
    }
    return review;
  }

  async save(input: ImportSourceInput, actor: string, id?: string, version?: string) {
    const handle = channelHandle(input.handle);
    const title = input.title.trim();
    if (!title) throw new BadRequestException("Укажите название канала");
    if ((input.attributionMode === "own_club") !== Boolean(input.defaultOrganizerId))
      throw new BadRequestException("Клуб нужен только для собственного канала клуба");
    if (!id) await this.read(handle, 1);
    return this.db.transaction(async (manager) => {
      const [gate] = await manager.query("SELECT pg_try_advisory_xact_lock(hashtext($1)) AS locked", [
        "trip-import:all-sources",
      ]);
      if (!gate.locked) throw new ConflictException("Идёт импорт. Сохраните настройки после его завершения.");
      const repo = manager.getRepository(ImportSourceEntity);
      const source = id ? await repo.findOneBy({ id }) : repo.create({ handle });
      if (!source) throw new NotFoundException("Канал не найден");
      if (id && (source.updatedAt.toISOString() !== version || source.handle !== handle))
        throw new ConflictException(
          "Настройки изменились. Обновите страницу. Адрес подключённого канала менять нельзя."
        );
      if (
        !id &&
        (await manager.query("SELECT id FROM import_sources WHERE lower(handle)=lower($1)", [handle])).length
      )
        throw new ConflictException("Этот канал уже подключён");
      if (!(await manager.existsBy(CityEntity, { id: input.cityId })))
        throw new BadRequestException("Город не найден");
      if (input.defaultOrganizerId) {
        const [club] = await manager.query(
          `SELECT o.id FROM organizers o WHERE o.id=$1 AND ${eligibleClub} FOR UPDATE`,
          [input.defaultOrganizerId]
        );
        if (!club) throw new BadRequestException("Выберите действующий клуб");
        const [conflict] = await manager.query(
          `SELECT id FROM organizer_external_identities WHERE provider='telegram_channel'
          AND is_verified AND lower(handle)=lower($1) AND organizer_id<>$2`,
          [handle, input.defaultOrganizerId]
        );
        if (conflict) throw new ConflictException("Канал подтверждён другим клубом");
      }
      if (!id) {
        const user = await manager.save(
          UserEntity,
          manager.create(UserEntity, { name: "Импорт BikeTrips", role: "user" })
        );
        const channel = await manager.save(
          OrganizerEntity,
          manager.create(OrganizerEntity, {
            kind: "channel",
            userId: user.id,
            displayName: title,
            contactUrl: "https://t.me/" + handle,
            cityId: input.cityId,
            isClaimed: false,
            isVerified: false,
          })
        );
        source.organizerId = channel.id;
      } else {
        await manager.update(
          OrganizerEntity,
          { id: source.organizerId, kind: "channel" },
          { displayName: title, cityId: input.cityId }
        );
      }
      Object.assign(source, {
        title,
        cityId: input.cityId,
        attributionMode: input.attributionMode,
        enabled: input.enabled,
        intervalMinutes: input.intervalMinutes ?? null,
        defaultOrganizerId: input.defaultOrganizerId ?? null,
      });
      await repo.save(source);
      await AuditService.record(manager, {
        actorUserId: actor,
        organizerId: source.defaultOrganizerId,
        action: id ? "import.source_updated" : "import.source_created",
        targetType: "import_source",
        targetId: source.id,
        metadata: { method: source.attributionMode, decision: source.enabled ? "enabled" : "disabled" },
      });
      return { id: source.id };
    });
  }
}

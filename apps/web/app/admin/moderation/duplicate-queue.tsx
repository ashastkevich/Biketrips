import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { decideDuplicate, listDuplicateReviews } from "../../lib/api";
import { formatDateTime } from "../../lib/labels";
import { Alert, Button } from "../../ui/components";
import styles from "./moderation.module.css";

async function decide(data: FormData) {
  "use server";
  try {
    await decideDuplicate(String(data.get("id")), String(data.get("version")), String(data.get("decision")));
  } catch (error) {
    const message = error instanceof Error ? error.message : "Не удалось сравнить поездки";
    redirect("/admin/moderation?error=" + encodeURIComponent(message));
  }
  revalidatePath("/", "layout");
  redirect("/admin/moderation?compared=1");
}

export async function DuplicateQueue() {
  const reviews = await listDuplicateReviews().catch(() => null);
  if (!reviews)
    return (
      <Alert tone="warning" title="Не удалось проверить дубли">
        Обновите страницу перед публикацией.
      </Alert>
    );
  if (!reviews.length) return null;
  return (
    <section className={styles.queue}>
      <h2>Возможные дубли · {reviews.length}</h2>
      {reviews.map((item) => (
        <form action={decide} key={item.id} className={styles.card}>
          <input type="hidden" name="id" value={item.id} />
          <input type="hidden" name="version" value={item.version} />
          <strong>Это один выезд?</strong>
          <p>{item.reasons.join(" · ")}</p>
          <dl className={styles.facts}>
            <div>
              <dt>Сейчас на BikeTrips</dt>
              <dd>
                <strong>{item.title}</strong>
                <br />
                {formatDateTime(item.startAt)} · {item.location}
                <br />
                Дистанция · {item.distance ? Number(item.distance) + " км" : "не указана"}
                <br />
                Организатор · {item.organizer ?? "не подтверждён"}
                <br />
                Ведущие · {item.leaders.join(", ") || "не указаны"}
                <br />
                <a target="_blank" rel="noreferrer" href={item.url}>
                  {item.url}
                </a>
              </dd>
            </div>
            <div>
              <dt>Новый анонс</dt>
              <dd>
                <strong>{item.incomingTitle}</strong>
                <br />
                {formatDateTime(item.incomingStart)} · {item.incomingLocation}
                <br />
                Дистанция · {item.incomingDistance ? Number(item.incomingDistance) + " км" : "не указана"}
                <br />
                Организатор · {item.incomingOrganizer ?? "не подтверждён"}
                <br />
                Ведущие · {item.incomingLeaders.join(", ") || "не указаны"}
                <br />
                <a target="_blank" rel="noreferrer" href={item.incomingUrl}>
                  {item.incomingUrl}
                </a>
              </dd>
            </div>
          </dl>
          <p>
            {item.canPromote
              ? "При выборе нового источника его данные и назначения поступят на модерацию. Ссылка BikeTrips сохранится."
              : "Смена источника недоступна. Проверьте управление поездкой и решения модераторов."}
          </p>
          <div className={styles.choices}>
            <Button type="submit" name="decision" value="copy">
              Связать как репост
            </Button>
            {item.canPromote && (
              <Button type="submit" name="decision" value="primary" tone="secondary">
                Сделать новый пост основным
              </Button>
            )}
            <Button type="submit" name="decision" value="separate" tone="ghost">
              Это разные поездки
            </Button>
          </div>
        </form>
      ))}
    </section>
  );
}

import { URLSearchParams } from "node:url";
import http from "node:http";

const port = Number(process.env.TELEGRAM_MOCK_PORT ?? 4191);
let description = "";
const server = http.createServer(async (request, response) => {
  let body = "";
  for await (const chunk of request) body += chunk;
  if (request.url === "/") {
    if (request.method === "POST") {
      description = new URLSearchParams(body).get("description") ?? "";
    }
    response.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
    response.end(`<!doctype html><html lang="ru"><meta name="viewport" content="width=device-width, initial-scale=1">
      <title>Тестовый канал BikeTrips</title>
      <style>body{font:17px system-ui;max-width:480px;margin:10vh auto;padding:16px;background:#f7f6ef;color:#24271a}
      input,button{box-sizing:border-box;width:100%;margin:12px 0;padding:14px;font:inherit;border:1px solid #bbb;border-radius:12px}
      button{background:#506620;color:white;cursor:pointer}h1{font-size:24px}</style>
      <p>Локальный имитатор Telegram</p><h1>@e2e_imported_club</h1>
      <form method="post"><label>Описание канала<input name="description" placeholder="Вставьте код BikeTrips"></label>
      <button>Сохранить описание</button></form>
      ${request.method === "POST" ? "<p>Сохранено. Вернитесь в BikeTrips и нажмите «Проверить код».</p>" : ""}</html>`);
    return;
  }
  if (request.url?.startsWith("/s/")) {
    response.writeHead(200, { "Content-Type": "text/html" }).end("<html></html>");
    return;
  }
  const payload = JSON.parse(body || "{}");
  let result;
  if (request.url?.endsWith("/getChat")) {
    result = payload.chat_id === "@e2e_group"
      ? { id: -1009000000019, type: "supergroup", description, username: "e2e_group", permissions: { can_change_info: false } }
      : { id: -1009000000001, type: "channel", description, username: "e2e_imported_club" };
  } else if (request.url?.endsWith("/getChatMember")) {
    const userId = Number(payload.user_id);
    result = { status: userId === 900007 || userId === 999999 ? "creator" : "member", user: { id: userId } };
  } else {
    response.writeHead(404).end();
    return;
  }
  response.writeHead(200, { "Content-Type": "application/json" });
  response.end(JSON.stringify({ ok: true, result }));
});
server.listen(port, "127.0.0.1", () => console.log(`Telegram E2E mock is listening on ${port}`));

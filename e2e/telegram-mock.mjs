import http from "node:http";

const port = Number(process.env.TELEGRAM_MOCK_PORT ?? 4191);
const server = http.createServer(async (request, response) => {
  let body = "";
  for await (const chunk of request) body += chunk;
  const payload = JSON.parse(body || "{}");
  let result;
  if (request.url?.endsWith("/getChat")) {
    result = { id: -1009000000001, type: "channel", username: "e2e_imported_club" };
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

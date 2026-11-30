import { createHmac, randomBytes } from "node:crypto";

export function createInvitationToken(): { token: string; tokenHash: string } {
  const token = randomBytes(32).toString("base64url");
  return { token, tokenHash: hashInvitationToken(token) };
}

export function hashInvitationToken(token: string): string {
  const secret = process.env.ORGANIZER_INVITATION_SECRET ?? process.env.JWT_SECRET ?? "local-development-secret";
  return createHmac("sha256", secret).update(token).digest("hex");
}

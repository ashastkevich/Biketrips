import { Injectable } from "@nestjs/common";
import { PassportStrategy } from "@nestjs/passport";
import { InjectRepository } from "@nestjs/typeorm";
import { ExtractJwt, Strategy } from "passport-jwt";
import { Repository } from "typeorm";

import { UserEntity } from "../../infrastructure/database/entities/user.entity.js";
import type { TokenPayload } from "./auth.service.js";

const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

@Injectable()
export class JwtStrategy extends PassportStrategy(Strategy) {
  constructor(
    @InjectRepository(UserEntity) private readonly usersRepository: Repository<UserEntity>,
  ) {
    super({
      jwtFromRequest: ExtractJwt.fromAuthHeaderAsBearerToken(),
      ignoreExpiration: false,
      secretOrKey: process.env.JWT_SECRET ?? "local-development-secret",
    });
  }

  /**
   * The platform role is read from the database, not from the token: a seven-day JWT must
   * not keep administrator rights after the role was taken away. Club roles are already
   * loaded per request by OrganizerAccessService; this closes the same gap for staff.
   */
  async validate(payload: TokenPayload) {
    const stored = uuidPattern.test(payload.sub)
      ? await this.usersRepository.findOne({ where: { id: payload.sub }, select: { id: true, role: true } })
      : null;
    // A token for a user that does not exist carries no staff rights. Local development
    // personas are minted before their row exists, so they keep the token role there.
    const localEnvironment = process.env.NODE_ENV === "development" || process.env.NODE_ENV === "test";
    const role = stored?.role ?? (localEnvironment ? payload.role ?? "user" : "user");

    return {
      id: payload.sub,
      name: payload.name,
      role,
      phone: payload.phone,
      phoneVerified: payload.phoneVerified ?? false,
      email: payload.email,
      emailVerified: payload.emailVerified ?? false,
      telegram: payload.telegram,
      telegramVerified: payload.telegramVerified ?? false,
    };
  }
}
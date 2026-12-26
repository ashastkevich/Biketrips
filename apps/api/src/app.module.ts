import { Module } from "@nestjs/common";
import { ConfigModule } from "@nestjs/config";
import { TypeOrmModule } from "@nestjs/typeorm";

import { AdminModule } from "./modules/admin/admin.module.js";
import { AuditModule } from "./modules/audit/audit.module.js";
import { AuthModule } from "./modules/auth/auth.module.js";
import { CitiesModule } from "./modules/cities/cities.module.js";
import { NotificationsModule } from "./modules/notifications/notifications.module.js";
import { OrganizersModule } from "./modules/organizers/organizers.module.js";
import { ParticipantsModule } from "./modules/participants/participants.module.js";
import { TripImportsModule } from "./modules/trip-imports/trip-imports.module.js";
import { TripsModule } from "./modules/trips/trips.module.js";
import { UsersModule } from "./modules/users/users.module.js";
import { appDataSource } from "./infrastructure/database/data-source.js";

@Module({
  imports: [
    ConfigModule.forRoot({
      envFilePath: [".env", "../../.env"],
      isGlobal: true,
    }),
    TypeOrmModule.forRoot({
      type: "postgres",
      url: process.env.DATABASE_URL ?? "postgres://biketrips:biketrips@localhost:5432/biketrips",
      entities: appDataSource.options.entities,
      subscribers: appDataSource.options.subscribers,
      migrations: ["dist/infrastructure/database/migrations/*.js"],
      synchronize: false,
    }),
    AdminModule,
    AuditModule,
    AuthModule,
    CitiesModule,
    NotificationsModule,
    OrganizersModule,
    ParticipantsModule,
    TripImportsModule,
    TripsModule,
    UsersModule,
  ],
})
export class AppModule {}

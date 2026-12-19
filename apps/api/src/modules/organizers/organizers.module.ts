import { forwardRef, Module } from "@nestjs/common";
import { TypeOrmModule } from "@nestjs/typeorm";

import { NotificationsModule } from "../notifications/notifications.module.js";
import { ImportSourceEntity } from "../../infrastructure/database/entities/import-source.entity.js";
import { OrganizerAliasEntity } from "../../infrastructure/database/entities/organizer-alias.entity.js";
import { OrganizerExternalIdentityEntity } from "../../infrastructure/database/entities/organizer-external-identity.entity.js";
import { OrganizerMembershipEntity } from "../../infrastructure/database/entities/organizer-membership.entity.js";
import { OrganizerEntity } from "../../infrastructure/database/entities/organizer.entity.js";
import { TelegramAccountEntity } from "../../infrastructure/database/entities/telegram-account.entity.js";
import { TripLeaderEntity } from "../../infrastructure/database/entities/trip-leader.entity.js";
import { TripEntity } from "../../infrastructure/database/entities/trip.entity.js";
import { UserEntity } from "../../infrastructure/database/entities/user.entity.js";
import { ImportedOrganizerResolverService } from "./imported-organizer-resolver.service.js";
import { ImportedOrganizersService } from "./imported-organizers.service.js";
import { OrganizerAccessService } from "./organizer-access.service.js";
import { OrganizerClaimsService } from "./organizer-claims.service.js";
import { OrganizerMergesController } from "./organizer-merges.controller.js";
import { OrganizerMergesService } from "./organizer-merges.service.js";
import { TelegramClaimGateway } from "./telegram-claim.gateway.js";
import {
  AdminClaimRequestsController,
  MyClaimRequestsController,
  OrganizerClaimsController,
} from "./claims.controller.js";
import { OrganizersController } from "./organizers.controller.js";
import { ClubsController, InvitationsController, OrganizerContextsController } from "./clubs.controller.js";
import { ClubsService } from "./clubs.service.js";
import { OrganizersService } from "./organizers.service.js";
import { LeadingController, TripLeadersController } from "./trip-leaders.controller.js";
import { TripLeadersService } from "./trip-leaders.service.js";

@Module({
  imports: [
    forwardRef(() => NotificationsModule),
    TypeOrmModule.forFeature([
      ImportSourceEntity,
      OrganizerAliasEntity,
      OrganizerExternalIdentityEntity,
      OrganizerMembershipEntity,
      OrganizerEntity,
      TelegramAccountEntity,
      TripLeaderEntity,
      TripEntity,
      UserEntity,
    ]),
  ],
  controllers: [
    OrganizersController,
    ClubsController,
    InvitationsController,
    OrganizerContextsController,
    TripLeadersController,
    LeadingController,
    OrganizerClaimsController,
    MyClaimRequestsController,
    AdminClaimRequestsController,
    OrganizerMergesController,
  ],
  providers: [
    ImportedOrganizerResolverService,
    ImportedOrganizersService,
    OrganizerAccessService,
    OrganizersService,
    ClubsService,
    TripLeadersService,
    OrganizerClaimsService,
    OrganizerMergesService,
    TelegramClaimGateway,
  ],
  exports: [ImportedOrganizerResolverService, ImportedOrganizersService, OrganizerAccessService, OrganizerClaimsService],
})
export class OrganizersModule {}

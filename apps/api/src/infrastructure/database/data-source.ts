import "reflect-metadata";

import { DataSource } from "typeorm";

import { AuditEventEntity } from "./entities/audit-event.entity.js";
import { CityEntity } from "./entities/city.entity.js";
import { EmailAuthCodeEntity } from "./entities/email-auth-code.entity.js";
import { ImportSourceEntity } from "./entities/import-source.entity.js";
import { ImportedPostEntity } from "./entities/imported-post.entity.js";
import { NotificationJobEntity } from "./entities/notification-job.entity.js";
import { OrganizerAliasEntity } from "./entities/organizer-alias.entity.js";
import { OrganizerClaimRequestEntity } from "./entities/organizer-claim-request.entity.js";
import { OrganizerExternalIdentityEntity } from "./entities/organizer-external-identity.entity.js";
import { OrganizerInvitationEntity } from "./entities/organizer-invitation.entity.js";
import { OrganizerMembershipEntity } from "./entities/organizer-membership.entity.js";
import { OrganizerEntity } from "./entities/organizer.entity.js";
import { RouteFileEntity } from "./entities/route-file.entity.js";
import { SensitiveActionTokenEntity } from "./entities/sensitive-action-token.entity.js";
import { TelegramAccountEntity } from "./entities/telegram-account.entity.js";
import { TelegramLoginNonceEntity } from "./entities/telegram-login-nonce.entity.js";
import { TripLeaderEntity } from "./entities/trip-leader.entity.js";
import { TripParticipantEntity } from "./entities/trip-participant.entity.js";
import { TripUpdateEntity } from "./entities/trip-update.entity.js";
import { TripEntity } from "./entities/trip.entity.js";
import { UserEntity } from "./entities/user.entity.js";
import { WaitlistEntryEntity } from "./entities/waitlist-entry.entity.js";
import { CreateMvpBackendSchema1737400000000 } from "./migrations/1737400000000-CreateMvpBackendSchema.js";
import { AddUserAccessFields1737500000000 } from "./migrations/1737500000000-AddUserAccessFields.js";
import { AddSurfaceCompositionFields1737600000000 } from "./migrations/1737600000000-AddSurfaceCompositionFields.js";
import { DropLegacySurfaceType1737700000000 } from "./migrations/1737700000000-DropLegacySurfaceType.js";
import { AddTripCoverImage1737800000000 } from "./migrations/1737800000000-AddTripCoverImage.js";
import { MakeTripParticipantLimitOptional1737900000000 } from "./migrations/1737900000000-MakeTripParticipantLimitOptional.js";
import { AddCityCentersAndSeedCities1738000000000 } from "./migrations/1738000000000-AddCityCentersAndSeedCities.js";
import { AddUserCity1738100000000 } from "./migrations/1738100000000-AddUserCity.js";
import { TransliterateTripSlugs1738200000000 } from "./migrations/1738200000000-TransliterateTripSlugs.js";
import { AddEmailAuthCodes1738300000000 } from "./migrations/1738300000000-AddEmailAuthCodes.js";
import { AddTelegramLoginNonces1738400000000 } from "./migrations/1738400000000-AddTelegramLoginNonces.js";
import { AddTripModeration1738500000000 } from "./migrations/1738500000000-AddTripModeration.js";
import { AddUserTelegramUsername1738600000000 } from "./migrations/1738600000000-AddUserTelegramUsername.js";
import { AddLookupIndexes1738700000000 } from "./migrations/1738700000000-AddLookupIndexes.js";
import { DisableJit1738800000000 } from "./migrations/1738800000000-DisableJit.js";
import { AddEmailCodeRequestIp1738900000000 } from "./migrations/1738900000000-AddEmailCodeRequestIp.js";
import { AddNotificationJobAttempts1739000000000 } from "./migrations/1739000000000-AddNotificationJobAttempts.js";
import { DropTripBikeTypeAndDropPolicy1739100000000 } from "./migrations/1739100000000-DropTripBikeTypeAndDropPolicy.js";
import { AddTelegramTripImport1739200000000 } from "./migrations/1739200000000-AddTelegramTripImport.js";
import { AddImportedTripOrganizers1739300000000 } from "./migrations/1739300000000-AddImportedTripOrganizers.js";
import { AddUniqueTripSourceUrl1739400000000 } from "./migrations/1739400000000-AddUniqueTripSourceUrl.js";
import { AddOrganizerAccessFoundation1739500000000 } from "./migrations/1739500000000-AddOrganizerAccessFoundation.js";
import { BackfillOrganizerOwnerMemberships1739600000000 } from "./migrations/1739600000000-BackfillOrganizerOwnerMemberships.js";
import { AddClubOperations1739700000000 } from "./migrations/1739700000000-AddClubOperations.js";
import { LinkTripLeaderInvitations1739800000000 } from "./migrations/1739800000000-LinkTripLeaderInvitations.js";
import { BackfillOrganizerTripAttribution1739900000000 } from "./migrations/1739900000000-BackfillOrganizerTripAttribution.js";
import { AddImportedSourceRevisions1740000000000 } from "./migrations/1740000000000-AddImportedSourceRevisions.js";
import { AddOrganizerMergeTarget1740100000000 } from "./migrations/1740100000000-AddOrganizerMergeTarget.js";
import { AddSensitiveActionTokens1740200000000 } from "./migrations/1740200000000-AddSensitiveActionTokens.js";
import { AddImportSourceFallbackOrganizer1740300000000 } from "./migrations/1740300000000-AddImportSourceFallbackOrganizer.js";
import { BackfillImportOrganizerChain1740400000000 } from "./migrations/1740400000000-BackfillImportOrganizerChain.js";
import { ReplaceChannelOrganizerWithChain1740500000000 } from "./migrations/1740500000000-ReplaceChannelOrganizerWithChain.js";
import { ImportOrigins1740600000000 } from "./migrations/1740600000000-ImportOrigins.js";
import { ImportSchedule1740700000000 } from "./migrations/1740700000000-ImportSchedule.js";
import { ClubActivity1740800000000 } from "./migrations/1740800000000-ClubActivity.js";
import { ImportSnapshots1740850000000 } from "./migrations/1740850000000-ImportSnapshots.js";
import { OrganizerSlugSubscriber, UserNameSubscriber } from "./organizer-slug.js";
import { PersonalOrganizerSlugs1741200000000 } from "./migrations/1741200000000-PersonalOrganizerSlugs.js";
import { ClubSlugs1741100000000 } from "./migrations/1741100000000-ClubSlugs.js";
import { ClubClaimCodes1741000000000 } from "./migrations/1741000000000-ClubClaimCodes.js";
import { ClubImportPolicy1740900000000 } from "./migrations/1740900000000-ClubImportPolicy.js";

export const appDataSource = new DataSource({
  type: "postgres",
  url: process.env.DATABASE_URL ?? "postgres://biketrips:biketrips@localhost:5432/biketrips",
  entities: [
    AuditEventEntity,
    CityEntity,
    EmailAuthCodeEntity,
    ImportedPostEntity,
    ImportSourceEntity,
    NotificationJobEntity,
    OrganizerAliasEntity,
    OrganizerClaimRequestEntity,
    OrganizerExternalIdentityEntity,
    OrganizerInvitationEntity,
    OrganizerMembershipEntity,
    OrganizerEntity,
    RouteFileEntity,
    SensitiveActionTokenEntity,
    TelegramAccountEntity,
    TelegramLoginNonceEntity,
    TripEntity,
    TripLeaderEntity,
    TripParticipantEntity,
    TripUpdateEntity,
    UserEntity,
    WaitlistEntryEntity,
  ],
  migrations: [
    CreateMvpBackendSchema1737400000000,
    AddUserAccessFields1737500000000,
    AddSurfaceCompositionFields1737600000000,
    DropLegacySurfaceType1737700000000,
    AddTripCoverImage1737800000000,
    MakeTripParticipantLimitOptional1737900000000,
    AddCityCentersAndSeedCities1738000000000,
    AddUserCity1738100000000,
    TransliterateTripSlugs1738200000000,
    AddEmailAuthCodes1738300000000,
    AddTelegramLoginNonces1738400000000,
    AddTripModeration1738500000000,
    AddUserTelegramUsername1738600000000,
    AddLookupIndexes1738700000000,
    DisableJit1738800000000,
    AddEmailCodeRequestIp1738900000000,
    AddNotificationJobAttempts1739000000000,
    DropTripBikeTypeAndDropPolicy1739100000000,
    AddTelegramTripImport1739200000000,
    AddImportedTripOrganizers1739300000000,
    AddUniqueTripSourceUrl1739400000000,
    AddOrganizerAccessFoundation1739500000000,
    BackfillOrganizerOwnerMemberships1739600000000,
    AddClubOperations1739700000000,
    LinkTripLeaderInvitations1739800000000,
    BackfillOrganizerTripAttribution1739900000000,
    AddImportedSourceRevisions1740000000000,
    AddOrganizerMergeTarget1740100000000,
    AddSensitiveActionTokens1740200000000,
    AddImportSourceFallbackOrganizer1740300000000,
    BackfillImportOrganizerChain1740400000000,
    ReplaceChannelOrganizerWithChain1740500000000,
    ImportOrigins1740600000000,
    ImportSchedule1740700000000,
    ClubActivity1740800000000,
    ImportSnapshots1740850000000,
    ClubImportPolicy1740900000000,
    ClubClaimCodes1741000000000,
    ClubSlugs1741100000000,
    PersonalOrganizerSlugs1741200000000,
  ],
  subscribers: [OrganizerSlugSubscriber, UserNameSubscriber],
  synchronize: false,
});

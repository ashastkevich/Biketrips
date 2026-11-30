import type { InvitationKind, InvitationStatus, OrganizerInvitationRole } from "@biketrips/domain";
import {
  Column,
  CreateDateColumn,
  Entity,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
  type Relation,
} from "typeorm";

import { OrganizerEntity } from "./organizer.entity.js";
import { TripLeaderEntity } from "./trip-leader.entity.js";
import { TripEntity } from "./trip.entity.js";
import { UserEntity } from "./user.entity.js";

@Entity("organizer_invitations")
export class OrganizerInvitationEntity {
  @PrimaryGeneratedColumn("uuid")
  id!: string;

  @Column({ type: "text" })
  kind!: InvitationKind;

  @ManyToOne(() => OrganizerEntity, { nullable: false, onDelete: "CASCADE" })
  @JoinColumn({ name: "organizer_id" })
  organizer!: Relation<OrganizerEntity>;

  @Column({ name: "organizer_id", type: "uuid" })
  organizerId!: string;

  @ManyToOne(() => TripEntity, { nullable: true, onDelete: "CASCADE" })
  @JoinColumn({ name: "trip_id" })
  trip!: Relation<TripEntity | null>;

  @Column({ name: "trip_id", type: "uuid", nullable: true })
  tripId!: string | null;

  @ManyToOne(() => TripLeaderEntity, { nullable: true, onDelete: "CASCADE" })
  @JoinColumn({ name: "trip_leader_id" })
  tripLeader!: Relation<TripLeaderEntity | null>;

  @Column({ name: "trip_leader_id", type: "uuid", nullable: true })
  tripLeaderId!: string | null;

  @Column({ type: "text" })
  role!: OrganizerInvitationRole;

  /** Role retained by the previous owner after an ownership transfer; null revokes access. */
  @Column({ name: "previous_owner_role", type: "text", nullable: true })
  previousOwnerRole!: "admin" | "trip_organizer" | null;

  @ManyToOne(() => UserEntity, { nullable: true, onDelete: "SET NULL" })
  @JoinColumn({ name: "invitee_user_id" })
  invitee!: Relation<UserEntity | null>;

  @Column({ name: "invitee_user_id", type: "uuid", nullable: true })
  inviteeUserId!: string | null;

  @Column({ name: "invitee_email", type: "text", nullable: true })
  inviteeEmail!: string | null;

  @Column({ name: "invitee_telegram_username", type: "text", nullable: true })
  inviteeTelegramUsername!: string | null;

  @Column({ name: "token_hash", type: "text", unique: true })
  tokenHash!: string;

  @Column({ name: "is_primary", type: "boolean", default: false })
  isPrimary!: boolean;

  @Column({ name: "is_public", type: "boolean", default: true })
  isPublic!: boolean;

  @Column({ name: "can_manage", type: "boolean", default: false })
  canManage!: boolean;

  @ManyToOne(() => UserEntity, { nullable: false })
  @JoinColumn({ name: "invited_by_user_id" })
  invitedBy!: Relation<UserEntity>;

  @Column({ name: "invited_by_user_id", type: "uuid" })
  invitedByUserId!: string;

  @Column({ type: "text", default: "pending" })
  status!: InvitationStatus;

  @Column({ name: "expires_at", type: "timestamptz" })
  expiresAt!: Date;

  @Column({ name: "accepted_at", type: "timestamptz", nullable: true })
  acceptedAt!: Date | null;

  @ManyToOne(() => UserEntity, { nullable: true, onDelete: "SET NULL" })
  @JoinColumn({ name: "accepted_by_user_id" })
  acceptedBy!: Relation<UserEntity | null>;

  @Column({ name: "accepted_by_user_id", type: "uuid", nullable: true })
  acceptedByUserId!: string | null;

  @Column({ name: "revoked_at", type: "timestamptz", nullable: true })
  revokedAt!: Date | null;

  @ManyToOne(() => UserEntity, { nullable: true, onDelete: "SET NULL" })
  @JoinColumn({ name: "revoked_by_user_id" })
  revokedBy!: Relation<UserEntity | null>;

  @Column({ name: "revoked_by_user_id", type: "uuid", nullable: true })
  revokedByUserId!: string | null;

  @CreateDateColumn({ name: "created_at" })
  createdAt!: Date;
}

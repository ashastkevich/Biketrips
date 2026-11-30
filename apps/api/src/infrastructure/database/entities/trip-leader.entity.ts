import type { TripLeaderSource, TripLeaderStatus } from "@biketrips/domain";
import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
  type Relation,
} from "typeorm";

import { OrganizerEntity } from "./organizer.entity.js";
import { TripEntity } from "./trip.entity.js";
import { UserEntity } from "./user.entity.js";

@Entity("trip_leaders")
@Index("trip_leaders_one_active_person", ["tripId", "personOrganizerId"], {
  unique: true,
  where: "status = 'active'",
})
@Index("trip_leaders_one_active_primary", ["tripId"], {
  unique: true,
  where: "status = 'active' AND is_primary = true",
})
@Index("trip_leaders_person_active", ["personOrganizerId", "tripId"], {
  where: "status = 'active' AND can_manage = true",
})
export class TripLeaderEntity {
  @PrimaryGeneratedColumn("uuid")
  id!: string;

  @ManyToOne(() => TripEntity, { nullable: false, onDelete: "CASCADE" })
  @JoinColumn({ name: "trip_id" })
  trip!: Relation<TripEntity>;

  @Column({ name: "trip_id", type: "uuid" })
  tripId!: string;

  @ManyToOne(() => OrganizerEntity, { nullable: false, onDelete: "CASCADE" })
  @JoinColumn({ name: "person_organizer_id" })
  personOrganizer!: Relation<OrganizerEntity>;

  @Column({ name: "person_organizer_id", type: "uuid" })
  personOrganizerId!: string;

  @Column({ type: "text", default: "pending" })
  status!: TripLeaderStatus;

  @Column({ name: "is_primary", type: "boolean", default: false })
  isPrimary!: boolean;

  @Column({ name: "is_public", type: "boolean", default: true })
  isPublic!: boolean;

  @Column({ name: "can_manage", type: "boolean", default: false })
  canManage!: boolean;

  @Column({ type: "text", default: "native" })
  source!: TripLeaderSource;

  @ManyToOne(() => UserEntity, { nullable: true, onDelete: "SET NULL" })
  @JoinColumn({ name: "invited_by_user_id" })
  invitedBy!: Relation<UserEntity | null>;

  @Column({ name: "invited_by_user_id", type: "uuid", nullable: true })
  invitedByUserId!: string | null;

  @Column({ name: "accepted_at", type: "timestamptz", nullable: true })
  acceptedAt!: Date | null;

  @Column({ name: "revoked_at", type: "timestamptz", nullable: true })
  revokedAt!: Date | null;

  @ManyToOne(() => UserEntity, { nullable: true, onDelete: "SET NULL" })
  @JoinColumn({ name: "revoked_by_user_id" })
  revokedBy!: Relation<UserEntity | null>;

  @Column({ name: "revoked_by_user_id", type: "uuid", nullable: true })
  revokedByUserId!: string | null;

  @CreateDateColumn({ name: "created_at" })
  createdAt!: Date;

  @UpdateDateColumn({ name: "updated_at" })
  updatedAt!: Date;
}

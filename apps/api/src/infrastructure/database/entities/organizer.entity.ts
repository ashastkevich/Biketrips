import {
  Column,
  CreateDateColumn,
  Entity,
  JoinColumn,
  ManyToOne,
  OneToMany,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
  type Relation,
} from "typeorm";

import { CityEntity } from "./city.entity.js";
import { TripEntity } from "./trip.entity.js";
import { UserEntity } from "./user.entity.js";

@Entity("organizers")
export class OrganizerEntity {
  @PrimaryGeneratedColumn("uuid")
  id!: string;

  @Column({ name: "display_name", type: "text" })
  displayName!: string;

  @Column({ name: "public_slug", type: "text", nullable: true, insert: false, update: false })
  publicSlug?: string | null;

  @Column({ type: "text", nullable: true })
  bio!: string | null;

  @Column({ name: "contact_url", type: "text", nullable: true })
  contactUrl!: string | null;

  @Column({ name: "avatar_url", type: "text", nullable: true })
  avatarUrl?: string | null;

  // "channel" is legacy and will be removed after sources and organizers are separated.
  @Column({ type: "text", default: "person" })
  kind!: "person" | "channel" | "club";

  @ManyToOne(() => CityEntity, { nullable: true, onDelete: "SET NULL" })
  @JoinColumn({ name: "city_id" })
  city?: Relation<CityEntity | null>;

  @Column({ name: "city_id", type: "uuid", nullable: true })
  cityId?: string | null;

  /** Lowercase, without "@". Set on profiles the importer creates from a post's leader. */
  @Column({ name: "telegram_username", type: "text", nullable: true })
  telegramUsername!: string | null;

  /** Legacy ownership flag; claimed is derived from memberships after the switch. */
  @Column({ name: "is_claimed", type: "boolean", default: true })
  isClaimed!: boolean;

  @Column({ name: "is_verified", type: "boolean", default: false })
  isVerified!: boolean;

  @Column({ name: "verified_at", type: "timestamptz", nullable: true })
  verifiedAt?: Date | null;

  @Column({ name: "claimed_at", type: "timestamptz", nullable: true })
  claimedAt?: Date | null;

  @Column({ name: "archived_at", type: "timestamptz", nullable: true })
  archivedAt?: Date | null;

  /** Merged profiles stay addressable so old public links resolve to the canonical profile. */
  @ManyToOne(() => OrganizerEntity, { nullable: true, onDelete: "RESTRICT" })
  @JoinColumn({ name: "merged_into_organizer_id" })
  mergedInto?: Relation<OrganizerEntity | null>;

  @Column({ name: "merged_into_organizer_id", type: "uuid", nullable: true })
  mergedIntoOrganizerId?: string | null;

  @ManyToOne(() => UserEntity, (user) => user.organizerProfiles, { nullable: false })
  @JoinColumn({ name: "user_id" })
  user!: Relation<UserEntity>;

  @Column({ name: "user_id", type: "uuid" })
  userId!: string;

  @OneToMany(() => TripEntity, (trip) => trip.organizer)
  trips!: TripEntity[];

  @CreateDateColumn({ name: "created_at" })
  createdAt!: Date;

  @UpdateDateColumn({ name: "updated_at" })
  updatedAt!: Date;
}

import type { ExternalIdentityProvider } from "@biketrips/domain";
import {
  Column,
  CreateDateColumn,
  Entity,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
  Unique,
  UpdateDateColumn,
  type Relation,
} from "typeorm";

import { OrganizerEntity } from "./organizer.entity.js";

@Entity("organizer_external_identities")
@Unique(["provider", "externalId"])
export class OrganizerExternalIdentityEntity {
  @PrimaryGeneratedColumn("uuid")
  id!: string;

  @ManyToOne(() => OrganizerEntity, { nullable: false, onDelete: "CASCADE" })
  @JoinColumn({ name: "organizer_id" })
  organizer!: Relation<OrganizerEntity>;

  @Column({ name: "organizer_id", type: "uuid" })
  organizerId!: string;

  @Column({ type: "text" })
  provider!: ExternalIdentityProvider;

  @Column({ name: "external_id", type: "text" })
  externalId!: string;

  @Column({ type: "text", nullable: true })
  handle!: string | null;

  @Column({ name: "normalized_url", type: "text", nullable: true })
  normalizedUrl!: string | null;

  @Column({ name: "is_verified", type: "boolean", default: false })
  isVerified!: boolean;

  @Column({ name: "verified_at", type: "timestamptz", nullable: true })
  verifiedAt!: Date | null;

  @Column({ type: "jsonb", default: "{}" })
  metadata!: Record<string, unknown>;

  @CreateDateColumn({ name: "created_at" })
  createdAt!: Date;

  @UpdateDateColumn({ name: "updated_at" })
  updatedAt!: Date;
}

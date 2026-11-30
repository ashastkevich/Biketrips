import type { ClaimStatus, OrganizerClaimMethod } from "@biketrips/domain";
import {
  Column,
  CreateDateColumn,
  Entity,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
  type Relation,
} from "typeorm";

import { OrganizerEntity } from "./organizer.entity.js";
import { UserEntity } from "./user.entity.js";

@Entity("organizer_claim_requests")
export class OrganizerClaimRequestEntity {
  @PrimaryGeneratedColumn("uuid")
  id!: string;

  @ManyToOne(() => OrganizerEntity, { nullable: false, onDelete: "CASCADE" })
  @JoinColumn({ name: "organizer_id" })
  organizer!: Relation<OrganizerEntity>;

  @Column({ name: "organizer_id", type: "uuid" })
  organizerId!: string;

  @ManyToOne(() => UserEntity, { nullable: false })
  @JoinColumn({ name: "requester_user_id" })
  requester!: Relation<UserEntity>;

  @Column({ name: "requester_user_id", type: "uuid" })
  requesterUserId!: string;

  @Column({ type: "text" })
  method!: OrganizerClaimMethod;

  @Column({ type: "text", default: "pending" })
  status!: ClaimStatus;

  @Column({ type: "text", nullable: true })
  provider!: string | null;

  @Column({ name: "external_id", type: "text", nullable: true })
  externalId!: string | null;

  @Column({ type: "jsonb", default: "{}" })
  evidence!: Record<string, unknown>;

  @ManyToOne(() => UserEntity, { nullable: true, onDelete: "SET NULL" })
  @JoinColumn({ name: "reviewed_by_user_id" })
  reviewedBy!: Relation<UserEntity | null>;

  @Column({ name: "reviewed_by_user_id", type: "uuid", nullable: true })
  reviewedByUserId!: string | null;

  @Column({ name: "reviewed_at", type: "timestamptz", nullable: true })
  reviewedAt!: Date | null;

  @Column({ name: "decision_comment", type: "text", nullable: true })
  decisionComment!: string | null;

  @CreateDateColumn({ name: "created_at" })
  createdAt!: Date;

  @UpdateDateColumn({ name: "updated_at" })
  updatedAt!: Date;
}

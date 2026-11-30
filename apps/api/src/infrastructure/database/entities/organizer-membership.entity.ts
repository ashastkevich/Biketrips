import type { MembershipStatus, OrganizerMembershipRole } from "@biketrips/domain";
import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
  type Relation,
} from "typeorm";

import { OrganizerEntity } from "./organizer.entity.js";
import { UserEntity } from "./user.entity.js";

@Entity("organizer_memberships")
@Index("organizer_memberships_one_active_owner", ["organizerId"], {
  unique: true,
  where: "role = 'owner' AND status = 'active'",
})
@Index("organizer_memberships_one_active_user", ["organizerId", "userId"], {
  unique: true,
  where: "status = 'active'",
})
@Index("organizer_memberships_user_active", ["userId", "organizerId"], {
  where: "status = 'active'",
})
export class OrganizerMembershipEntity {
  @PrimaryGeneratedColumn("uuid")
  id!: string;

  @ManyToOne(() => OrganizerEntity, { nullable: false, onDelete: "CASCADE" })
  @JoinColumn({ name: "organizer_id" })
  organizer!: Relation<OrganizerEntity>;

  @Column({ name: "organizer_id", type: "uuid" })
  organizerId!: string;

  @ManyToOne(() => UserEntity, { nullable: false })
  @JoinColumn({ name: "user_id" })
  user!: Relation<UserEntity>;

  @Column({ name: "user_id", type: "uuid" })
  userId!: string;

  @Column({ type: "text" })
  role!: OrganizerMembershipRole;

  @Column({ type: "text", default: "active" })
  status!: MembershipStatus;

  @ManyToOne(() => UserEntity, { nullable: true, onDelete: "SET NULL" })
  @JoinColumn({ name: "created_by_user_id" })
  createdBy!: Relation<UserEntity | null>;

  @Column({ name: "created_by_user_id", type: "uuid", nullable: true })
  createdByUserId!: string | null;

  @CreateDateColumn({ name: "created_at" })
  createdAt!: Date;

  @Column({ name: "revoked_at", type: "timestamptz", nullable: true })
  revokedAt!: Date | null;

  @ManyToOne(() => UserEntity, { nullable: true, onDelete: "SET NULL" })
  @JoinColumn({ name: "revoked_by_user_id" })
  revokedBy!: Relation<UserEntity | null>;

  @Column({ name: "revoked_by_user_id", type: "uuid", nullable: true })
  revokedByUserId!: string | null;
}

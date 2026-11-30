import { Column, CreateDateColumn, Entity, JoinColumn, ManyToOne, PrimaryColumn, type Relation } from "typeorm";

import { UserEntity } from "./user.entity.js";

/**
 * A step-up confirmation authorizes exactly one sensitive action. The jti is recorded here
 * when the action runs, inside the same transaction, so a replay finds the row and fails.
 */
@Entity("sensitive_action_tokens")
export class SensitiveActionTokenEntity {
  @PrimaryColumn({ type: "uuid" })
  jti!: string;

  @ManyToOne(() => UserEntity, { nullable: false, onDelete: "CASCADE" })
  @JoinColumn({ name: "user_id" })
  user!: Relation<UserEntity>;

  @Column({ name: "user_id", type: "uuid" })
  userId!: string;

  @Column({ name: "expires_at", type: "timestamptz" })
  expiresAt!: Date;

  @CreateDateColumn({ name: "consumed_at" })
  consumedAt!: Date;
}
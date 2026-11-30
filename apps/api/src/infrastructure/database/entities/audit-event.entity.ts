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
import { TripEntity } from "./trip.entity.js";
import { UserEntity } from "./user.entity.js";

@Entity("audit_events")
@Index("audit_events_organizer_created", ["organizerId", "createdAt"])
@Index("audit_events_trip_created", ["tripId", "createdAt"])
@Index("audit_events_actor_created", ["actorUserId", "createdAt"])
export class AuditEventEntity {
  @PrimaryGeneratedColumn("uuid")
  id!: string;

  @ManyToOne(() => UserEntity, { nullable: true, onDelete: "SET NULL" })
  @JoinColumn({ name: "actor_user_id" })
  actor!: Relation<UserEntity | null>;

  @Column({ name: "actor_user_id", type: "uuid", nullable: true })
  actorUserId!: string | null;

  @ManyToOne(() => OrganizerEntity, { nullable: true, onDelete: "SET NULL" })
  @JoinColumn({ name: "organizer_id" })
  organizer!: Relation<OrganizerEntity | null>;

  @Column({ name: "organizer_id", type: "uuid", nullable: true })
  organizerId!: string | null;

  @ManyToOne(() => TripEntity, { nullable: true, onDelete: "SET NULL" })
  @JoinColumn({ name: "trip_id" })
  trip!: Relation<TripEntity | null>;

  @Column({ name: "trip_id", type: "uuid", nullable: true })
  tripId!: string | null;

  @Column({ type: "text" })
  action!: string;

  @Column({ name: "target_type", type: "text" })
  targetType!: string;

  @Column({ name: "target_id", type: "text", nullable: true })
  targetId!: string | null;

  @Column({ name: "request_id", type: "text", nullable: true })
  requestId!: string | null;

  @Column({ type: "jsonb", default: "{}" })
  metadata!: Record<string, unknown>;

  @CreateDateColumn({ name: "created_at" })
  createdAt!: Date;
}

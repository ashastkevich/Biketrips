import type { OrganizerAliasKind } from "@biketrips/domain";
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

import { ImportSourceEntity } from "./import-source.entity.js";
import { OrganizerEntity } from "./organizer.entity.js";

@Entity("organizer_aliases")
@Index("organizer_aliases_value_normalized", ["valueNormalized"])
export class OrganizerAliasEntity {
  @PrimaryGeneratedColumn("uuid")
  id!: string;

  @ManyToOne(() => OrganizerEntity, { nullable: false, onDelete: "CASCADE" })
  @JoinColumn({ name: "organizer_id" })
  organizer!: Relation<OrganizerEntity>;

  @Column({ name: "organizer_id", type: "uuid" })
  organizerId!: string;

  @Column({ type: "text" })
  kind!: OrganizerAliasKind;

  @Column({ name: "value_normalized", type: "text" })
  valueNormalized!: string;

  @ManyToOne(() => ImportSourceEntity, { nullable: true, onDelete: "SET NULL" })
  @JoinColumn({ name: "source_id" })
  source!: Relation<ImportSourceEntity | null>;

  @Column({ name: "source_id", type: "uuid", nullable: true })
  sourceId!: string | null;

  @Column({ name: "valid_from", type: "timestamptz" })
  validFrom!: Date;

  @Column({ name: "valid_to", type: "timestamptz", nullable: true })
  validTo!: Date | null;

  @CreateDateColumn({ name: "created_at" })
  createdAt!: Date;
}

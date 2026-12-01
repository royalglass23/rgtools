import { index, integer, jsonb, pgTable, primaryKey, text, timestamp, uniqueIndex, uuid } from 'drizzle-orm/pg-core'
import { users } from './schema'

export const lossReviewSnapshots = pgTable('loss_review_snapshots', {
  id: uuid('id').primaryKey().defaultRandom(),
  importHash: text('import_hash').notNull().unique(),
  sourceHash: text('source_hash').notNull(),
  mappingHash: text('mapping_hash').notNull(),
  rawPacketText: text('raw_packet_text').notNull(),
  rawMappingText: text('raw_mapping_text').notNull(),
  sourceAsOf: text('source_as_of').notNull(),
  generatedAt: text('generated_at'),
  sourceReference: text('source_reference').notNull(),
  coverage: text('coverage').notNull(),
  importedBy: uuid('imported_by').notNull().references(() => users.id),
  importedAt: timestamp('imported_at', { withTimezone: true }).defaultNow().notNull(),
})

export const lossReviewCases = pgTable('loss_review_cases', {
  jobUuid: uuid('job_uuid').primaryKey(),
  jobNumber: text('job_number').notNull().unique(),
  baselineLegacy: jsonb('baseline_legacy').$type<Record<string, unknown>>().notNull(),
  baselineSnapshotId: uuid('baseline_snapshot_id').notNull().references(() => lossReviewSnapshots.id),
  latestSnapshotId: uuid('latest_snapshot_id').notNull().references(() => lossReviewSnapshots.id),
  revision: integer('revision').default(0).notNull(),
})

export const lossReviewObservations = pgTable('loss_review_observations', {
  snapshotId: uuid('snapshot_id').notNull().references(() => lossReviewSnapshots.id),
  jobUuid: uuid('job_uuid').notNull().references(() => lossReviewCases.jobUuid),
  data: jsonb('data').notNull(),
}, table => [primaryKey({ columns: [table.snapshotId, table.jobUuid] })])

export const lossReviewDecisions = pgTable('loss_review_decisions', {
  id: uuid('id').primaryKey().defaultRandom(),
  requestId: uuid('request_id').notNull().unique(),
  requestHash: text('request_hash').notNull(),
  jobUuid: uuid('job_uuid').notNull().references(() => lossReviewCases.jobUuid),
  revision: integer('revision').notNull(),
  action: text('action').notNull(),
  values: jsonb('values').notNull(),
  evidenceIds: jsonb('evidence_ids').$type<string[]>().notNull(),
  explanation: text('explanation').notNull(),
  actorId: uuid('actor_id').notNull().references(() => users.id),
  reviewerName: text('reviewer_name').notNull(),
  reviewedAt: timestamp('reviewed_at', { withTimezone: true }).defaultNow().notNull(),
  snapshotId: uuid('snapshot_id').notNull().references(() => lossReviewSnapshots.id),
}, table => [uniqueIndex('loss_review_decisions_job_revision_uq').on(table.jobUuid, table.revision), index('loss_review_decisions_job_idx').on(table.jobUuid)])

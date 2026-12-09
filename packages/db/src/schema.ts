import {
  pgTable, pgEnum, uuid, text, timestamp, boolean,
  integer, bigint, numeric, jsonb, primaryKey, index, uniqueIndex,
} from 'drizzle-orm/pg-core'
import { sql } from 'drizzle-orm'

export const roleEnum = pgEnum('role', ['admin', 'staff'])
export const pipelineStageEnum = pgEnum('pipeline_stage', [
  'estimate', 'pending_quote', 'quote_sent', 'intent_scoring', 'closed',
])
export const outcomeEnum = pgEnum('outcome', ['won', 'lost'])
export const statusTagEnum = pgEnum('status_tag', ['hot', 'warm', 'cold', 'dead'])
export const clientTypeEnum = pgEnum('client_type', ['homeowner', 'builder', 'developer', 'investor', 'repeat_exclusive'])
export const aiComplexityEnum = pgEnum('ai_complexity', ['low', 'medium', 'high'])
export const eventTypeEnum = pgEnum('event_type', ['open', 'scroll', 'close', 'page_view', 'download', 'cta'])

export const users = pgTable('users', {
  id: uuid('id').primaryKey().defaultRandom(),
  username: text('username').unique().notNull(),
  passwordHash: text('password_hash').notNull(),
  servicem8StaffUuid: text('servicem8_staff_uuid').unique(),
  role: roleEnum('role').notNull().default('staff'),
  isProtected: boolean('is_protected').default(false).notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
})

export const sessions = pgTable('sessions', {
  id: uuid('id').primaryKey().defaultRandom(),
  userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
})

export const quotes = pgTable('quotes', {
  id: uuid('id').primaryKey().defaultRandom(),
  servicem8Uuid: text('servicem8_uuid').unique().notNull(),
  servicem8CompanyUuid: text('servicem8_company_uuid'),
  clientId: uuid('client_id'),
  token: uuid('token').unique().notNull().defaultRandom(),
  clientName: text('client_name').notNull(),
  companyName: text('company_name'),
  jobDescription: text('job_description'),
  jobAddress: text('job_address'),
  quoteValue: numeric('quote_value', { precision: 10, scale: 2 }),
  pdfStorageKey: text('pdf_storage_key'),
  shortCode: text('short_code').unique(),
  expiresAt: timestamp('expires_at', { withTimezone: true }),
  emailGateEnabled: boolean('email_gate_enabled').default(false).notNull(),
  ownerUserId: uuid('owner_user_id').references(() => users.id),
  pipelineStage: pipelineStageEnum('pipeline_stage').notNull().default('pending_quote'),
  outcome: outcomeEnum('outcome'),
  workOrderId: text('work_order_id'),
  convertedAt: timestamp('converted_at', { withTimezone: true }),
  closedAt: timestamp('closed_at', { withTimezone: true }),
  statusTag: statusTagEnum('status_tag'),
  clientType: clientTypeEnum('client_type'),
  aiScore: integer('ai_score'),
  aiConfidence: numeric('ai_confidence', { precision: 4, scale: 3 }),
  aiComplexity: aiComplexityEnum('ai_complexity'),
  internalNotes: text('internal_notes'),
  sentAt: timestamp('sent_at', { withTimezone: true }),
  openedNotifiedAt: timestamp('opened_notified_at', { withTimezone: true }),
  highIntentNotifiedAt: timestamp('high_intent_notified_at', { withTimezone: true }),
  archivedAt: timestamp('archived_at', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
})

export const quoteRecipients = pgTable('quote_recipients', {
  id: uuid('id').primaryKey().defaultRandom(),
  quoteId: uuid('quote_id').notNull().references(() => quotes.id, { onDelete: 'cascade' }),
  email: text('email').notNull(),
  name: text('name'),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
}, (table) => [
  index('quote_recipients_quote_id_idx').on(table.quoteId),
  index('quote_recipients_email_idx').on(table.email),
])

export const quoteEvents = pgTable('quote_events', {
  id: uuid('id').primaryKey().defaultRandom(),
  quoteId: uuid('quote_id').notNull().references(() => quotes.id, { onDelete: 'cascade' }),
  recipientId: uuid('recipient_id').references(() => quoteRecipients.id, { onDelete: 'set null' }),
  eventType: eventTypeEnum('event_type').notNull(),
  deviceType: text('device_type'),
  sessionId: uuid('session_id').notNull(),
  scrollDepth: integer('scroll_depth'),
  durationMs: integer('duration_ms'),
  ip: text('ip'),
  geoCountry: text('geo_country'),
  geoCity: text('geo_city'),
  geoRegion: text('geo_region'),
  geoIsp: text('geo_isp'),
  pageNumber: integer('page_number'),
  ipHash: text('ip_hash').notNull(),
  userAgentHash: text('user_agent_hash'),
  pdfRevisionFingerprint: text('pdf_revision_fingerprint'),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
}, (table) => [index('quote_events_diary_scan_idx').on(table.quoteId, table.createdAt, table.id)])

export const quoteDiaryRevisions = pgTable('quote_diary_revisions', {
  quoteId: uuid('quote_id').notNull().references(() => quotes.id, { onDelete: 'cascade' }),
  revisionAt: timestamp('revision_at', { withTimezone: true }).notNull(),
  pdfFingerprint: text('pdf_fingerprint').notNull(),
  endedAt: timestamp('ended_at', { withTimezone: true }),
  scannedUntil: timestamp('scanned_until', { withTimezone: true }),
}, (table) => [primaryKey({ columns: [table.quoteId, table.revisionAt] })])

export const quoteDiaryNotes = pgTable('quote_diary_notes', {
  id: uuid('id').primaryKey().defaultRandom(),
  quoteId: uuid('quote_id').notNull().references(() => quotes.id, { onDelete: 'cascade' }),
  eventKey: text('event_key').notNull(),
  jobUuid: uuid('job_uuid').notNull(),
  note: text('note').notNull(),
  occurredAt: timestamp('occurred_at', { withTimezone: true }).notNull(),
  deliveredAt: timestamp('delivered_at', { withTimezone: true }),
  retryAfter: timestamp('retry_after', { withTimezone: true }).defaultNow().notNull(),
}, (table) => [
  uniqueIndex('quote_diary_notes_event_idx').on(table.quoteId, table.eventKey),
  index('quote_diary_notes_pending_idx').on(table.quoteId, table.occurredAt, table.eventKey).where(sql`${table.deliveredAt} is null`),
])

export const quoteViewerEmails = pgTable('quote_viewer_emails', {
  id: uuid('id').primaryKey().defaultRandom(),
  quoteId: uuid('quote_id').notNull().references(() => quotes.id, { onDelete: 'cascade' }),
  recipientId: uuid('recipient_id').references(() => quoteRecipients.id, { onDelete: 'set null' }),
  email: text('email').notNull(),
  name: text('name'),
  sessionId: uuid('session_id').notNull(),
  ip: text('ip'),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
})

export const quoteEngagement = pgTable('quote_engagement', {
  id: uuid('id').primaryKey().defaultRandom(),
  quoteId: uuid('quote_id').unique().notNull().references(() => quotes.id, { onDelete: 'cascade' }),
  totalOpens: integer('total_opens').default(0).notNull(),
  totalTimeMs: bigint('total_time_ms', { mode: 'number' }).default(0).notNull(),
  maxScrollDepth: integer('max_scroll_depth').default(0).notNull(),
  maxPageNumber: integer('max_page_number').default(0).notNull(),
  uniqueSessions: integer('unique_sessions').default(0).notNull(),
  uniqueDevices: integer('unique_devices').default(0).notNull(),
  forwardingSuspected: boolean('forwarding_suspected').default(false).notNull(),
  lastOpenedAt: timestamp('last_opened_at', { withTimezone: true }),
  updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
})

export const quoteNotifiedViewers = pgTable('quote_notified_viewers', {
  id: uuid('id').primaryKey().defaultRandom(),
  quoteId: uuid('quote_id').notNull().references(() => quotes.id, { onDelete: 'cascade' }),
  ipHash: text('ip_hash').notNull(),
  userAgentHash: text('user_agent_hash').notNull(),
  notifiedAt: timestamp('notified_at', { withTimezone: true }).defaultNow().notNull(),
}, (table) => [
  uniqueIndex('quote_notified_viewers_unique_idx').on(table.quoteId, table.ipHash, table.userAgentHash),
])

export const tagOverrides = pgTable('tag_overrides', {
  id: uuid('id').primaryKey().defaultRandom(),
  quoteId: uuid('quote_id').notNull().references(() => quotes.id, { onDelete: 'cascade' }),
  overriddenBy: uuid('overridden_by').notNull().references(() => users.id),
  previousTag: statusTagEnum('previous_tag').notNull(),
  newTag: statusTagEnum('new_tag').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
})

export const quoteConversationSnapshots = pgTable('quote_conversation_snapshots', {
  id: uuid('id').primaryKey().defaultRandom(),
  quoteId: uuid('quote_id').notNull().references(() => quotes.id, { onDelete: 'cascade' }),
  triggeredByUserId: uuid('triggered_by_user_id').references(() => users.id),
  summary: text('summary').notNull(),
  structuredSummary: jsonb('structured_summary').default({}).notNull(),
  snapshotCursor: jsonb('snapshot_cursor').default({}).notNull(),
  sourceStatus: text('source_status').default('complete').notNull(),
  sourceMetadata: jsonb('source_metadata').default({}).notNull(),
  safeError: text('safe_error'),
  capturedAt: timestamp('captured_at', { withTimezone: true }).defaultNow().notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
}, (table) => [
  index('quote_conversation_snapshots_quote_created_idx').on(table.quoteId, table.createdAt),
  index('quote_conversation_snapshots_triggered_by_idx').on(table.triggeredByUserId),
])

export const quoteAiSuggestions = pgTable('quote_ai_suggestions', {
  id: uuid('id').primaryKey().defaultRandom(),
  quoteId: uuid('quote_id').notNull().references(() => quotes.id, { onDelete: 'cascade' }),
  conversationSnapshotId: uuid('conversation_snapshot_id').references(() => quoteConversationSnapshots.id, { onDelete: 'set null' }),
  triggeredByUserId: uuid('triggered_by_user_id').notNull().references(() => users.id),
  nextViableMove: text('next_viable_move').notNull(),
  suggestedWinPath: text('suggested_win_path').notNull(),
  recommendedMove: text('recommended_move').default('wait').notNull(),
  suggestedTiming: text('suggested_timing').default('').notNull(),
  timingReason: text('timing_reason').default('').notNull(),
  confidence: text('confidence').default('Medium').notNull(),
  confidenceReason: text('confidence_reason').default('').notNull(),
  likelyCustomerState: text('likely_customer_state').default('').notNull(),
  reasoning: text('reasoning').default('').notNull(),
  emailDraftSubject: text('email_draft_subject').default('').notNull(),
  emailDraftBody: text('email_draft_body').default('').notNull(),
  phoneTalkingPoints: jsonb('phone_talking_points').default([]).notNull(),
  useCareGuidance: text('use_care_guidance').default('').notNull(),
  includeQuoteLink: boolean('include_quote_link').default(false).notNull(),
  partialContextNote: text('partial_context_note'),
  waitReason: text('wait_reason'),
  waitRevisitWindow: text('wait_revisit_window'),
  model: text('model').default('').notNull(),
  promptVersion: text('prompt_version').default('quote-ai-guidance-v1').notNull(),
  inputSnapshotVersion: text('input_snapshot_version').default('quote-ai-guidance-input-v1').notNull(),
  signalBucket: text('signal_bucket').notNull().default('low_signal'),
  signalLabel: text('signal_label').notNull().default('Low signal'),
  analyticsSnapshot: jsonb('analytics_snapshot').default({}).notNull(),
  recommendationKind: text('recommendation_kind').notNull().default('act_now'),
  revisitAt: timestamp('revisit_at', { withTimezone: true }),
  watchForSignals: jsonb('watch_for_signals').default([]).notNull(),
  staleAt: timestamp('stale_at', { withTimezone: true }),
  staleReason: text('stale_reason'),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
}, (table) => [
  index('quote_ai_suggestions_quote_created_idx').on(table.quoteId, table.createdAt),
  index('quote_ai_suggestions_signal_bucket_idx').on(table.signalBucket),
  index('quote_ai_suggestions_stale_at_idx').on(table.staleAt),
  index('quote_ai_suggestions_snapshot_idx').on(table.conversationSnapshotId),
  index('quote_ai_suggestions_triggered_by_idx').on(table.triggeredByUserId),
])

export const quoteAiGenerationFailures = pgTable('quote_ai_generation_failures', {
  id: uuid('id').primaryKey().defaultRandom(),
  quoteId: uuid('quote_id').notNull().references(() => quotes.id, { onDelete: 'cascade' }),
  conversationSnapshotId: uuid('conversation_snapshot_id').references(() => quoteConversationSnapshots.id, { onDelete: 'set null' }),
  triggeredByUserId: uuid('triggered_by_user_id').notNull().references(() => users.id),
  failureStage: text('failure_stage').notNull(),
  errorType: text('error_type').default('generation_error').notNull(),
  errorMessage: text('error_message').notNull(),
  attemptedAt: timestamp('attempted_at', { withTimezone: true }).defaultNow().notNull(),
  retryAfter: timestamp('retry_after', { withTimezone: true }),
  model: text('model').default('').notNull(),
  promptVersion: text('prompt_version').default('').notNull(),
  inputSnapshotVersion: text('input_snapshot_version'),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
}, (table) => [
  index('quote_ai_generation_failures_quote_created_idx').on(table.quoteId, table.createdAt),
  index('quote_ai_generation_failures_retry_after_idx').on(table.retryAfter),
  index('quote_ai_generation_failures_triggered_by_idx').on(table.triggeredByUserId),
])

export const servicem8InterpretedFiles = pgTable('servicem8_interpreted_files', {
  id: uuid('id').primaryKey().defaultRandom(),
  servicem8AttachmentUuid: text('servicem8_attachment_uuid').notNull(),
  servicem8JobUuid: text('servicem8_job_uuid').notNull(),
  name: text('name'),
  fileType: text('file_type'),
  attachmentSource: text('attachment_source'),
  editDate: text('edit_date').notNull(),
  status: text('status').notNull(),
  summary: text('summary'),
  model: text('model'),
  interpretedAt: timestamp('interpreted_at', { withTimezone: true }),
  errorMessage: text('error_message'),
  errorMetadata: jsonb('error_metadata').default({}).notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
}, (table) => [
  uniqueIndex('servicem8_interpreted_files_attachment_edit_uq').on(table.servicem8AttachmentUuid, table.editDate),
  index('servicem8_interpreted_files_job_idx').on(table.servicem8JobUuid),
  index('servicem8_interpreted_files_status_idx').on(table.status),
])

export const settings = pgTable('settings', {
  id: uuid('id').primaryKey().defaultRandom(),
  key: text('key').unique().notNull(),
  value: text('value').notNull(),
  updatedBy: uuid('updated_by').references(() => users.id),
  updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
})

export const modules = pgTable('modules', {
  id: uuid('id').primaryKey().defaultRandom(),
  slug: text('slug').unique().notNull(),
  name: text('name').notNull(),
  description: text('description'),
  adminOnly: boolean('admin_only').default(false).notNull(),
  isActive: boolean('is_active').default(true).notNull(),
  sortOrder: integer('sort_order').default(0).notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
})

export const userModuleAccess = pgTable('user_module_access', {
  userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  moduleId: uuid('module_id').notNull().references(() => modules.id, { onDelete: 'cascade' }),
  grantedBy: uuid('granted_by').references(() => users.id, { onDelete: 'set null' }),
  grantedAt: timestamp('granted_at', { withTimezone: true }).defaultNow().notNull(),
}, (table) => [
  primaryKey({ columns: [table.userId, table.moduleId] }),
])

export const auditLog = pgTable('audit_log', {
  id: uuid('id').primaryKey().defaultRandom(),
  actorId: uuid('actor_id').references(() => users.id, { onDelete: 'set null' }),
  entityType: text('entity_type'),
  action: text('action').notNull(),
  targetId: uuid('target_id'),
  detail: jsonb('detail'),
  ipAddress: text('ip_address'),
  archivedAt: timestamp('archived_at', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
}, (table) => [
  index('audit_log_created_at_idx').on(table.createdAt),
  index('audit_log_actor_id_idx').on(table.actorId),
  index('audit_log_entity_type_idx').on(table.entityType),
  index('audit_log_archived_at_idx').on(table.archivedAt),
])

export const errorLog = pgTable('error_log', {
  id: uuid('id').primaryKey().defaultRandom(),
  level: text('level').notNull().default('error'),
  source: text('source').notNull(),
  message: text('message').notNull(),
  stack: text('stack'),
  userId: uuid('user_id').references(() => users.id, { onDelete: 'set null' }),
  requestId: text('request_id'),
  metadata: jsonb('metadata'),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
}, (table) => [
  index('error_log_created_at_idx').on(table.createdAt),
  index('error_log_source_idx').on(table.source),
  index('error_log_user_id_idx').on(table.userId),
])

import {
  pgTable,
  text,
  integer,
  bigint,
  boolean,
  real,
  jsonb,
  timestamp,
  uniqueIndex,
  index,
  primaryKey,
  pgEnum,
} from "drizzle-orm/pg-core";
import type { Duel, Judgement } from "@/lib/contests";
import { sql } from "drizzle-orm";

/**
 * Money is stored as integer micro-USDC (1 USDC = 1_000_000) everywhere.
 * `dataMode` labels the provenance of every row a user can see.
 */
export const dataMode = pgEnum("data_mode", ["DEMO", "SIMULATED", "TESTNET", "LIVE"]);

const id = () => text("id").primaryKey();
const createdAt = () => timestamp("created_at", { withTimezone: true }).notNull().defaultNow();
const updatedAt = () => timestamp("updated_at", { withTimezone: true }).notNull().defaultNow();
const micro = (name: string) => bigint(name, { mode: "number" });

// ───────────────────────────── identity ─────────────────────────────

export const users = pgTable("users", {
  id: id(),
  email: text("email").notNull().unique(),
  name: text("name").notNull(),
  /** Null for accounts that only sign in with Google. */
  passwordHash: text("password_hash"),
  /** Set once the person proves they own the address (emailed code or Google). Nothing works before. */
  emailVerifiedAt: timestamp("email_verified_at", { withTimezone: true }),
  /** Google account subject ("sub"), when they sign in with Google. */
  googleSub: text("google_sub").unique(),
  /** Bumped on password reset or "sign out everywhere"; sessions carrying an older version are rejected. */
  sessionVersion: integer("session_version").notNull().default(0),
  /** Guest accounts are created for anonymous demo visitors and expire. */
  isGuest: boolean("is_guest").notNull().default(false),
  lastLoginAt: timestamp("last_login_at", { withTimezone: true }),
  createdAt: createdAt(),
});

/** One-time codes sent by email: verify an address, or reset a password. Only a hash is stored. */
export const emailCodes = pgTable(
  "email_codes",
  {
    id: id(),
    userId: text("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
    email: text("email").notNull(),
    purpose: text("purpose").notNull(), // verify | reset
    codeHash: text("code_hash").notNull(),
    attempts: integer("attempts").notNull().default(0),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    consumedAt: timestamp("consumed_at", { withTimezone: true }),
    createdAt: createdAt(),
  },
  (t) => [index("email_codes_user_idx").on(t.userId, t.purpose, t.createdAt)],
);

/** Every email GrowTendril sends (or would have sent in development), for support and audit. Bodies are not kept. */
export const emailLog = pgTable(
  "email_log",
  {
    id: id(),
    userId: text("user_id").references(() => users.id, { onDelete: "set null" }),
    to: text("to").notNull(),
    kind: text("kind").notNull(), // verify_code | reset_code | welcome | credit_added | invite | report (older rows: subscription_*, renewal_reminder, payment_failed)
    subject: text("subject").notNull(),
    status: text("status").notNull(), // sent | failed | logged
    providerId: text("provider_id"),
    error: text("error"),
    createdAt: createdAt(),
  },
  (t) => [index("email_log_user_idx").on(t.userId, t.createdAt)],
);

/** Legacy: subscription plans, replaced by prepaid credit (credit_ledger). Kept so old rows stay readable. */
export const subscriptions = pgTable("subscriptions", {
  id: id(),
  userId: text("user_id").notNull().unique().references(() => users.id, { onDelete: "cascade" }),
  provider: text("provider").notNull().default("celo"), // celo | dev
  plan: text("plan").notNull(), // starter | growth
  status: text("status").notNull(), // active | past_due (grace after the period ends) | canceled
  currentPeriodEnd: timestamp("current_period_end", { withTimezone: true }),
  /** When the "your plan ends soon" email went out for the current period. */
  renewalReminderAt: timestamp("renewal_reminder_at", { withTimezone: true }),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

/**
 * Prepaid credit, in micro-USDC. Top-ups add (+), services deduct (−), refunds add back. The
 * balance is the sum. `ref` makes each entry happen once (an invoice pays once; a job is charged once).
 */
export const creditLedger = pgTable(
  "credit_ledger",
  {
    id: id(),
    userId: text("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
    projectId: text("project_id").references(() => projects.id, { onDelete: "set null" }),
    kind: text("kind").notNull(), // topup | charge | refund
    service: text("service"), // scan | creator_report | campaign_brief
    amountMicro: micro("amount_micro").notNull(),
    ref: text("ref").notNull(),
    note: text("note"),
    actorId: text("actor_id"),
    createdAt: createdAt(),
  },
  (t) => [index("credit_ledger_user_idx").on(t.userId, t.createdAt), uniqueIndex("credit_ledger_ref_uq").on(t.kind, t.ref)],
);

/**
 * A USDC payment request on Celo. The amount carries a unique micro-USDC suffix so an incoming
 * transfer can be matched to it; the transaction hash is unique so one payment pays once.
 */
export const billingInvoices = pgTable(
  "billing_invoices",
  {
    id: id(),
    userId: text("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
    plan: text("plan").notNull(),
    /** Exact amount to send, micro-USDC (6 decimals, same as USDC's ERC-20 interface on Celo). */
    amountMicro: micro("amount_micro").notNull(),
    /** The plan price without the matching suffix; any payment of at least this counts by hash. */
    priceMicro: micro("price_micro").notNull(),
    payTo: text("pay_to").notNull(),
    chain: text("chain").notNull().default("Celo"),
    /** Celo block height when the invoice was created; earlier transfers can't pay it. */
    fromBlock: text("from_block").notNull(),
    status: text("status").notNull().default("pending"), // pending | paid | expired
    txHash: text("tx_hash").unique(),
    payer: text("payer"),
    /** What the transaction actually sent (it can be more than asked). */
    paidMicro: micro("paid_micro"),
    periodEnd: timestamp("period_end", { withTimezone: true }),
    createdAt: createdAt(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    paidAt: timestamp("paid_at", { withTimezone: true }),
  },
  (t) => [index("billing_invoices_user_idx").on(t.userId, t.createdAt), index("billing_invoices_status_idx").on(t.status)],
);

export const projects = pgTable(
  "projects",
  {
    id: id(),
    ownerId: text("owner_id").notNull().references(() => users.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    website: text("website"),
    docsUrl: text("docs_url"),
    xHandle: text("x_handle"),
    githubUrl: text("github_url"),
    description: text("description").notNull().default(""),
    /** HMAC secret for the conversion-event webhook. Never sent to the browser after creation. */
    webhookSecret: text("webhook_secret").notNull(),
    onboardingStep: integer("onboarding_step").notNull().default(1),
    dataMode: dataMode("data_mode").notNull().default("LIVE"),
    /** Autopilot cadence for the operator cycle: off | hourly | every_6h | daily */
    autopilot: text("autopilot").notNull().default("off"),
    lastCycleAt: timestamp("last_cycle_at", { withTimezone: true }),
    createdAt: createdAt(),
  },
  (t) => [index("projects_owner_idx").on(t.ownerId)],
);

/** Workspace membership. Roles: owner > admin > member > viewer. */
export const memberships = pgTable(
  "memberships",
  {
    id: id(),
    projectId: text("project_id").notNull().references(() => projects.id, { onDelete: "cascade" }),
    userId: text("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
    role: text("role").notNull(),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex("memberships_project_user_uq").on(t.projectId, t.userId), index("memberships_user_idx").on(t.userId)],
);

export const invites = pgTable(
  "invites",
  {
    id: id(),
    projectId: text("project_id").notNull().references(() => projects.id, { onDelete: "cascade" }),
    email: text("email").notNull(),
    role: text("role").notNull(),
    /** sha256 of the invite token; the token itself is only shown once. */
    tokenHash: text("token_hash").notNull().unique(),
    invitedBy: text("invited_by").references(() => users.id, { onDelete: "set null" }),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    acceptedAt: timestamp("accepted_at", { withTimezone: true }),
    createdAt: createdAt(),
  },
  (t) => [index("invites_project_idx").on(t.projectId)],
);

/** Per-workspace credentials for data providers, encrypted at rest (AES-256-GCM). */
export const integrations = pgTable(
  "integrations",
  {
    id: id(),
    projectId: text("project_id").notNull().references(() => projects.id, { onDelete: "cascade" }),
    provider: text("provider").notNull(),
    /** base64(iv | tag | ciphertext) of a JSON object of credential fields. */
    secret: text("secret").notNull(),
    /** Non-secret hint for the UI, e.g. "••••a1f3". */
    hint: text("hint"),
    config: jsonb("config").$type<Record<string, string>>().notNull().default({}),
    status: text("status").notNull().default("connected"), // connected | error
    lastCheckedAt: timestamp("last_checked_at", { withTimezone: true }),
    lastError: text("last_error"),
    createdBy: text("created_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [uniqueIndex("integrations_project_provider_uq").on(t.projectId, t.provider)],
);

/** Durable background jobs (operator cycles, settlement polling, deposits). Leased by the worker. */
export const jobs = pgTable(
  "jobs",
  {
    id: id(),
    projectId: text("project_id").references(() => projects.id, { onDelete: "cascade" }),
    kind: text("kind").notNull(), // cycle | settlements | gateway_deposit | cleanup
    status: text("status").notNull().default("queued"), // queued | running | done | failed
    payload: jsonb("payload").$type<Record<string, unknown>>().notNull().default({}),
    result: jsonb("result").$type<Record<string, unknown>>(),
    runAt: timestamp("run_at", { withTimezone: true }).notNull().defaultNow(),
    attempts: integer("attempts").notNull().default(0),
    maxAttempts: integer("max_attempts").notNull().default(3),
    lockedBy: text("locked_by"),
    lockedUntil: timestamp("locked_until", { withTimezone: true }),
    lastError: text("last_error"),
    /** Prevents duplicate scheduling of the same logical job. */
    dedupeKey: text("dedupe_key").unique(),
    trigger: text("trigger").notNull().default("system"), // system | user | schedule
    createdAt: createdAt(),
    startedAt: timestamp("started_at", { withTimezone: true }),
    finishedAt: timestamp("finished_at", { withTimezone: true }),
  },
  (t) => [index("jobs_due_idx").on(t.status, t.runAt), index("jobs_project_idx").on(t.projectId, t.createdAt)],
);

// ───────────────────────────── product intelligence ─────────────────────────────

export const productProfiles = pgTable("product_profiles", {
  id: id(),
  projectId: text("project_id").notNull().unique().references(() => projects.id, { onDelete: "cascade" }),
  summary: text("summary").notNull(),
  category: text("category").notNull(),
  /** Who buys: businesses | consumers | developers. Drives sources, templates and copy. */
  audience: text("audience").notNull().default("businesses"),
  targetUsers: jsonb("target_users").$type<string[]>().notNull().default([]),
  competitors: jsonb("competitors").$type<string[]>().notNull().default([]),
  valueProps: jsonb("value_props").$type<string[]>().notNull().default([]),
  integrations: jsonb("integrations").$type<string[]>().notNull().default([]),
  useCases: jsonb("use_cases").$type<string[]>().notNull().default([]),
  pricing: text("pricing"),
  terminology: jsonb("terminology").$type<string[]>().notNull().default([]),
  /** Search terms the discovery engine uses across providers. */
  keywords: jsonb("keywords").$type<string[]>().notNull().default([]),
  crawledSources: jsonb("crawled_sources").$type<{ url: string; ok: boolean; note?: string }[]>().notNull().default([]),
  generatedBy: text("generated_by").notNull(), // 'claude' | 'heuristic' | 'founder' | 'demo'
  founderEdited: boolean("founder_edited").notNull().default(false),
  updatedAt: updatedAt(),
});

export const icps = pgTable(
  "icps",
  {
    id: id(),
    projectId: text("project_id").notNull().references(() => projects.id, { onDelete: "cascade" }),
    tier: text("tier").notNull(), // primary | secondary
    title: text("title").notNull(),
    description: text("description").notNull(),
    companySize: text("company_size"),
    segments: jsonb("segments").$type<string[]>().notNull().default([]),
    signals: jsonb("signals").$type<string[]>().notNull().default([]),
    createdAt: createdAt(),
  },
  (t) => [index("icps_project_idx").on(t.projectId)],
);

// ───────────────────────────── missions & budget ─────────────────────────────

export const missions = pgTable(
  "missions",
  {
    id: id(),
    projectId: text("project_id").notNull().references(() => projects.id, { onDelete: "cascade" }),
    template: text("template").notNull(), // first_users | first_customers | find_buyers | own_narrative | kol_discovery | first_100_devs | custom
    name: text("name").notNull(),
    goalDescription: text("goal_description").notNull(),
    /** Conversion event that counts toward the goal. */
    goalEvent: text("goal_event").notNull(),
    goalTarget: integer("goal_target").notNull(),
    budgetMicro: micro("budget_micro").notNull(),
    startsAt: timestamp("starts_at", { withTimezone: true }).notNull(),
    endsAt: timestamp("ends_at", { withTimezone: true }).notNull(),
    status: text("status").notNull().default("active"), // active | paused | completed
    dataMode: dataMode("data_mode").notNull().default("LIVE"),
    createdAt: createdAt(),
  },
  (t) => [index("missions_project_idx").on(t.projectId)],
);

export const missionBudgets = pgTable(
  "mission_budgets",
  {
    id: id(),
    missionId: text("mission_id").notNull().references(() => missions.id, { onDelete: "cascade" }),
    category: text("category").notNull(), // research | kol | bounty | content | services | community
    allocatedMicro: micro("allocated_micro").notNull(),
    updatedAt: updatedAt(),
  },
  (t) => [uniqueIndex("mission_budget_cat_uq").on(t.missionId, t.category)],
);

export const policies = pgTable("policies", {
  id: id(),
  projectId: text("project_id").notNull().unique().references(() => projects.id, { onDelete: "cascade" }),
  /** Founder opt-in for autonomous research/data/API spend within maxTransaction and the daily limit. */
  autonomyEnabled: boolean("autonomy_enabled").notNull().default(false),
  maxTransactionMicro: micro("max_transaction_micro").notNull(),
  dailySpendMicro: micro("daily_spend_micro").notNull(),
  kolApprovalThresholdMicro: micro("kol_approval_threshold_micro").notNull(),
  bountyApprovalThresholdMicro: micro("bounty_approval_threshold_micro").notNull(),
  /** Absolute ceiling — anything above is denied, approval or not. */
  hardCeilingMicro: micro("hard_ceiling_micro").notNull(),
  /** Explicitly configured after the launch cap; existing policies retain their effective ceiling. */
  customPaymentCeilingEnabled: boolean("custom_payment_ceiling_enabled").notNull().default(false),
  autonomousCategories: jsonb("autonomous_categories").$type<string[]>().notNull(),
  approvalCategories: jsonb("approval_categories").$type<string[]>().notNull(),
  forbiddenActions: jsonb("forbidden_actions").$type<string[]>().notNull(),
  /** Hostnames of x402 services the agent may buy from without approval. `*` = any marketplace-listed service. */
  approvedServiceHosts: jsonb("approved_service_hosts").$type<string[]>().notNull(),
  allowedTokens: jsonb("allowed_tokens").$type<string[]>().notNull(),
  allowedChains: jsonb("allowed_chains").$type<string[]>().notNull(),
  version: integer("version").notNull().default(1),
  updatedAt: updatedAt(),
});

// ───────────────────────────── market data ─────────────────────────────

export const sources = pgTable(
  "sources",
  {
    id: id(),
    projectId: text("project_id").notNull().references(() => projects.id, { onDelete: "cascade" }),
    provider: text("provider").notNull(), // bluesky | github | hackernews | reddit | youtube | x | rss | website | x402 | demo
    url: text("url").notNull(),
    title: text("title"),
    fetchedAt: timestamp("fetched_at", { withTimezone: true }).notNull().defaultNow(),
    dataMode: dataMode("data_mode").notNull(),
  },
  (t) => [uniqueIndex("sources_project_url_uq").on(t.projectId, t.url)],
);

export const socialPosts = pgTable(
  "social_posts",
  {
    id: id(),
    projectId: text("project_id").notNull().references(() => projects.id, { onDelete: "cascade" }),
    sourceId: text("source_id").notNull().references(() => sources.id, { onDelete: "cascade" }),
    provider: text("provider").notNull(),
    externalId: text("external_id").notNull(),
    url: text("url").notNull(),
    authorHandle: text("author_handle").notNull(),
    authorName: text("author_name"),
    authorUrl: text("author_url"),
    authorFollowers: integer("author_followers"),
    title: text("title"),
    content: text("content").notNull(),
    publishedAt: timestamp("published_at", { withTimezone: true }).notNull(),
    engagement: jsonb("engagement").$type<{ likes?: number; comments?: number; shares?: number; views?: number; score?: number; stars?: number }>().notNull().default({}),
    topics: jsonb("topics").$type<string[]>().notNull().default([]),
    entities: jsonb("entities").$type<{ companies: string[]; products: string[]; people: string[] }>().notNull().default({ companies: [], products: [], people: [] }),
    dataMode: dataMode("data_mode").notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex("posts_ext_uq").on(t.projectId, t.provider, t.externalId),
    index("posts_published_idx").on(t.projectId, t.publishedAt),
  ],
);

export const companies = pgTable(
  "companies",
  {
    id: id(),
    projectId: text("project_id").notNull().references(() => projects.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    domain: text("domain"),
    description: text("description"),
    githubOrg: text("github_org"),
    xHandle: text("x_handle"),
    /** Component scores 0-100 + explanations, see lib/scoring/intent.ts */
    scores: jsonb("scores").$type<Record<string, unknown>>().notNull().default({}),
    overallScore: integer("overall_score").notNull().default(0),
    fitScore: integer("fit_score").notNull().default(0),
    intentScore: integer("intent_score").notNull().default(0),
    /** Agent confidence that this is a real, qualified opportunity (0-1). */
    confidence: real("confidence").notNull().default(0),
    whyNow: jsonb("why_now").$type<string[]>().notNull().default([]),
    whyFit: text("why_fit"),
    recommendedAction: text("recommended_action"),
    status: text("status").notNull().default("candidate"), // candidate | qualified | contacted | dismissed
    dataMode: dataMode("data_mode").notNull(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [uniqueIndex("companies_project_name_uq").on(t.projectId, t.name)],
);

export const people = pgTable(
  "people",
  {
    id: id(),
    projectId: text("project_id").notNull().references(() => projects.id, { onDelete: "cascade" }),
    companyId: text("company_id").references(() => companies.id, { onDelete: "set null" }),
    name: text("name").notNull(),
    handle: text("handle"),
    provider: text("provider"),
    role: text("role"),
    url: text("url"),
    dataMode: dataMode("data_mode").notNull(),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex("people_project_handle_uq").on(t.projectId, t.provider, t.handle)],
);

export const kols = pgTable(
  "kols",
  {
    id: id(),
    projectId: text("project_id").notNull().references(() => projects.id, { onDelete: "cascade" }),
    personId: text("person_id").references(() => people.id, { onDelete: "set null" }),
    provider: text("provider").notNull(),
    handle: text("handle").notNull(),
    displayName: text("display_name"),
    url: text("url"),
    followers: integer("followers"),
    /** Eight component scores with explanations, see lib/scoring/kol.ts */
    metrics: jsonb("metrics").$type<Record<string, unknown>>().notNull().default({}),
    overallScore: integer("overall_score").notNull().default(0),
    whyNow: jsonb("why_now").$type<string[]>().notNull().default([]),
    recommendedAngle: text("recommended_angle"),
    /** What the creator publishes about themselves on that platform: bio, links, public email. */
    profile: jsonb("profile").$type<{ bio?: string; links?: string[]; publicEmail?: string; location?: string; avatarUrl?: string; fetchedAt?: string }>().notNull().default({}),
    payoutAddress: text("payout_address"),
    /** Local stablecoin this creator is paid in through Textile FX. Null means USDC. */
    payoutToken: text("payout_token"),
    status: text("status").notNull().default("candidate"), // candidate | shortlisted | engaged | dismissed
    dataMode: dataMode("data_mode").notNull(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [uniqueIndex("kols_project_handle_uq").on(t.projectId, t.provider, t.handle)],
);

/** Snapshots of the influencer report, so it can be read, shared and exported as generated. */
export const creatorReports = pgTable(
  "creator_reports",
  {
    id: id(),
    projectId: text("project_id").notNull().references(() => projects.id, { onDelete: "cascade" }),
    data: jsonb("data").$type<Record<string, unknown>>().notNull(),
    generatedBy: text("generated_by").notNull(), // template | claude
    createdAt: createdAt(),
  },
  (t) => [index("creator_reports_project_idx").on(t.projectId, t.createdAt)],
);

export const narratives = pgTable(
  "narratives",
  {
    id: id(),
    projectId: text("project_id").notNull().references(() => projects.id, { onDelete: "cascade" }),
    key: text("key").notNull(),
    label: text("label").notNull(),
    terms: jsonb("terms").$type<string[]>().notNull().default([]),
    status: text("status").notNull(), // EMERGING | ACCELERATING | PEAKING | DECLINING | CONTROVERSIAL | UNDEREXPLORED | STABLE
    volume7d: integer("volume_7d").notNull().default(0),
    volumePrev7d: integer("volume_prev_7d").notNull().default(0),
    velocityPct: integer("velocity_pct").notNull().default(0),
    relevance: integer("relevance").notNull().default(0),
    controversy: real("controversy").notNull().default(0),
    summary: text("summary"),
    dataMode: dataMode("data_mode").notNull(),
    updatedAt: updatedAt(),
  },
  (t) => [uniqueIndex("narratives_project_key_uq").on(t.projectId, t.key)],
);

export const narrativePosts = pgTable(
  "narrative_posts",
  {
    narrativeId: text("narrative_id").notNull().references(() => narratives.id, { onDelete: "cascade" }),
    postId: text("post_id").notNull().references(() => socialPosts.id, { onDelete: "cascade" }),
  },
  (t) => [primaryKey({ columns: [t.narrativeId, t.postId] })],
);

export const narrativeCompanies = pgTable(
  "narrative_companies",
  {
    narrativeId: text("narrative_id").notNull().references(() => narratives.id, { onDelete: "cascade" }),
    companyId: text("company_id").notNull().references(() => companies.id, { onDelete: "cascade" }),
  },
  (t) => [primaryKey({ columns: [t.narrativeId, t.companyId] })],
);

export const narrativeKols = pgTable(
  "narrative_kols",
  {
    narrativeId: text("narrative_id").notNull().references(() => narratives.id, { onDelete: "cascade" }),
    kolId: text("kol_id").notNull().references(() => kols.id, { onDelete: "cascade" }),
  },
  (t) => [primaryKey({ columns: [t.narrativeId, t.kolId] })],
);

export const productMentions = pgTable(
  "product_mentions",
  {
    id: id(),
    projectId: text("project_id").notNull().references(() => projects.id, { onDelete: "cascade" }),
    postId: text("post_id").notNull().unique().references(() => socialPosts.id, { onDelete: "cascade" }),
    sentiment: text("sentiment").notNull(), // positive | negative | neutral
    categories: jsonb("categories").$type<string[]>().notNull().default([]),
    issueKey: text("issue_key"),
    competitor: text("competitor"),
    churnRisk: boolean("churn_risk").notNull().default(false),
    purchaseIntent: boolean("purchase_intent").notNull().default(false),
    dataMode: dataMode("data_mode").notNull(),
    createdAt: createdAt(),
  },
);

export const productIssues = pgTable(
  "product_issues",
  {
    id: id(),
    projectId: text("project_id").notNull().references(() => projects.id, { onDelete: "cascade" }),
    key: text("key").notNull(),
    label: text("label").notNull(),
    mentions7d: integer("mentions_7d").notNull().default(0),
    mentionsPrev7d: integer("mentions_prev_7d").notNull().default(0),
    changePct: integer("change_pct").notNull().default(0),
    segment: text("segment"),
    recommendation: text("recommendation"),
    blocksAcquisition: boolean("blocks_acquisition").notNull().default(false),
    dataMode: dataMode("data_mode").notNull(),
    updatedAt: updatedAt(),
  },
  (t) => [uniqueIndex("issues_project_key_uq").on(t.projectId, t.key)],
);

// ───────────────────────────── opportunities & experiments ─────────────────────────────

export const opportunities = pgTable(
  "opportunities",
  {
    id: id(),
    projectId: text("project_id").notNull().references(() => projects.id, { onDelete: "cascade" }),
    missionId: text("mission_id").references(() => missions.id, { onDelete: "set null" }),
    number: integer("number").notNull(),
    /** e.g. "company:<id>" — one opportunity per subject; re-analysis updates it. */
    subjectKey: text("subject_key").notNull(),
    type: text("type").notNull(), // CUSTOMER | KOL | NARRATIVE | PARTNERSHIP | CONTENT | COMMUNITY | PERSON | PRODUCT_ISSUE | COMPETITOR | EVENT
    secondaryType: text("secondary_type"),
    title: text("title").notNull(),
    whyNow: jsonb("why_now").$type<string[]>().notNull().default([]),
    recommendedAction: text("recommended_action").notNull(),
    confidence: real("confidence").notNull(),
    expectedValue: text("expected_value").notNull(), // LOW | MEDIUM | HIGH
    estimatedCostMicro: micro("estimated_cost_micro").notNull().default(0),
    scores: jsonb("scores").$type<Record<string, unknown>>().notNull().default({}),
    overallScore: integer("overall_score").notNull().default(0),
    status: text("status").notNull().default("open"), // open | researching | experiment | dismissed | won
    companyId: text("company_id").references(() => companies.id, { onDelete: "set null" }),
    kolId: text("kol_id").references(() => kols.id, { onDelete: "set null" }),
    narrativeId: text("narrative_id").references(() => narratives.id, { onDelete: "set null" }),
    issueId: text("issue_id").references(() => productIssues.id, { onDelete: "set null" }),
    dataMode: dataMode("data_mode").notNull(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [uniqueIndex("opps_project_number_uq").on(t.projectId, t.number), uniqueIndex("opps_project_subject_uq").on(t.projectId, t.subjectKey)],
);

export const evidence = pgTable(
  "evidence",
  {
    id: id(),
    projectId: text("project_id").notNull().references(() => projects.id, { onDelete: "cascade" }),
    postId: text("post_id").references(() => socialPosts.id, { onDelete: "set null" }),
    companyId: text("company_id").references(() => companies.id, { onDelete: "cascade" }),
    kolId: text("kol_id").references(() => kols.id, { onDelete: "cascade" }),
    narrativeId: text("narrative_id").references(() => narratives.id, { onDelete: "cascade" }),
    opportunityId: text("opportunity_id").references(() => opportunities.id, { onDelete: "cascade" }),
    /** x402 purchase that produced this evidence, if any. */
    purchaseId: text("purchase_id"),
    /** Natural key so re-analysis never duplicates evidence. */
    dedupeKey: text("dedupe_key").notNull().unique(),
    sourceUrl: text("source_url").notNull(),
    sourceTitle: text("source_title"),
    provider: text("provider").notNull(),
    excerpt: text("excerpt").notNull(),
    signalType: text("signal_type").notNull(),
    observedAt: timestamp("observed_at", { withTimezone: true }).notNull(),
    weight: real("weight").notNull().default(1),
    classifiedBy: text("classified_by").notNull(), // rule | claude | x402 | demo
    dataMode: dataMode("data_mode").notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    index("evidence_company_idx").on(t.companyId),
    index("evidence_kol_idx").on(t.kolId),
    index("evidence_narrative_idx").on(t.narrativeId),
    index("evidence_opp_idx").on(t.opportunityId),
  ],
);

export const experiments = pgTable(
  "experiments",
  {
    id: id(),
    projectId: text("project_id").notNull().references(() => projects.id, { onDelete: "cascade" }),
    missionId: text("mission_id").notNull().references(() => missions.id, { onDelete: "cascade" }),
    opportunityId: text("opportunity_id").references(() => opportunities.id, { onDelete: "set null" }),
    number: integer("number").notNull(),
    title: text("title").notNull(),
    hypothesis: text("hypothesis").notNull(),
    channel: text("channel").notNull(), // kol | content | bounty | research | community | partnership
    budgetCategory: text("budget_category").notNull(),
    target: text("target").notNull(),
    action: text("action").notNull(),
    budgetMicro: micro("budget_micro").notNull(),
    successEvent: text("success_event").notNull(),
    successTarget: integer("success_target").notNull(),
    /** Stop if CPA exceeds maxCpaMicro once afterSpendMicro has been spent. */
    stopMaxCpaMicro: micro("stop_max_cpa_micro").notNull(),
    stopAfterSpendMicro: micro("stop_after_spend_micro").notNull(),
    timeframeDays: integer("timeframe_days").notNull(),
    startsAt: timestamp("starts_at", { withTimezone: true }),
    endsAt: timestamp("ends_at", { withTimezone: true }),
    status: text("status").notNull().default("proposed"), // proposed | awaiting_approval | running | succeeded | failed | stopped
    /** Who gets paid when this isn't a creator campaign (a writer, a community, a bounty winner). */
    recipientAddress: text("recipient_address"),
    recipientLabel: text("recipient_label"),
    /** Proof the paid work exists (the post, article or merged PR). The second tranche waits for it. */
    deliveryUrl: text("delivery_url"),
    deliveryNote: text("delivery_note"),
    deliveredAt: timestamp("delivered_at", { withTimezone: true }),
    deliveredBy: text("delivered_by").references(() => users.id, { onDelete: "set null" }),
    outcome: jsonb("outcome").$type<Record<string, unknown>>(),
    evidenceIds: jsonb("evidence_ids").$type<string[]>().notNull().default([]),
    dataMode: dataMode("data_mode").notNull(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [uniqueIndex("experiments_project_number_uq").on(t.projectId, t.number)],
);

export const campaigns = pgTable("campaigns", {
  id: id(),
  experimentId: text("experiment_id").notNull().references(() => experiments.id, { onDelete: "cascade" }),
  kolId: text("kol_id").references(() => kols.id, { onDelete: "set null" }),
  name: text("name").notNull(),
  channel: text("channel").notNull(),
  utmSource: text("utm_source").notNull(),
  utmMedium: text("utm_medium").notNull(),
  utmCampaign: text("utm_campaign").notNull(),
  referralCode: text("referral_code").notNull().unique(),
  destinationUrl: text("destination_url").notNull(),
  brief: jsonb("brief").$type<Record<string, unknown>>(),
  createdAt: createdAt(),
});

export const conversionEvents = pgTable(
  "conversion_events",
  {
    id: id(),
    projectId: text("project_id").notNull().references(() => projects.id, { onDelete: "cascade" }),
    campaignId: text("campaign_id").references(() => campaigns.id, { onDelete: "set null" }),
    eventType: text("event_type").notNull(), // visit | signup | lead | booking | app_install | demo_request | purchase | wallet_connect | sdk_key_created | sdk_install | custom
    customName: text("custom_name"),
    visitorId: text("visitor_id"),
    referralCode: text("referral_code"),
    valueMicro: micro("value_micro").notNull().default(0),
    source: text("source").notNull(), // redirect | webhook | manual (founder-reported) | demo
    idempotencyKey: text("idempotency_key").notNull().unique(),
    metadata: jsonb("metadata").$type<Record<string, unknown>>().notNull().default({}),
    occurredAt: timestamp("occurred_at", { withTimezone: true }).notNull(),
    dataMode: dataMode("data_mode").notNull(),
    createdAt: createdAt(),
  },
  (t) => [index("events_project_idx").on(t.projectId, t.eventType)],
);

/** Authenticated merchant connection, with network/contract pinned by the workspace owner. */
export const commerceConnections = pgTable("commerce_connections", {
  projectId: text("project_id").primaryKey().references(() => projects.id, { onDelete: "cascade" }),
  chainId: integer("chain_id").notNull(),
  contract: text("contract").notNull(),
  merchantAddress: text("merchant_address").notNull(),
  status: text("status").notNull().default("connected"),
  lastEventAt: timestamp("last_event_at", { withTimezone: true }),
  updatedAt: updatedAt(),
});
export const commerceOrders = pgTable("commerce_orders", {
  id: id(), projectId: text("project_id").notNull().references(() => projects.id, { onDelete: "cascade" }),
  paymentId: text("payment_id").notNull(), merchantOrderId: text("merchant_order_id").notNull(),
  chainId: integer("chain_id").notNull(), contract: text("contract").notNull(),
  customerId: text("customer_id").notNull(), referralCode: text("referral_code"),
  authorizedMicro: micro("authorized_micro").notNull().default(0), capturedMicro: micro("captured_micro").notNull().default(0),
  refundedMicro: micro("refunded_micro").notNull().default(0), status: text("status").notNull().default("reserved"),
  dataMode: dataMode("data_mode").notNull(), createdAt: createdAt(), updatedAt: updatedAt(),
}, t => [uniqueIndex("commerce_payment_uq").on(t.projectId, t.chainId, t.contract, t.paymentId), uniqueIndex("commerce_order_uq").on(t.projectId, t.merchantOrderId)]);
export const commerceEvents = pgTable("commerce_events", {
  id: id(), orderId: text("order_id").notNull().references(() => commerceOrders.id, { onDelete: "cascade" }),
  projectId: text("project_id").notNull().references(() => projects.id, { onDelete: "cascade" }),
  eventKey: text("event_key").notNull(), body: jsonb("body").$type<Record<string, unknown>>().notNull(),
  createdAt: createdAt(),
}, t => [uniqueIndex("commerce_event_uq").on(t.projectId, t.eventKey)]);

export const creatorWalletChallenges = pgTable("creator_wallet_challenges", {
  id: id(), userId: text("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  participantId: text("participant_id").notNull().references(() => creatorParticipants.id, { onDelete: "cascade" }),
  address: text("address").notNull(), chainId: integer("chain_id").notNull(), message: text("message").notNull(),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  verifiedAt: timestamp("verified_at", { withTimezone: true }), consumedAt: timestamp("consumed_at", { withTimezone: true }),
  createdAt: createdAt(),
});

export const attribution = pgTable("attribution", {
  id: id(),
  conversionEventId: text("conversion_event_id").notNull().unique().references(() => conversionEvents.id, { onDelete: "cascade" }),
  campaignId: text("campaign_id").notNull().references(() => campaigns.id, { onDelete: "cascade" }),
  experimentId: text("experiment_id").notNull().references(() => experiments.id, { onDelete: "cascade" }),
  model: text("model").notNull(), // referral_code (deterministic first-party join)
  weight: real("weight").notNull().default(1),
  createdAt: createdAt(),
});

// ───────────────────────────── agent decisions & money ─────────────────────────────

export const agentRuns = pgTable("agent_runs", {
  id: id(),
  projectId: text("project_id").notNull().references(() => projects.id, { onDelete: "cascade" }),
  trigger: text("trigger").notNull(), // manual | schedule | demo
  status: text("status").notNull(), // running | completed | failed
  stats: jsonb("stats").$type<Record<string, unknown>>().notNull().default({}),
  log: jsonb("log").$type<{ at: string; agent: string; message: string }[]>().notNull().default([]),
  startedAt: timestamp("started_at", { withTimezone: true }).notNull().defaultNow(),
  finishedAt: timestamp("finished_at", { withTimezone: true }),
});

export const agentDecisions = pgTable(
  "agent_decisions",
  {
    id: id(),
    projectId: text("project_id").notNull().references(() => projects.id, { onDelete: "cascade" }),
    missionId: text("mission_id").references(() => missions.id, { onDelete: "set null" }),
    runId: text("run_id").references(() => agentRuns.id, { onDelete: "set null" }),
    number: integer("number").notNull(),
    agent: text("agent").notNull(), // operator | budget | strategist | ...
    kind: text("kind").notNull(),
    /** The Zod-validated structured action. */
    action: jsonb("action").$type<Record<string, unknown>>().notNull(),
    rationale: text("rationale").notNull(),
    inputs: jsonb("inputs").$type<Record<string, unknown>>().notNull().default({}),
    policyVerdict: text("policy_verdict"), // ALLOW | APPROVAL_REQUIRED | DENY | null for non-financial
    policyChecks: jsonb("policy_checks").$type<{ rule: string; passed: boolean; detail: string }[]>().notNull().default([]),
    status: text("status").notNull(), // proposed | executed | awaiting_approval | approved | rejected | denied | failed
    result: jsonb("result").$type<Record<string, unknown>>(),
    autonomous: boolean("autonomous").notNull().default(true),
    dataMode: dataMode("data_mode").notNull(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [uniqueIndex("decisions_project_number_uq").on(t.projectId, t.number)],
);

export const decisionReceipts = pgTable("decision_receipts", {
  id: id(),
  decisionId: text("decision_id").notNull().unique().references(() => agentDecisions.id, { onDelete: "cascade" }),
  projectId: text("project_id").notNull().references(() => projects.id, { onDelete: "cascade" }),
  body: jsonb("body").$type<Record<string, unknown>>().notNull(),
  /** sha256 of the canonical body — makes later tampering detectable. */
  digest: text("digest").notNull(),
  createdAt: createdAt(),
  finalizedAt: timestamp("finalized_at", { withTimezone: true }),
});

export const wallets = pgTable("wallets", {
  id: id(),
  projectId: text("project_id").notNull().unique().references(() => projects.id, { onDelete: "cascade" }),
  provider: text("provider").notNull(), // circle_dcw | local_testnet | unconfigured
  address: text("address"),
  circleWalletId: text("circle_wallet_id"),
  circleWalletSetId: text("circle_wallet_set_id"),
  blockchain: text("blockchain").notNull().default("CELO-TESTNET"),
  status: text("status").notNull(), // ACTIVE | NOT_CONFIGURED | PAUSED
  /** Founder kill switch: when true every spend is denied. */
  frozen: boolean("frozen").notNull().default(false),
  dataMode: dataMode("data_mode").notNull(),
  createdAt: createdAt(),
});

export const webhookEndpoints = pgTable("webhook_endpoints", {
  id: id(),
  projectId: text("project_id").notNull().references(() => projects.id, { onDelete: "cascade" }),
  urlHint: text("url_hint").notNull(),
  format: text("format").notNull(),
  events: jsonb("events").$type<string[]>().notNull(),
  sealed: text("sealed").notNull(),
  enabled: boolean("enabled").notNull().default(true),
  lastStatus: text("last_status"),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
}, (t) => [index("webhook_endpoints_project_idx").on(t.projectId)]);

export const webhookDeliveries = pgTable("webhook_deliveries", {
  id: id(),
  endpointId: text("endpoint_id").notNull().references(() => webhookEndpoints.id, { onDelete: "cascade" }),
  projectId: text("project_id").notNull().references(() => projects.id, { onDelete: "cascade" }),
  event: text("event").notNull(),
  eventKey: text("event_key").notNull(),
  payload: jsonb("payload").$type<Record<string, unknown>>().notNull(),
  status: text("status").notNull().default("pending"),
  attempts: integer("attempts").notNull().default(0),
  responseStatus: integer("response_status"),
  error: text("error"),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
}, (t) => [uniqueIndex("webhook_deliveries_endpoint_event_uq").on(t.endpointId, t.eventKey), index("webhook_deliveries_project_idx").on(t.projectId, t.createdAt)]);

export const vendors = pgTable("vendors", {
  id: id(),
  name: text("name").notNull().unique(),
  category: text("category"),
  website: text("website"),
  description: text("description"),
  source: text("source").notNull(), // circle_marketplace | growthos | manual
  createdAt: createdAt(),
});

export const services = pgTable("services", {
  id: id(),
  vendorId: text("vendor_id").notNull().references(() => vendors.id, { onDelete: "cascade" }),
  resourceUrl: text("resource_url").notNull().unique(),
  method: text("method").notNull().default("GET"),
  description: text("description").notNull(),
  category: text("category"),
  priceMicro: micro("price_micro"),
  network: text("network"),
  payTo: text("pay_to"),
  capabilities: jsonb("capabilities").$type<string[]>().notNull().default([]),
  inputSchema: jsonb("input_schema").$type<Record<string, unknown>>(),
  lastSeenAt: timestamp("last_seen_at", { withTimezone: true }).notNull().defaultNow(),
});

export const transactions = pgTable(
  "transactions",
  {
    id: id(),
    projectId: text("project_id").notNull().references(() => projects.id, { onDelete: "cascade" }),
    walletId: text("wallet_id").references(() => wallets.id, { onDelete: "set null" }),
    decisionId: text("decision_id").notNull().references(() => agentDecisions.id, { onDelete: "cascade" }),
    missionId: text("mission_id").references(() => missions.id, { onDelete: "set null" }),
    experimentId: text("experiment_id").references(() => experiments.id, { onDelete: "set null" }),
    kind: text("kind").notNull(), // x402_purchase | send | bridge | gateway_deposit
    rail: text("rail").notNull(), // gateway_x402 | app_kit_send | app_kit_bridge | gateway_deposit
    budgetCategory: text("budget_category").notNull(),
    amountMicro: micro("amount_micro").notNull(),
    token: text("token").notNull().default("USDC"),
    chain: text("chain").notNull(),
    destChain: text("dest_chain"),
    recipient: text("recipient"),
    /** Fixed when the payment is proposed, so an approval always covers the delivered currency. */
    payoutToken: text("payout_token"),
    state: text("state").notNull(),
    idempotencyKey: text("idempotency_key").notNull().unique(),
    txHash: text("tx_hash"),
    settlementId: text("settlement_id"),
    settlementStatus: text("settlement_status"),
    batchTxHash: text("batch_tx_hash"),
    explorerUrl: text("explorer_url"),
    error: text("error"),
    /** Read back from Celo after sending: verified (right amount to the right address) | mismatch | unverified. */
    chainCheck: text("chain_check"),
    chainCheckedAt: timestamp("chain_checked_at", { withTimezone: true }),
    dataMode: dataMode("data_mode").notNull(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index("tx_project_idx").on(t.projectId, t.createdAt)],
);

/** A Textile FX conversion and the delivery of its local stablecoin to one recipient. */
export const corridorPayouts = pgTable("corridor_payouts", {
  id: id(),
  transactionId: text("transaction_id").notNull().unique().references(() => transactions.id, { onDelete: "cascade" }),
  projectId: text("project_id").notNull().references(() => projects.id, { onDelete: "cascade" }),
  token: text("token").notNull(),
  tokenAddress: text("token_address").notNull(),
  rfqId: text("rfq_id").notNull(),
  takerPaysMicro: micro("taker_pays_micro").notNull(),
  /** Atomic local-token amounts can exceed a safe integer, so they stay strings. */
  buyAmount: text("buy_amount").notNull(),
  feeAmount: text("fee_amount").notNull(),
  rateRay: text("rate_ray").notNull(),
  swapTxHash: text("swap_tx_hash"),
  payoutTxHash: text("payout_tx_hash"),
  status: text("status").notNull(), // quoted | swapped | paid | failed
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

/**
 * An onchain session key granted from a customer's non-custodial Altana wallet. Only this limited
 * key reaches the server; the passkey that owns the wallet never leaves the customer's device.
 */
export const altanaSessions = pgTable(
  "altana_sessions",
  {
    id: id(),
    projectId: text("project_id").notNull().references(() => projects.id, { onDelete: "cascade" }),
    walletAddress: text("wallet_address").notNull(),
    publicKey: text("public_key").notNull(),
    sealedKey: text("sealed_key").notNull(),
    session: jsonb("session").$type<Record<string, unknown>>().notNull(),
    capMicro: micro("cap_micro").notNull(),
    period: text("period").notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    status: text("status").notNull(), // pending | active | revoked
    grantTxHash: text("grant_tx_hash"),
    revokeTxHash: text("revoke_tx_hash"),
    createdBy: text("created_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [uniqueIndex("altana_one_open_session").on(t.projectId).where(sql`${t.status} in ('pending', 'active')`)],
);

/** A batch of finalized records committed to GrowthLedger. Leaves are kept so anyone can be given a proof. */
export const protocolCheckpoints = pgTable(
  "protocol_checkpoints",
  {
    id: id(),
    projectId: text("project_id").notNull().references(() => projects.id, { onDelete: "cascade" }),
    number: integer("number").notNull(),
    root: text("root").notNull(),
    records: integer("records").notNull(),
    leaves: jsonb("leaves").$type<string[]>().notNull(),
    coveredUntil: timestamp("covered_until", { withTimezone: true }).notNull(),
    txHash: text("tx_hash").notNull(),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex("protocol_checkpoint_number_uq").on(t.projectId, t.number)],
);

export const transactionEvents = pgTable("transaction_events", {
  id: id(),
  transactionId: text("transaction_id").notNull().references(() => transactions.id, { onDelete: "cascade" }),
  fromState: text("from_state"),
  toState: text("to_state").notNull(),
  note: text("note"),
  at: timestamp("at", { withTimezone: true }).notNull().defaultNow(),
});

export const x402Purchases = pgTable("x402_purchases", {
  id: id(),
  transactionId: text("transaction_id").notNull().unique().references(() => transactions.id, { onDelete: "cascade" }),
  serviceId: text("service_id").references(() => services.id, { onDelete: "set null" }),
  resourceUrl: text("resource_url").notNull(),
  method: text("method").notNull(),
  priceMicro: micro("price_micro").notNull(),
  purpose: text("purpose").notNull(),
  payer: text("payer"),
  network: text("network"),
  httpStatus: integer("http_status"),
  responseDigest: text("response_digest"),
  responseExcerpt: jsonb("response_excerpt").$type<Record<string, unknown>>(),
  createdAt: createdAt(),
});

/**
 * Where the books and the chain disagree, kept in plain sight until a person resolves it (the
 * job an "Imbalance" account does in bookkeeping). Nothing here is ever rounded away or
 * auto-corrected: a USDC payment that matched no invoice, a payout whose on-chain transfer
 * differs from what was approved, or money that left an agent wallet without a record.
 */
export const ledgerExceptions = pgTable(
  "ledger_exceptions",
  {
    id: id(),
    scope: text("scope").notNull(), // billing | wallet
    projectId: text("project_id").references(() => projects.id, { onDelete: "cascade" }),
    kind: text("kind").notNull(), // unmatched_payment | payout_mismatch | payout_unverified | unrecorded_outflow
    /** What the exception is about (a transaction hash or a transaction id); one exception per kind and ref. */
    ref: text("ref").notNull(),
    txHash: text("tx_hash"),
    transactionId: text("transaction_id").references(() => transactions.id, { onDelete: "set null" }),
    amountMicro: micro("amount_micro"),
    counterparty: text("counterparty"),
    detail: text("detail").notNull(),
    status: text("status").notNull().default("open"), // open | resolved
    resolution: text("resolution"),
    resolvedBy: text("resolved_by"),
    resolvedAt: timestamp("resolved_at", { withTimezone: true }),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex("ledger_exceptions_kind_ref_uq").on(t.kind, t.ref), index("ledger_exceptions_status_idx").on(t.scope, t.status), index("ledger_exceptions_project_idx").on(t.projectId, t.status)],
);

/** How far a chain scan has read (e.g. transfers into the billing address), so each run continues where the last stopped. */
export const chainCursors = pgTable("chain_cursors", {
  key: text("key").primaryKey(),
  block: text("block").notNull(),
  updatedAt: updatedAt(),
});

export const approvals = pgTable(
  "approvals",
  {
    id: id(),
    projectId: text("project_id").notNull().references(() => projects.id, { onDelete: "cascade" }),
    decisionId: text("decision_id").notNull().unique().references(() => agentDecisions.id, { onDelete: "cascade" }),
    transactionId: text("transaction_id").references(() => transactions.id, { onDelete: "set null" }),
    title: text("title").notNull(),
    details: jsonb("details").$type<Record<string, unknown>>().notNull(),
    requestedMicro: micro("requested_micro").notNull(),
    approvedMicro: micro("approved_micro"),
    status: text("status").notNull().default("pending"), // pending | approved | rejected
    resolvedBy: text("resolved_by").references(() => users.id, { onDelete: "set null" }),
    resolvedAt: timestamp("resolved_at", { withTimezone: true }),
    note: text("note"),
    createdAt: createdAt(),
  },
  (t) => [index("approvals_project_status_idx").on(t.projectId, t.status)],
);

export const learnings = pgTable("learnings", {
  id: id(),
  projectId: text("project_id").notNull().references(() => projects.id, { onDelete: "cascade" }),
  missionId: text("mission_id").notNull().references(() => missions.id, { onDelete: "cascade" }),
  decisionId: text("decision_id").references(() => agentDecisions.id, { onDelete: "set null" }),
  findings: jsonb("findings").$type<Record<string, unknown>[]>().notNull(),
  reallocations: jsonb("reallocations").$type<Record<string, unknown>[]>().notNull(),
  dataMode: dataMode("data_mode").notNull(),
  createdAt: createdAt(),
});

export const dailyBriefs = pgTable(
  "daily_briefs",
  {
    id: id(),
    projectId: text("project_id").notNull().references(() => projects.id, { onDelete: "cascade" }),
    date: text("date").notNull(),
    content: jsonb("content").$type<Record<string, unknown>>().notNull(),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex("briefs_project_date_uq").on(t.projectId, t.date)],
);

export const auditLogs = pgTable(
  "audit_logs",
  {
    id: id(),
    projectId: text("project_id").references(() => projects.id, { onDelete: "cascade" }),
    actorType: text("actor_type").notNull(), // user | agent | system | webhook
    actorId: text("actor_id"),
    action: text("action").notNull(),
    target: text("target"),
    data: jsonb("data").$type<Record<string, unknown>>().notNull().default({}),
    at: timestamp("at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("audit_project_idx").on(t.projectId, t.at)],
);

/** A creator pilot reserves its complete reward pool as one mission experiment. */
export const creatorPrograms = pgTable("creator_programs", {
  id: id(), projectId: text("project_id").notNull().references(() => projects.id, { onDelete: "cascade" }),
  experimentId: text("experiment_id").notNull().unique().references(() => experiments.id, { onDelete: "cascade" }),
  topic: text("topic").notNull(), platform: text("platform").notNull(), brief: text("brief").notNull(),
  slots: integer("slots").notNull(), cashLimitMicro: micro("cash_limit_micro").notNull(),
  baseMicro: micro("base_micro").notNull(), qualityBonusMicro: micro("quality_bonus_micro").notNull(),
  outcomeBonusMicro: micro("outcome_bonus_micro").notNull(), outcomeCap: integer("outcome_cap").notNull(),
  /** Set only after Celo shows a campaign from this funder with these exact terms. */
  escrowCampaignId: text("escrow_campaign_id"), escrowOwner: text("escrow_owner"),
  /** invite: private creator invites (v1 escrow). open: anyone with the link (CampaignEscrow). */
  mode: text("mode").notNull().default("invite"), escrowContract: text("escrow_contract"), escrowVersion: text("escrow_version"),
  createdAt: createdAt(),
});
export const creatorParticipants = pgTable("creator_participants", {
  id: id(), programId: text("program_id").notNull().references(() => creatorPrograms.id, { onDelete: "cascade" }),
  kolId: text("kol_id").notNull().references(() => kols.id),
  campaignId: text("campaign_id").notNull().unique().references(() => campaigns.id),
  tokenHash: text("token_hash").notNull().unique(), challenge: text("challenge").notNull(),
  userId: text("user_id").references(() => users.id),
  status: text("status").notNull().default("invited"),
  payoutAddress: text("payout_address"), proofUrl: text("proof_url"),
  acceptedAt: timestamp("accepted_at", { withTimezone: true }),
  verifiedAt: timestamp("verified_at", { withTimezone: true }), verifiedBy: text("verified_by").references(() => users.id),
  createdAt: createdAt(),
}, t => [uniqueIndex("creator_participant_program_kol_uq").on(t.programId, t.kolId), uniqueIndex("creator_participant_program_user_uq").on(t.programId, t.userId)]);
export const creatorContributions = pgTable("creator_contributions", {
  id: id(), programId: text("program_id").notNull().references(() => creatorPrograms.id, { onDelete: "cascade" }),
  participantId: text("participant_id").notNull().unique().references(() => creatorParticipants.id),
  postUrl: text("post_url").notNull(), publishedAt: timestamp("published_at", { withTimezone: true }).notNull(),
  status: text("status").notNull().default("submitted"),
  review: jsonb("review").$type<Record<string, unknown>>(), score: integer("score"), rewardMicro: micro("reward_micro"),
  outcomeIds: jsonb("outcome_ids").$type<string[]>().notNull().default([]),
  reviewedAt: timestamp("reviewed_at", { withTimezone: true }), reviewedBy: text("reviewed_by").references(() => users.id),
  createdAt: createdAt(),
}, t => [uniqueIndex("creator_contribution_program_post_uq").on(t.programId, t.postUrl)]);

/**
 * How the Customer value view defines its cohorts, plus the gross-margin assumption it uses for
 * estimated gross profit and payback. No row = starting values (signup, 90 days, no margin).
 */
export const customerValueSettings = pgTable("customer_value_settings", {
  projectId: text("project_id").primaryKey().references(() => projects.id, { onDelete: "cascade" }),
  /** Conversion event that counts as "activated" (e.g. signup, sdk_install, booking). */
  activationEvent: text("activation_event").notNull(),
  /** A paying customer is "repeat" when a second purchase lands within this many days of the first. */
  repeatWindowDays: integer("repeat_window_days").notNull(),
  /** Optional assumption (1–100). Only used for estimates, never for recorded figures. */
  grossMarginPct: integer("gross_margin_pct"),
  updatedBy: text("updated_by").references(() => users.id, { onDelete: "set null" }),
  updatedAt: updatedAt(),
});

// ───────────────────────────── open reward campaigns ─────────────────────────────

/**
 * A campaign anyone with the link can join. The money sits in CampaignEscrow on Celo; GrowTendril
 * checks each claim and its agent queues the reward, and the owner can object during the hold.
 * Reuses creator_programs (mode 'open') and an experiment with budget 0, so mission budgets aren't counted twice.
 */
export const openCampaigns = pgTable("open_campaigns", {
  id: id(),
  projectId: text("project_id").notNull().references(() => projects.id, { onDelete: "cascade" }),
  programId: text("program_id").notNull().unique().references(() => creatorPrograms.id, { onDelete: "cascade" }),
  slug: text("slug").notNull().unique(),
  status: text("status").notNull().default("draft"), // draft | funding | live | ended | closed
  title: text("title").notNull(),
  task: text("task").notNull(),
  proofKind: text("proof_kind").notNull(), // x | bluesky | youtube | tiktok | link
  requiredText: text("required_text"),
  /** everyone: each approved person is paid. contest: an AI judge ranks the entries and the best ones win. */
  kind: text("kind").notNull().default("everyone"),
  criteria: text("criteria"),
  minScore: integer("min_score"),
  /** Contests: words every entry must include. */
  keywords: jsonb("keywords").$type<string[]>().notNull().default([]),
  durationDays: integer("duration_days").notNull(),
  /** Fixed when the owner first prepares funding; part of the terms hash. */
  endsAt: timestamp("ends_at", { withTimezone: true }),
  termsText: text("terms_text"),
  termsVersion: text("terms_version"),
  termsHash: text("terms_hash"),
  autoApprove: boolean("auto_approve").notNull().default(true),
  /** When new entries stopped: the end date, or earlier if the owner closed it. */
  entriesClosedAt: timestamp("entries_closed_at", { withTimezone: true }),
  /** Contests: when the ranking became final, and its fingerprint. */
  resultsAt: timestamp("results_at", { withTimezone: true }),
  resultsHash: text("results_hash"),
  /** Contests: close calls at the last winning place, compared two at a time. */
  duels: jsonb("duels").$type<Duel[]>().notNull().default([]),
  agentAddress: text("agent_address"),
  escrowContract: text("escrow_contract"),
  escrowSalt: text("escrow_salt"),
  escrowCampaignId: text("escrow_campaign_id"),
  ownerAddress: text("owner_address"),
  fundingTx: text("funding_tx"),
  fundingBlock: text("funding_block"),
  fundedAt: timestamp("funded_at", { withTimezone: true }),
  refundTx: text("refund_tx"),
  refundedAt: timestamp("refunded_at", { withTimezone: true }),
  createdBy: text("created_by").references(() => users.id, { onDelete: "set null" }),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
}, t => [index("open_campaigns_project_idx").on(t.projectId, t.status)]);

export const openParticipants = pgTable("open_participants", {
  id: id(),
  openCampaignId: text("open_campaign_id").notNull().references(() => openCampaigns.id, { onDelete: "cascade" }),
  userId: text("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  /** Their own tracked link (/r/[code]). */
  campaignId: text("campaign_id").notNull().unique().references(() => campaigns.id),
  /** GT-XXXXXX: shown in the post, proves it was made after joining. */
  code: text("code").notNull().unique(),
  payoutAddress: text("payout_address").notNull(),
  status: text("status").notNull().default("agreed"),
  joinedAt: timestamp("joined_at", { withTimezone: true }).notNull().defaultNow(),
  createdAt: createdAt(),
}, t => [uniqueIndex("open_participant_user_uq").on(t.openCampaignId, t.userId), uniqueIndex("open_participant_wallet_uq").on(t.openCampaignId, t.payoutAddress)]);

/** The plain-words agreement, signed with the payout wallet (also proves the person controls it). */
export const openAgreements = pgTable("open_agreements", {
  id: id(),
  openCampaignId: text("open_campaign_id").notNull().references(() => openCampaigns.id, { onDelete: "cascade" }),
  participantId: text("participant_id").notNull().unique().references(() => openParticipants.id, { onDelete: "cascade" }),
  userId: text("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  address: text("address").notNull(),
  termsHash: text("terms_hash").notNull(),
  termsVersion: text("terms_version").notNull(),
  message: text("message").notNull(),
  signature: text("signature").notNull(),
  signedAt: timestamp("signed_at", { withTimezone: true }).notNull(),
  createdAt: createdAt(),
});

export const openClaims = pgTable("open_claims", {
  id: id(),
  openCampaignId: text("open_campaign_id").notNull().references(() => openCampaigns.id, { onDelete: "cascade" }),
  participantId: text("participant_id").notNull().unique().references(() => openParticipants.id, { onDelete: "cascade" }),
  proofUrl: text("proof_url").notNull(),
  // checking | needs_owner | rejected | approved_waiting | queueing | approved_queued | objected | paid
  // contests also use: entered | not_selected
  status: text("status").notNull().default("checking"),
  checks: jsonb("checks").$type<{ key: string; result: "pass" | "fail" | "unsure"; detail: string }[]>().notNull().default([]),
  score: integer("score"),
  author: text("author"),
  proofTextHash: text("proof_text_hash"),
  /** Contests: the post's own words, kept so the ranking can be checked later. */
  proofText: text("proof_text"),
  judgement: jsonb("judgement").$type<Judgement>(),
  judgedAt: timestamp("judged_at", { withTimezone: true }),
  rank: integer("rank"),
  quality: integer("quality"),
  outcomes: integer("outcomes").notNull().default(0),
  amountMicro: micro("amount_micro"),
  /** keccak256 of a fixed string per participant, so a retried queue is idempotent onchain. */
  rewardId: text("reward_id").notNull().unique(),
  evidenceHash: text("evidence_hash"),
  decidedBy: text("decided_by"), // auto | user id
  decidedAt: timestamp("decided_at", { withTimezone: true }),
  rejectReason: text("reject_reason"),
  attempts: integer("attempts").notNull().default(1),
  queueTx: text("queue_tx"),
  queueError: text("queue_error"),
  queueFailures: integer("queue_failures").notNull().default(0),
  queuedAt: timestamp("queued_at", { withTimezone: true }),
  claimableAt: timestamp("claimable_at", { withTimezone: true }),
  objectionReason: text("objection_reason"),
  objectTx: text("object_tx"),
  objectedAt: timestamp("objected_at", { withTimezone: true }),
  payTx: text("pay_tx"),
  paidAt: timestamp("paid_at", { withTimezone: true }),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
}, t => [uniqueIndex("open_claim_proof_uq").on(t.openCampaignId, t.proofUrl), index("open_claims_status_idx").on(t.status)]);

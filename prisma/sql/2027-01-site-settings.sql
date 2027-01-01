-- Additive: admin-editable website settings. Safe to re-run. Do NOT use db push for this.
CREATE TABLE IF NOT EXISTS "site_settings" (
  "id" TEXT PRIMARY KEY,
  "data" JSONB NOT NULL,
  "updatedBy" TEXT,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);

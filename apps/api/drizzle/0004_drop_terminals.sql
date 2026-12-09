-- 2026-12-09: terminals dropped. A terminal was a label the operator picked, not tied to a
-- PC; anyone signs in from any browser, so each turus records only its user and site.
ALTER TABLE "turus_header" DROP CONSTRAINT "turus_header_terminal_id_terminals_id_fk";--> statement-breakpoint
DROP INDEX "turus_header_terminal_created_idx";--> statement-breakpoint
ALTER TABLE "turus_header" DROP COLUMN "terminal_id";--> statement-breakpoint
CREATE INDEX "turus_header_site_created_idx" ON "turus_header" USING btree ("site_id","created_at");--> statement-breakpoint
DROP TABLE "terminals";

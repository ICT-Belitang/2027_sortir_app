-- Custom migration: human-readable turus code TRS-YYYYMMDD-nnnn (ICT-8).
-- Requires PostgreSQL 18+ (uuidv7() is used by later migrations).
DO $$
BEGIN
  IF current_setting('server_version_num')::int < 180000 THEN
    RAISE EXCEPTION 'sortirapp needs PostgreSQL 18 or newer (found %)', current_setting('server_version');
  END IF;
END $$;
--> statement-breakpoint
-- One row per calendar day (Asia/Jakarta). The row lock serialises concurrent saves on the
-- same day until commit, so numbers have no gaps from rolled-back inserts.
CREATE TABLE "turus_code_counter" (
  "code_date" date PRIMARY KEY,
  "last_no" integer NOT NULL CHECK ("last_no" > 0)
);
--> statement-breakpoint
CREATE FUNCTION next_turus_code() RETURNS text
LANGUAGE plpgsql VOLATILE AS $$
DECLARE
  d date := (now() AT TIME ZONE 'Asia/Jakarta')::date;
  n integer;
BEGIN
  INSERT INTO turus_code_counter AS c (code_date, last_no)
  VALUES (d, 1)
  ON CONFLICT (code_date) DO UPDATE SET last_no = c.last_no + 1
  RETURNING c.last_no INTO n;

  -- 4 digits normally; grows past 9999 instead of truncating.
  RETURN 'TRS-' || to_char(d, 'YYYYMMDD') || '-' ||
         CASE WHEN n < 10000 THEN lpad(n::text, 4, '0') ELSE n::text END;
END
$$;

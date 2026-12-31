-- A playlist video whose alert and download are not settled yet. Existing rows start settled,
-- so nothing already in a playlist is downloaded again.
-- AlterTable
ALTER TABLE "CreatorPlaylistVideo" ADD COLUMN     "pending" BOOLEAN NOT NULL DEFAULT false;

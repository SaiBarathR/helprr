-- Two personal settings for the Twitch and YouTube "new video" counts. Both start on.
-- AlterTable
ALTER TABLE "UserSettings" ADD COLUMN     "downloadedCountsAsSeen" BOOLEAN NOT NULL DEFAULT true,
ADD COLUMN     "showNewVideoCounts" BOOLEAN NOT NULL DEFAULT true;

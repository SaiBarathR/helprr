export interface JellyfinAuthResponse {
  User: {
    Name: string;
    Id: string;
    ServerId: string;
  };
  AccessToken: string;
  ServerId: string;
}

export interface JellyfinAuthKey {
  AccessToken?: string | null;
  UserId?: string;
}

export interface JellyfinSystemInfo {
  ServerName: string;
  Version: string;
  Id: string;
  OperatingSystem?: string;
  HasPendingRestart?: boolean;
  HasUpdateAvailable?: boolean;
}

export interface JellyfinLibrary {
  Id: string;
  Name: string;
  CollectionType?: string;
  ImageTags?: Record<string, string>;
  ChildCount?: number;
}

// Shape from GET /Library/VirtualFolders (admin endpoint). We only model the
// fields the Insights libraries section needs.
export interface JellyfinVirtualFolder {
  Name: string;
  Locations: string[];
  CollectionType?: string;
  ItemId: string;
  PrimaryImageItemId?: string;
  RefreshStatus?: string;
  LibraryOptions?: { Enabled?: boolean };
}

export interface JellyfinLibraryMetric {
  label: string;
  value: number;
}

export interface JellyfinLibrarySummary {
  id: string;
  name: string;
  /** CollectionType: movies | tvshows | music | boxsets | homevideos | … */
  type: string;
  paths: string[];
  enabled: boolean;
  /** Recursive count of leaf media files — the cross-library comparable "size". Null when Jellyfin didn't give it. */
  itemCount: number | null;
  /** Type-specific breakdown for display (e.g. Series + Episodes). Empty when a count is missing. */
  metrics: JellyfinLibraryMetric[];
}

export interface JellyfinLibrariesResponse {
  libraries: JellyfinLibrarySummary[];
  totalItems: number;
}

export interface JellyfinUserData {
  PlaybackPositionTicks: number;
  PlayCount: number;
  IsFavorite: boolean;
  Played: boolean;
  PlayedPercentage?: number | null;
  /** Unwatched leaf episodes — only present on Series/Season items (PlayedPercentage is null there). */
  UnplayedItemCount?: number;
  /** ISO timestamp of the most recent play, when Jellyfin has one. */
  LastPlayedDate?: string;
}

export interface JellyfinMediaStream {
  Index?: number;
  Codec?: string;
  BitRate?: number;
  Width?: number;
  Height?: number;
  AverageFrameRate?: number;
  RealFrameRate?: number;
  ReferenceFrameRate?: number;
  Type: 'Video' | 'Audio' | 'Subtitle' | 'EmbeddedImage' | 'Data';
  ChannelLayout?: string;
  Channels?: number;
  Language?: string;
  DisplayLanguage?: string;
  DisplayTitle?: string;
  Title?: string;
  IsDefault?: boolean;
  IsForced?: boolean;
  IsHearingImpaired?: boolean;
  IsExternal?: boolean;
  IsTextSubtitleStream?: boolean;
  SupportsExternalStream?: boolean;
  DeliveryMethod?: 'Encode' | 'Embed' | 'External' | 'Hls';
  DeliveryUrl?: string;
  Profile?: string;
  VideoRange?: string;
  VideoRangeType?: string;
  BitDepth?: number;
  AudioSpatialFormat?: string;
  SampleRate?: number;
  Level?: number;
  AspectRatio?: string;
  Path?: string;
}

export interface JellyfinItem {
  Id: string;
  Name: string;
  Type: string;
  ProviderIds?: Record<string, string>;
  Overview?: string;
  SeriesName?: string;
  SeriesId?: string;
  SeasonName?: string;
  ProductionYear?: number;
  CommunityRating?: number;
  RunTimeTicks?: number;
  Genres?: string[];
  Tags?: string[];
  ImageTags?: Record<string, string>;
  BackdropImageTags?: string[];
  UserData?: JellyfinUserData;
  DateCreated?: string;
  PremiereDate?: string;
  StartDate?: string;
  ParentIndexNumber?: number;
  IndexNumber?: number;
  MediaType?: string;
  MediaStreams?: JellyfinMediaStream[];
  Container?: string;
  /** Total leaf episode count on a Series (with Fields=RecursiveItemCount) — the denominator for watched-progress. */
  RecursiveItemCount?: number;
  ChildCount?: number;
  ParentId?: string;
  SeasonId?: string;
  SeriesThumbImageTag?: string;
  ParentThumbImageTag?: string;
  ParentBackdropImageTags?: string[];
  /** The nearest ancestor that has a backdrop; absent when none does. */
  ParentBackdropItemId?: string;
  CollectionType?: string;
  OfficialRating?: string;
  CriticRating?: number;
  Status?: string;
  EndDate?: string;
  Taglines?: string[];
  Studios?: Array<{ Name?: string; Id?: string }>;
  People?: JellyfinPerson[];
  Chapters?: JellyfinChapter[];
  /** Tilesets by media source id, then by width (as Jellyfin returns them). */
  Trickplay?: Record<string, Record<string, JellyfinTrickplayInfo>>;
  MediaSources?: JellyfinMediaSource[];
  /** Where the file lives on the server. Sent by Jellyfin, never to the browser. */
  Path?: string;
  PrimaryImageAspectRatio?: number;
  AlbumArtist?: string;
  Album?: string;
  Artists?: string[];
  NormalizationGain?: number;
  SpecialFeatureCount?: number;
  LocalTrailerCount?: number;
  Width?: number;
  Height?: number;
  CanDownload?: boolean;
  RemoteTrailers?: Array<{ Url?: string; Name?: string }>;
  ProductionLocations?: string[];
  OriginalTitle?: string;
  SortName?: string;
  IsFolder?: boolean;
  LockedFields?: string[];
  ImageBlurHashes?: Record<string, Record<string, string>>;
  ChannelId?: string;
  ChannelName?: string;
  CurrentProgram?: {
    Name?: string;
    Overview?: string;
    StartDate?: string;
    EndDate?: string;
    ChannelId?: string;
    ChannelName?: string;
  };
}

export interface JellyfinPerson {
  Name?: string;
  Id?: string;
  Role?: string;
  Type?: string;
  PrimaryImageTag?: string;
}

export interface JellyfinChapter {
  StartPositionTicks: number;
  Name?: string;
  ImageTag?: string;
  ImageDateModified?: string;
  /** Where an extracted chapter image lives on the server. Never sent to the browser. */
  ImagePath?: string;
}

export interface JellyfinTrickplayInfo {
  Width?: number;
  Height?: number;
  TileWidth?: number;
  TileHeight?: number;
  ThumbnailCount?: number;
  Interval?: number;
  Bandwidth?: number;
}

export interface JellyfinMediaAttachment {
  Codec?: string;
  CodecTag?: string;
  MimeType?: string;
  FileName?: string;
  Index?: number;
  DeliveryUrl?: string;
}

export interface JellyfinMediaSource {
  Id: string;
  ETag?: string;
  Path?: string;
  Protocol?: string;
  Container?: string;
  Bitrate?: number;
  RunTimeTicks?: number;
  DefaultAudioStreamIndex?: number | null;
  DefaultSubtitleStreamIndex?: number | null;
  DefaultSecondarySubtitleStreamIndex?: number | null;
  SupportsDirectPlay?: boolean;
  SupportsDirectStream?: boolean;
  SupportsTranscoding?: boolean;
  TranscodingUrl?: string;
  TranscodingSubProtocol?: string;
  TranscodingContainer?: string;
  DirectStreamUrl?: string;
  EncoderPath?: string;
  EncoderProtocol?: string;
  IsRemote?: boolean;
  RequiresOpening?: boolean;
  /** A broadcast with no end, such as a tuned Live TV channel. */
  IsInfiniteStream?: boolean;
  LiveStreamId?: string;
  OpenToken?: string;
  MediaStreams?: JellyfinMediaStream[];
  MediaAttachments?: JellyfinMediaAttachment[];
  Formats?: string[];
  BitrateAnalysis?: unknown;
  Size?: number;
  Name?: string;
  VideoType?: string;
  Timestamp?: string;
  Video3DFormat?: string;
}

export interface JellyfinItemsResponse {
  Items: JellyfinItem[];
  TotalRecordCount: number;
  StartIndex: number;
}

export interface JellyfinPlayState {
  PositionTicks: number;
  CanSeek: boolean;
  IsPaused: boolean;
  IsMuted: boolean;
  PlayMethod?: string;
}

export interface JellyfinTranscodingInfo {
  AudioCodec?: string;
  VideoCodec?: string;
  Container?: string;
  HardwareAccelerationType?: string;
  IsVideoDirect: boolean;
  IsAudioDirect: boolean;
  TranscodeReasons?: string[];
  Bitrate?: number;
  Width?: number;
  Height?: number;
  AudioChannels?: number;
  Framerate?: number;
}

export interface JellyfinSession {
  Id: string;
  UserName: string;
  UserId?: string;
  Client: string;
  DeviceName: string;
  DeviceId?: string;
  ApplicationVersion?: string;
  NowPlayingItem?: JellyfinItem;
  PlayState?: JellyfinPlayState;
  TranscodingInfo?: JellyfinTranscodingInfo;
  LastActivityDate?: string;
}

export interface JellyfinItemCounts {
  MovieCount: number;
  SeriesCount: number;
  EpisodeCount: number;
  ArtistCount?: number;
  AlbumCount?: number;
  SongCount?: number;
  BookCount?: number;
}

export interface JellyfinSearchHint {
  Id: string;
  Name: string;
  Type: string;
  ProductionYear?: number;
  PrimaryImageTag?: string;
  SeriesName?: string;
}

export interface JellyfinSearchResult {
  SearchHints: JellyfinSearchHint[];
  TotalRecordCount: number;
}

export interface JellyfinActivityEntry {
  Id: number;
  Name: string;
  Overview?: string;
  Type: string;
  Date: string;
  UserId?: string;
  Severity?: string;
  ItemId?: string;
}

export interface JellyfinActivityResponse {
  Items: JellyfinActivityEntry[];
  TotalRecordCount: number;
}

export interface JellyfinDevice {
  Id: string; // device DB id (used for DELETE /Devices?id=)
  Name: string;
  CustomName?: string;
  AppName?: string;
  AppVersion?: string;
  LastUserName?: string;
  LastUserId?: string;
  DateLastActivity?: string;
}

export interface JellyfinDevicesResponse {
  Items: JellyfinDevice[];
  TotalRecordCount: number;
}

// Native Jellyfin API types
export interface JellyfinUser {
  Id: string;
  Name: string;
  PrimaryImageTag?: string;
  LastLoginDate?: string;
  LastActivityDate?: string;
  Policy?: { IsAdministrator?: boolean; IsHidden?: boolean; IsDisabled?: boolean; EnableAllFolders?: boolean; EnabledFolders?: string[]; EnableLiveTvAccess?: boolean; RemoteClientBitrateLimit?: number };
}

export interface JellyfinTaskTrigger {
  Type: 'IntervalTrigger' | 'DailyTrigger' | 'WeeklyTrigger' | 'StartupTrigger';
  IntervalTicks?: number;
  TimeOfDayTicks?: number;
  MaxRuntimeTicks?: number;
  DayOfWeek?: string;
}

export interface JellyfinTaskExecutionResult {
  StartTimeUtc?: string;
  EndTimeUtc?: string;
  Status?: string;
  Name?: string;
  Key?: string;
  Id?: string;
}

export interface JellyfinScheduledTask {
  Id: string;
  Name: string;
  Description?: string;
  Category?: string;
  State: 'Idle' | 'Running' | 'Cancelling';
  CurrentProgressPercentage?: number;
  LastExecutionResult?: JellyfinTaskExecutionResult;
  Triggers?: JellyfinTaskTrigger[];
  Key?: string;
  IsHidden?: boolean;
}

// Playback Reporting Plugin types
export interface PlaybackUserActivity {
  user_id: string;
  user_name: string;
  has_image: boolean;
  latest_date: string;
  last_seen: string;
  item_name: string;
  client_name: string;
  total_count: number;
  total_time: number;
  total_play_time: string;
}

export interface PlayActivityUser {
  user_id: string;
  user_name: string;
  user_usage: Record<string, number>;
}

export interface PlaybackActivityItem {
  Time: string;
  Id: string;
  Name: string;
  Type: string;
  Client: string;
  Method: string;
  Device: string;
  Duration: number;
  RowId: number;
}

export interface PlaybackBreakdownEntry {
  label: string;
  count: number;
  time: number;
}

export interface PlaybackDailyData {
  [date: string]: number;
}

/** Row from submit_custom_query against PlaybackActivity table */
export interface CustomHistoryItem {
  RowId: number;
  DateCreated: string;
  UserId: string;
  ItemId: string;
  ItemType: string;
  ItemName: string;
  PlaybackMethod: string;
  ClientName: string;
  DeviceName: string;
  PlayDuration: number;
}

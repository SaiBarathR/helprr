import { NextRequest, NextResponse } from 'next/server';
import { getJellyfinClientForUser, JellyfinNotLinkedError } from '@/lib/service-helpers';
import { requireUserCapability } from '@/lib/auth';
import { withApiLogging } from '@/lib/api-logger';
import { upstreamErrorResponse } from '@/lib/api-error';
import { withoutLiveTvItems } from '@/lib/jellyfin-playback/item-access';
import type { CatalogItemsResponse } from '@/types/jellyfin-streaming';

const SORT_FIELDS = new Set([
  // The list's own order, which only a playlist has.
  'Default',
  'SortName',
  'DateCreated',
  'PremiereDate',
  'ProductionYear',
  'CommunityRating',
  'CriticRating',
  'Runtime',
  'DatePlayed',
  'PlayCount',
  'Random',
  'ParentIndexNumber',
  'IndexNumber',
  'Album',
  'AlbumArtist',
  'Artist',
  'StartDate',
]);

function clampInt(raw: string | null, fallback: number, min: number, max: number): number {
  const parsed = raw ? Number(raw) : Number.NaN;
  if (!Number.isFinite(parsed)) return fallback;
  return Math.max(min, Math.min(Math.floor(parsed), max));
}

async function getHandler(request: NextRequest): Promise<NextResponse> {
  const auth = await requireUserCapability('jellyfin.view');
  if (!auth.ok) return auth.response;

  try {
    const { searchParams } = new URL(request.url);
    const parentId = searchParams.get('parentId') ?? undefined;
    const includeItemTypes = searchParams.get('includeItemTypes') ?? undefined;
    const filters = searchParams.get('filters') ?? undefined;
    const searchTerm = searchParams.get('searchTerm') ?? undefined;
    const genres = searchParams.get('genres') ?? undefined;
    const years = searchParams.get('years') ?? undefined;
    const officialRatings = searchParams.get('officialRatings') ?? undefined;
    const recursive = searchParams.get('recursive') !== 'false';
    const startIndex = clampInt(searchParams.get('startIndex'), 0, 0, 100_000);
    // 500: the player's queue holds that many episodes of a show.
    const limit = clampInt(searchParams.get('limit'), 50, 1, 500);
    const sortByRaw = searchParams.get('sortBy') ?? 'SortName';
    const sortBy = sortByRaw
      .split(',')
      .map((field) => field.trim())
      .filter((field) => SORT_FIELDS.has(field))
      .join(',') || 'SortName';
    const sortOrder = searchParams.get('sortOrder') === 'Descending' ? 'Descending' : 'Ascending';
    const artistIds = searchParams.get('artistIds') ?? undefined;
    const personIds = searchParams.get('personIds') ?? undefined;
    const genreIds = searchParams.get('genreIds') ?? undefined;
    const studioIds = searchParams.get('studioIds') ?? undefined;
    const ids = searchParams.get('ids') ?? undefined;
    const mediaTypes = searchParams.get('mediaTypes') ?? undefined;
    const tags = searchParams.get('tags') ?? undefined;
    const artistType = searchParams.get('artistType') ?? undefined;
    // Single letter (or '#') drives the A–Z jump rail in the library grid.
    const nameStartsWith = searchParams.get('nameStartsWith') ?? undefined;

    const client = (await getJellyfinClientForUser(auth.user)).withReadSignal(request.signal);
    const data = await client.getCatalogItems({
      StartIndex: startIndex,
      Limit: limit,
      Recursive: recursive,
      SortBy: sortBy,
      SortOrder: sortOrder,
      EnableUserData: true,
      ...(parentId ? { ParentId: parentId } : {}),
      ...(searchParams.get('collapseBoxSetItems') === 'false' ? { CollapseBoxSetItems: false } : {}),
      ...(includeItemTypes ? { IncludeItemTypes: includeItemTypes } : {}),
      ...(filters ? { Filters: filters } : {}),
      ...(searchTerm ? { SearchTerm: searchTerm } : {}),
      ...(genres ? { Genres: genres } : {}),
      ...(years ? { Years: years } : {}),
      ...(officialRatings ? { OfficialRatings: officialRatings } : {}),
      ...(artistIds ? { ArtistIds: artistIds } : {}),
      ...(personIds ? { PersonIds: personIds } : {}),
      ...(genreIds ? { GenreIds: genreIds } : {}),
      ...(studioIds ? { StudioIds: studioIds } : {}),
      ...(ids ? { Ids: ids } : {}),
      ...(mediaTypes ? { MediaTypes: mediaTypes } : {}),
      ...(tags ? { Tags: tags } : {}),
      ...(artistType ? { ArtistType: artistType } : {}),
      ...(nameStartsWith ? { NameStartsWith: nameStartsWith } : {}),
    });

    // The admin-key read returns Live TV items to any account (an explicit
    // `ids` included), so an account without Live TV loses them here.
    const all = data.Items ?? [];
    const items = await withoutLiveTvItems(auth.user, all);
    const payload: CatalogItemsResponse = {
      linked: true,
      items,
      total: Math.max(0, (data.TotalRecordCount ?? 0) - (all.length - items.length)),
      startIndex: data.StartIndex ?? startIndex,
    };
    return NextResponse.json(payload);
  } catch (error) {
    if (error instanceof JellyfinNotLinkedError) {
      return NextResponse.json({ linked: false, items: [], total: 0, startIndex: 0 } satisfies CatalogItemsResponse);
    }
    return upstreamErrorResponse(error, 'Failed to list Jellyfin items');
  }
}

export const GET = withApiLogging(getHandler, 'api/jellyfin/catalog/items');

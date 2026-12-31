import type { CreatorPlatform } from './platform';

const FILES_PER_REQUEST = 100;

export interface DeleteOutcome {
  queued: number;
  /** Left alone, because a job is on the file. */
  busy: number;
  failed: number;
}

/** Asks for every file to be deleted, a hundred at a time. Counts what happened rather than throwing. */
export async function deleteFiles(platform: CreatorPlatform, fileIds: string[]): Promise<DeleteOutcome> {
  const outcome: DeleteOutcome = { queued: 0, busy: 0, failed: 0 };
  for (let start = 0; start < fileIds.length; start += FILES_PER_REQUEST) {
    const ids = fileIds.slice(start, start + FILES_PER_REQUEST);
    try {
      const res = await fetch(`${platform.api}/files/delete`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ fileIds: ids }),
      });
      if (!res.ok) throw new Error('refused');
      const result = (await res.json()) as { queued: string[]; busy: string[]; failed: string[] };
      outcome.queued += result.queued.length;
      outcome.busy += result.busy.length;
      outcome.failed += result.failed.length;
    } catch {
      outcome.failed += ids.length;
    }
  }
  return outcome;
}

/** Whether every file is still there, so there is something to try again. */
export const nothingDeleted = ({ queued }: DeleteOutcome) => queued === 0;

export function deleteMessage({ queued, busy, failed }: DeleteOutcome): { ok: boolean; text: string } {
  if (busy === 0 && failed === 0) return { ok: true, text: queued === 1 ? 'Deleting the video' : `Deleting ${queued} videos` };
  return {
    ok: false,
    text: [
      queued > 0 && `Deleting ${queued}`,
      busy > 0 && `${busy} skipped, as a job is on ${busy === 1 ? 'it' : 'them'}`,
      failed > 0 && `${failed} could not be deleted`,
    ].filter(Boolean).join('. '),
  };
}

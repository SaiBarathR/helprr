// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { delayCues } from '@/components/jellyfin-streaming/playback-provider';

const track = (cues: Array<{ startTime: number; endTime: number }> | null) => ({ cues }) as unknown as TextTrack;

describe('the subtitle delay on a text track', () => {
  it('moves every cue later, and back again', () => {
    const cues = [{ startTime: 20, endTime: 22 }, { startTime: 30, endTime: 31 }];
    const shown = track(cues);
    delayCues(shown, 2);
    expect(cues).toEqual([{ startTime: 22, endTime: 24 }, { startTime: 32, endTime: 33 }]);
    delayCues(shown, 2);
    expect(cues[0].startTime).toBe(22);
    delayCues(shown, -1);
    expect(cues[0]).toEqual({ startTime: 19, endTime: 21 });
    delayCues(shown, 0);
    expect(cues[1]).toEqual({ startTime: 30, endTime: 31 });
  });

  it('waits for cues that have not loaded', () => {
    const shown = track(null);
    delayCues(shown, 2);
    const cues = [{ startTime: 20, endTime: 22 }];
    Object.assign(shown, { cues });
    delayCues(shown, 2);
    expect(cues[0].startTime).toBe(22);
  });
});

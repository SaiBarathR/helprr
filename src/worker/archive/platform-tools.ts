import { activeVersion, ensureTools, KNOWN_GOOD, type ToolName } from './tools';

const RETRY_MS = 30 * 60_000;
type Pins = Partial<Record<ToolName, string>>;

/**
 * The tools of one platform, apart from the other's, because a bad release, a mistyped pin or an
 * unreachable GitHub must never stop the worker or the other platform. A version that cannot be
 * installed leaves the one in place at work, and is tried again later.
 */
export class PlatformTools {
  /** Being swapped, so nothing new of this platform may start. */
  busy = false;
  /** The versions that should be installed and could not be, until a later try works. */
  failed: Pins = {};
  private applied: string | null = null;
  private triedAt = 0;
  private pauseToClear = false;

  constructor(
    readonly tools: ToolName[],
    private readonly clearPause: () => Promise<unknown>,
    private readonly onError: (message: string, details: Record<string, unknown>) => void,
  ) {}

  private key(pins: Pins): string {
    return JSON.stringify(this.tools.map((tool) => pins[tool] ?? null));
  }

  pinMoved(pins: Pins): boolean {
    return this.applied !== null && this.key(pins) !== this.applied;
  }

  /**
   * A new pin is tried once and a failure every half hour, not on every tick: GitHub allows
   * 60 lookups an hour, shared by both platforms.
   */
  due(pins: Pins): boolean {
    if (this.pinMoved(pins)) return true;
    return Object.keys(this.failed).length > 0 ? Date.now() - this.triedAt > RETRY_MS : this.pauseToClear;
  }

  /** Never rejects. Each tool on its own, so one that fails does not keep the next from being installed. */
  async ensure(pins: Pins): Promise<void> {
    const pinMoved = this.pinMoved(pins);
    this.applied = this.key(pins);
    this.triedAt = Date.now();
    const failed: Pins = {};
    let moved = false;
    for (const tool of this.tools) {
      try {
        if (await ensureTools(pins, [tool])) moved = true;
      } catch (error) {
        const version = pins[tool] ?? KNOWN_GOOD[tool];
        failed[tool] = version;
        this.onError('A tool could not be installed', { tool, version, error: String(error).slice(0, 300) });
      }
    }
    this.failed = failed;
    // A pause ends on new tools, also when a start or a new image brought them. A new pin can be
    // the cure for a pause, so the tools get another go.
    if (Object.keys(failed).length > 0) return;
    if (moved || pinMoved) this.pauseToClear = true;
    if (!this.pauseToClear) return;
    try {
      await this.clearPause();
      this.pauseToClear = false;
    } catch (error) {
      // The database is away. The next check tries again.
      this.onError('Could not end the pause', { error: String(error).slice(0, 300) });
    }
  }

  /** Whether every tool has some version to work with. */
  async usable(): Promise<boolean> {
    return (await Promise.all(this.tools.map(activeVersion))).every((version) => version !== null);
  }
}

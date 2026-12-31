'use client';

import { useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ApiError, jsonFetcher } from '@/lib/query-fetch';
import { toastSaveError } from '@/lib/toast-save-error';
import { ChevronLeft, Plus, Trash2, Loader2, Zap } from 'lucide-react';
import { toast } from 'sonner';
import { GroupedSection } from '@/components/settings/grouped-section';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { useLeaveConfirm, useUnsavedChangesGuard } from '@/lib/hooks/use-unsaved-changes-guard';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Button } from '@/components/ui/button';
import { FloatingActionBar } from '@/components/ui/floating-action-bar';
import { Switch } from '@/components/ui/switch';
import { TimePicker } from '@/components/ui/time-picker';
import { Badge } from '@/components/ui/badge';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import type { BandwidthRule, BandwidthTarget } from '@/lib/bandwidth-scheduler/types';
import { MAX_KBPS } from '@/lib/bandwidth-scheduler/types';

interface ScheduleResponse {
  schedule: { rules: BandwidthRule[] };
  timeZone: string;
  activeRuleId: string | null;
}

const DAY_LABELS = ['S', 'M', 'T', 'W', 'T', 'F', 'S'];
const DAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

const TARGET_OPTIONS: Array<{ value: BandwidthTarget; label: string; hint: string }> = [
  { value: 'global', label: 'Global limits', hint: 'Waits while alternative speed limits are on.' },
  {
    value: 'active',
    label: 'Whichever mode is active',
    hint: 'Sets the alternative limits while they are on, then puts yours back.',
  },
];

// crypto.randomUUID() only exists in secure contexts. On a plain-http install
// it would throw and Add rule would do nothing; the id only has to be unique.
function newRuleId(): string {
  return typeof crypto.randomUUID === 'function'
    ? crypto.randomUUID()
    : `rule_${Date.now().toString(36)}_${Math.random().toString(36).slice(2)}`;
}

function newRule(): BandwidthRule {
  return {
    id: newRuleId(),
    name: 'Off-peak throttle',
    enabled: true,
    daysOfWeek: [1, 2, 3, 4, 5],
    startHour: 8,
    startMinute: 0,
    endHour: 23,
    endMinute: 0,
    downloadLimitKbps: 5000,
    uploadLimitKbps: 1000,
    target: 'global',
  };
}

function fmtTime(h: number, m: number): string {
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:00`;
}

function parseTime(value: string): { hour: number; minute: number } {
  const [h, m] = value.split(':');
  return {
    hour: Math.min(23, Math.max(0, Number(h) || 0)),
    minute: Math.min(59, Math.max(0, Number(m) || 0)),
  };
}

function clampKbps(value: string | number): number {
  const n = typeof value === 'string' ? parseInt(value, 10) : value;
  if (!Number.isFinite(n) || n < 0) return 0;
  return Math.min(MAX_KBPS, Math.floor(n));
}

function formatKbps(kbps: number): string {
  if (kbps === 0) return 'Unlimited';
  if (kbps >= 1000) return `${(kbps / 1000).toFixed(kbps % 1000 === 0 ? 0 : 1)} MB/s`;
  return `${kbps} KB/s`;
}

function formatWindow(rule: BandwidthRule): string {
  const startMin = rule.startHour * 60 + rule.startMinute;
  const endMin = rule.endHour * 60 + rule.endMinute;
  const start = `${String(rule.startHour).padStart(2, '0')}:${String(rule.startMinute).padStart(2, '0')}`;
  const end = `${String(rule.endHour).padStart(2, '0')}:${String(rule.endMinute).padStart(2, '0')}`;
  if (endMin === startMin) return 'All day';
  return endMin < startMin ? `${start} → ${end} (next day)` : `${start} → ${end}`;
}

const SCHEDULE_KEY = ['qbittorrent', 'bandwidth-schedule'] as const;

export default function DownloadsSettingsPage() {
  const queryClient = useQueryClient();
  const [rules, setRules] = useState<BandwidthRule[]>([]);
  const [timeZone, setTimeZone] = useState<string>('UTC');
  const [activeRuleId, setActiveRuleId] = useState<string | null>(null);
  // Last loaded/saved rules — dirty is derived by comparison, so reverting an
  // edit back to its original value counts as clean again.
  const [baseline, setBaseline] = useState<BandwidthRule[]>([]);

  const scheduleQuery = useQuery({
    queryKey: SCHEDULE_KEY,
    queryFn: jsonFetcher<ScheduleResponse>('/api/qbittorrent/bandwidth-schedule'),
  });
  const loading = scheduleQuery.isLoading;

  const dirty = useMemo(
    () => JSON.stringify(rules) !== JSON.stringify(baseline),
    [rules, baseline],
  );

  function show(data: ScheduleResponse) {
    setSeededFrom(data);
    setRules(data.schedule.rules);
    setBaseline(data.schedule.rules);
    setTimeZone(data.timeZone);
    setActiveRuleId(data.activeRuleId);
  }

  // Follow the loaded schedule, but never over unsaved edits: they stay, with
  // the baseline they started from. Guarded during render (React's "adjusting
  // state when props change" pattern).
  const [seededFrom, setSeededFrom] = useState<ScheduleResponse | null>(null);
  if (!dirty && scheduleQuery.data && scheduleQuery.data !== seededFrom) show(scheduleQuery.data);

  useUnsavedChangesGuard(dirty);
  const leave = useLeaveConfirm(dirty, '/settings');

  const saveMutation = useMutation({
    mutationFn: async (rulesToSave: BandwidthRule[]) => {
      // A read still on its way would bring back what was there before this save.
      await queryClient.cancelQueries({ queryKey: SCHEDULE_KEY });
      const res = await fetch('/api/qbittorrent/bandwidth-schedule', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ rules: rulesToSave, loaded: baseline }),
      });
      const payload = (await res.json().catch(() => null)) as ScheduleResponse | { error?: string } | null;
      if (!res.ok || !payload || !('schedule' in payload)) {
        const message = (payload && 'error' in payload && payload.error) || 'Failed to save schedule';
        // ApiError so a 401 carries its status to the global MutationCache handler.
        throw new ApiError(res.status, message);
      }
      return payload;
    },
    onSuccess: (payload) => {
      show(queryClient.setQueryData<ScheduleResponse>(SCHEDULE_KEY, payload) ?? payload);
      toast.success('Schedule saved');
    },
    onError: (err) => {
      // 401 is handled globally (redirect to /login); only toast other failures.
      if (err instanceof ApiError && err.status === 401) return;
      toastSaveError(
        err instanceof ApiError ? err.status : 0,
        err instanceof Error ? err.message : 'Failed to save schedule',
        () => void scheduleQuery.refetch().then(({ data, isSuccess }) => { if (isSuccess) show(data); }),
      );
    },
  });
  const saving = saveMutation.isPending;

  const activeRule = useMemo(
    () => rules.find((r) => r.id === activeRuleId) ?? null,
    [rules, activeRuleId],
  );

  function save() {
    // Phone keyboards leave a space after a suggested word; the server refuses it.
    const trimmed = rules.map((r) => ({ ...r, name: r.name.trim() }));
    if (trimmed.some((r) => !r.name)) {
      toast.error('Give every rule a name');
      return;
    }
    saveMutation.mutate(trimmed);
  }

  function patchRule(id: string, patch: Partial<BandwidthRule>) {
    setRules((prev) => prev.map((r) => (r.id === id ? { ...r, ...patch } : r)));
  }

  function addRule() {
    setRules((prev) => [...prev, newRule()]);
  }

  function removeRule(id: string) {
    setRules((prev) => prev.filter((r) => r.id !== id));
  }

  return (
    <div className="animate-content-in">
      <div className="px-1 pt-1 pb-2">
        {/* Guarded back-nav: unsaved rule edits confirm before discarding. */}
        <button
          type="button"
          onClick={leave.leave}
          className="inline-flex items-center gap-1 text-sm text-primary -ml-1 min-h-[44px] px-1"
        >
          <ChevronLeft className="h-5 w-5" />
          Settings
        </button>
      </div>

      <div className="px-4 mb-4">
        <h1 className="text-2xl font-semibold">Downloads</h1>
        <p className="text-sm text-muted-foreground mt-1">
          Time-of-day bandwidth rules applied to qBittorrent. Times are in your configured
          timezone <span className="font-mono">({timeZone})</span>. Rules are evaluated top-to-bottom — the
          first matching rule wins. Each rule sets either the global limits, which wait while
          qBittorrent&apos;s alternative speed limits are on, or the limits of whichever mode is active; your own
          alternative limits come back when the rule ends.
        </p>
      </div>

      {activeRule && (
        <div className="mx-4 mb-6 rounded-lg border border-amber-500/30 bg-amber-500/[0.06] px-4 py-3 projector-glow">
          <div className="flex items-center gap-2 tracked-caps text-[10px] text-amber-400 light:text-amber-700">
            <Zap className="h-3 w-3" />
            Active now
          </div>
          <div className="mt-1 text-sm font-medium">{activeRule.name}</div>
          <div className="mt-0.5 text-xs text-muted-foreground font-mono">
            ↓ {formatKbps(activeRule.downloadLimitKbps)} · ↑ {formatKbps(activeRule.uploadLimitKbps)} · {formatWindow(activeRule)}
          </div>
        </div>
      )}

      {loading && (
        <GroupedSection>
          <div className="px-4 py-6 text-center text-sm text-muted-foreground">
            <Loader2 className="h-5 w-5 mx-auto mb-2 animate-spin opacity-60" />
            Loading schedule…
          </div>
        </GroupedSection>
      )}

      {!loading && rules.length === 0 && (
        <GroupedSection>
          <div className="px-4 py-6 text-center text-sm text-muted-foreground">
            No rules yet. Add one to throttle qBittorrent during certain hours
            (or set a 0 KB/s limit to keep things unlimited at all other times).
          </div>
        </GroupedSection>
      )}

      <div className="space-y-4">
        {rules.map((rule) => (
          <RuleCard
            key={rule.id}
            rule={rule}
            isActive={rule.id === activeRuleId}
            onChange={(patch) => patchRule(rule.id, patch)}
            onRemove={() => removeRule(rule.id)}
          />
        ))}
      </div>

      <div className="px-4 mt-6 flex flex-wrap gap-2">
        <Button
          type="button"
          variant="outline"
          onClick={addRule}
          disabled={loading}
          className="h-9"
        >
          <Plus className="mr-2 h-4 w-4" />
          Add rule
        </Button>
      </div>

      {dirty && (
        <FloatingActionBar>
          <span className="min-w-0 flex-1 text-sm text-muted-foreground">Unsaved changes</span>
          <Button variant="ghost" size="sm" onClick={() => setRules(baseline)} disabled={saving}>
            Discard
          </Button>
          <Button size="sm" onClick={save} disabled={saving || loading}>
            {saving ? <Loader2 className="h-4 w-4 animate-spin" aria-label="Saving" /> : 'Save'}
          </Button>
        </FloatingActionBar>
      )}

      <ConfirmDialog
        {...leave.dialog}
        title="Discard unsaved changes?"
        description="Your bandwidth rule edits haven't been saved. Leaving now will discard them."
        confirmLabel="Discard changes"
        cancelLabel="Keep editing"
        destructive
      />
    </div>
  );
}

interface RuleCardProps {
  rule: BandwidthRule;
  isActive: boolean;
  onChange: (patch: Partial<BandwidthRule>) => void;
  onRemove: () => void;
}

function RuleCard({ rule, isActive, onChange, onRemove }: RuleCardProps) {
  function toggleDay(day: number) {
    const set = new Set(rule.daysOfWeek);
    if (set.has(day)) set.delete(day);
    else set.add(day);
    onChange({ daysOfWeek: Array.from(set).sort((a, b) => a - b) });
  }

  const startStr = fmtTime(rule.startHour, rule.startMinute);
  const endStr = fmtTime(rule.endHour, rule.endMinute);

  return (
    <div className="mx-4 rounded-lg border border-foreground/[0.07] bg-foreground/[0.02] px-4 py-4 space-y-4">
      <div className="flex items-center gap-3">
        <Input
          value={rule.name}
          onChange={(e) => onChange({ name: e.target.value })}
          placeholder="Rule name"
          maxLength={80}
          className="h-9 flex-1"
        />
        {isActive && (
          <Badge
            variant="outline"
            className="border-amber-500/40 text-amber-400 bg-amber-500/10 tracked-mid text-[10px]"
          >
            Active
          </Badge>
        )}
        <Switch
          checked={rule.enabled}
          onCheckedChange={(v) => onChange({ enabled: v })}
          aria-label="Enable rule"
        />
      </div>

      <div>
        <Label className="tracked-caps text-[10px] text-muted-foreground mb-2 block">
          Days
        </Label>
        <div className="flex gap-1.5">
          {DAY_LABELS.map((label, dow) => {
            const active = rule.daysOfWeek.includes(dow);
            return (
              <button
                key={dow}
                type="button"
                onClick={() => toggleDay(dow)}
                title={DAY_NAMES[dow]}
                aria-label={DAY_NAMES[dow]}
                className={`h-9 w-9 rounded-md text-xs font-mono transition-colors border ${
                  active
                    ? 'bg-amber-500/10 text-amber-400 border-amber-500/30'
                    : 'bg-transparent text-muted-foreground border-foreground/[0.08] hover:border-foreground/[0.16]'
                }`}
                aria-pressed={active}
              >
                {label}
              </button>
            );
          })}
        </div>
      </div>

      <div className="grid grid-cols-2 gap-3">
        <div className="space-y-1.5">
          <Label className="tracked-caps text-[10px] text-muted-foreground">
            Start
          </Label>
          <TimePicker
            value={startStr}
            showSeconds={false}
            onChange={(v) => {
              const { hour, minute } = parseTime(v);
              onChange({ startHour: hour, startMinute: minute });
            }}
          />
        </div>
        <div className="space-y-1.5">
          <Label className="tracked-caps text-[10px] text-muted-foreground">
            End
          </Label>
          <TimePicker
            value={endStr}
            showSeconds={false}
            onChange={(v) => {
              const { hour, minute } = parseTime(v);
              onChange({ endHour: hour, endMinute: minute });
            }}
          />
        </div>
      </div>

      {rule.endHour * 60 + rule.endMinute === rule.startHour * 60 + rule.startMinute ? (
        <p className="text-[11px] text-muted-foreground">
          Start and End are equal — rule is active all day on the selected days.
        </p>
      ) : rule.endHour * 60 + rule.endMinute < rule.startHour * 60 + rule.startMinute ? (
        <p className="text-[11px] text-muted-foreground">
          End is before Start — rule wraps past midnight.
        </p>
      ) : null}

      <div className="grid grid-cols-2 gap-3">
        <div className="space-y-1.5">
          <Label className="tracked-caps text-[10px] text-muted-foreground">
            Download limit (KB/s)
          </Label>
          <Input
            aria-label="Download limit, in KB per second"
            type="number"
            inputMode="numeric"
            min={0}
            max={MAX_KBPS}
            value={rule.downloadLimitKbps}
            onChange={(e) => onChange({ downloadLimitKbps: clampKbps(e.target.value) })}
            className="h-9 font-mono"
          />
          <div className="text-[11px] text-muted-foreground">
            {formatKbps(rule.downloadLimitKbps)} · 0 = unlimited
          </div>
        </div>
        <div className="space-y-1.5">
          <Label className="tracked-caps text-[10px] text-muted-foreground">
            Upload limit (KB/s)
          </Label>
          <Input
            aria-label="Upload limit, in KB per second"
            type="number"
            inputMode="numeric"
            min={0}
            max={MAX_KBPS}
            value={rule.uploadLimitKbps}
            onChange={(e) => onChange({ uploadLimitKbps: clampKbps(e.target.value) })}
            className="h-9 font-mono"
          />
          <div className="text-[11px] text-muted-foreground">
            {formatKbps(rule.uploadLimitKbps)} · 0 = unlimited
          </div>
        </div>
      </div>

      <div className="space-y-1.5">
        <Label className="tracked-caps text-[10px] text-muted-foreground">
          Sets
        </Label>
        <Select value={rule.target} onValueChange={(v) => onChange({ target: v as BandwidthTarget })}>
          <SelectTrigger className="h-9 w-full" aria-label="Which limits the rule sets">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {TARGET_OPTIONS.map((o) => (
              <SelectItem key={o.value} value={o.value}>
                {o.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <div className="text-[11px] text-muted-foreground">
          {TARGET_OPTIONS.find((o) => o.value === rule.target)?.hint}
        </div>
      </div>

      <div className="flex justify-end">
        <Button
          type="button"
          variant="ghost"
          size="sm"
          onClick={onRemove}
          className="text-destructive hover:text-destructive h-8"
        >
          <Trash2 className="mr-2 h-3.5 w-3.5" />
          Remove rule
        </Button>
      </div>
    </div>
  );
}

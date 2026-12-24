import React from 'react';
import { authenticatedFetch } from '@/lib/api-client.js';
import { toast } from '@/lib/toast.jsx';
import { Switch } from '@/components/ui/switch';
import StatusBadge from '../ui/StatusBadge.jsx';

// The org's features (organizations.permissions). The rows, their explanations and their status
// come from api/_shared/org-features.js through system-admin-org-features; every change is saved
// at once and audited there.

const STATUS_TAGS = {
  not_available: { tone: 'warning', label: 'Not available yet' },
  global: { tone: 'neutral', label: 'Same for all orgs' },
};

const STORAGE_OPTIONS = [
  { value: 'false', label: 'Locked' },
  { value: 'byos_only', label: 'Own storage only' },
  { value: 'managed_only', label: 'Managed storage only' },
  { value: 'all', label: 'Own or managed storage' },
  { value: 'read_only_grace', label: 'Read-only (grace period)' },
];

function useOrgFeatures(orgId) {
  const [features, setFeatures] = React.useState([]);
  const [loading, setLoading] = React.useState(false);
  const [savingKey, setSavingKey] = React.useState(null);

  React.useEffect(() => {
    if (!orgId) { setFeatures([]); return undefined; }
    let cancelled = false;
    setLoading(true);
    authenticatedFetch('system-admin-org-features', { method: 'GET', params: { org_id: orgId } })
      .then((data) => { if (!cancelled) setFeatures(Array.isArray(data?.features) ? data.features : []); })
      .catch((error) => { if (!cancelled) toast.apiError(error, { fallback: 'Failed to load the org features.' }); })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [orgId]);

  const save = React.useCallback(async (feature, value) => {
    setSavingKey(feature.key);
    try {
      const data = await authenticatedFetch('system-admin-org-features', {
        method: 'POST',
        body: { org_id: orgId, key: feature.key, value },
      });
      setFeatures(Array.isArray(data?.features) ? data.features : []);
      toast.success(`Saved: ${feature.label}`);
    } catch (error) {
      toast.apiError(error, { fallback: `Failed to save ${feature.label}.` });
    } finally {
      setSavingKey(null);
    }
  }, [orgId]);

  return { features, loading, savingKey, save };
}

function NumberControl({ feature, disabled, onSave }) {
  const [draft, setDraft] = React.useState(String(feature.value ?? ''));
  React.useEffect(() => { setDraft(String(feature.value ?? '')); }, [feature.value]);

  const commit = () => {
    const next = Number(draft);
    if (String(next) === String(feature.value)) return;
    if (!Number.isInteger(next) || next < feature.min || next > feature.max) {
      toast.error(`${feature.label}: enter a whole number from ${feature.min} to ${feature.max}.`);
      setDraft(String(feature.value ?? ''));
      return;
    }
    onSave(next);
  };

  return (
    <div className="flex items-center gap-1.5 text-xs text-slate-500">
      <input
        type="number"
        inputMode="numeric"
        min={feature.min}
        max={feature.max}
        value={draft}
        disabled={disabled}
        aria-label={feature.label}
        onChange={(event) => setDraft(event.target.value)}
        onBlur={commit}
        onKeyDown={(event) => { if (event.key === 'Enter') event.currentTarget.blur(); }}
        className="h-8 w-20 rounded-md border border-slate-200 px-2 text-sm text-slate-900 disabled:bg-slate-50"
      />
      {feature.unit ? <span>{feature.unit}</span> : null}
    </div>
  );
}

function FeatureControl({ feature, saving, onSave }) {
  const readOnly = feature.status === 'global';
  if (feature.kind === 'boolean') {
    return (
      <Switch
        checked={feature.value === true}
        disabled={saving || readOnly}
        aria-label={feature.label}
        onCheckedChange={(checked) => onSave(checked)}
      />
    );
  }
  if (feature.kind === 'storage_access') {
    const current = feature.value === false || feature.value === null ? 'false' : String(feature.value);
    return (
      <select
        value={current}
        disabled={saving || readOnly}
        aria-label={feature.label}
        onChange={(event) => onSave(event.target.value === 'false' ? false : event.target.value)}
        className="h-8 rounded-md border border-slate-200 bg-white px-2 text-sm text-slate-900"
      >
        {STORAGE_OPTIONS.map((option) => (
          <option key={option.value} value={option.value}>{option.label}</option>
        ))}
      </select>
    );
  }
  if (readOnly) {
    return (
      <span className="text-sm text-slate-700">
        {feature.value}{feature.unit ? ` ${feature.unit}` : ''}
      </span>
    );
  }
  return <NumberControl feature={feature} disabled={saving} onSave={onSave} />;
}

export default function OrgFeaturesTab({ orgId }) {
  const { features, loading, savingKey, save } = useOrgFeatures(orgId);

  if (loading && features.length === 0) {
    return (
      <div className="space-y-1.5">
        {[1, 2, 3, 4].map((i) => <div key={i} className="h-10 animate-pulse rounded-md bg-slate-100" />)}
      </div>
    );
  }

  const groups = [];
  for (const feature of features) {
    const group = groups.find((entry) => entry.name === feature.group);
    if (group) group.items.push(feature);
    else groups.push({ name: feature.group, items: [feature] });
  }

  return (
    <div className="space-y-4">
      {groups.map((group) => (
        <section key={group.name}>
          <div className="mb-1 text-xs font-semibold uppercase tracking-wider text-slate-500">{group.name}</div>
          <div className="divide-y divide-slate-100 rounded-md border border-slate-200">
            {group.items.map((feature) => {
              const tag = STATUS_TAGS[feature.status];
              return (
                <div
                  key={feature.key}
                  className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-4 px-3 py-2.5"
                  data-feature-key={feature.key}
                >
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2 text-sm font-medium text-slate-900">
                      {feature.label}
                      {tag ? <StatusBadge tone={tag.tone} size="sm">{tag.label}</StatusBadge> : null}
                    </div>
                    <div className="truncate text-xs text-slate-500" title={feature.description}>
                      {feature.description}
                    </div>
                  </div>
                  <FeatureControl
                    feature={feature}
                    saving={savingKey === feature.key}
                    onSave={(value) => save(feature, value)}
                  />
                </div>
              );
            })}
          </div>
        </section>
      ))}
    </div>
  );
}

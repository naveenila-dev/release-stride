import React, { useState } from 'react';
import type { Stage } from '../shared/types';
import { AppInstallationHelp } from './app-installation';

export function PipelineForm({ onSubmit, busy }: { onSubmit: (data: unknown) => void; busy: boolean }) {
  const [stages, setStages] = useState<Stage[]>([{ name: 'Integration', branch: 'integration' }, { name: 'UAT', branch: 'uat' }, { name: 'Staging', branch: 'staging' }, { name: 'Production', branch: 'main' }]);
  const [repository, setRepository] = useState('');
  const [installationId, setInstallationId] = useState('');
  const [lookingUp, setLookingUp] = useState(false);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  async function lookup() {
    setLookingUp(true); setError(''); setNotice(''); setInstallationId('');
    try {
      const response = await fetch('/api/github/installation', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ repository }) });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || 'Installation lookup failed. Retry.');
      setInstallationId(String(data.installationId));
      setNotice(data.simulated ? 'SIMULATED: example installation ID only. No GitHub request was made.' : 'Installation found for this repository. Pipeline creation will check repository settings and stage branches.');
    } catch (error) { setError(error instanceof Error ? error.message : 'Installation lookup failed. Retry.'); }
    finally { setLookingUp(false); }
  }
  return <form onSubmit={e => {
    e.preventDefault();
    if (lookingUp || busy) return;
    const f = new FormData(e.currentTarget);
    onSubmit({ name: f.get('name'), repository: f.get('repository'), installationId: Number(f.get('installationId')), members: String(f.get('members')).split(/[\s,;]+/).filter(Boolean), stages });
  }}>
    <p>Connect a GitHub App installation and define your ordered stages. Missing stage branches are created automatically from the next stage in this order. The final branch must already exist.</p>
    <label>Pipeline name<input name="name" required minLength={2} maxLength={80} placeholder="Customer platform"/></label>
    <div className="form-grid">
      <label>GitHub repository<input name="repository" value={repository} disabled={busy || lookingUp} onChange={e => { setRepository(e.target.value); setInstallationId(''); setNotice(''); setError(''); }} required placeholder="owner/repository" pattern="[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+"/></label>
      <label>App installation ID<input name="installationId" value={installationId} disabled={busy || lookingUp} onChange={e => { setInstallationId(e.target.value); setNotice(''); setError(''); }} type="number" min="1" required placeholder="12345678"/></label>
    </div>
    <button type="button" className="button" disabled={busy || lookingUp || !/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repository)} onClick={lookup}>{lookingUp ? 'Finding installation…' : 'Find App installation'}</button>
    <p className="hint">Enter owner/repository, then find the configured GitHub App installation, or enter its ID manually. This lookup only reads GitHub; it does not install the App or change repository access. GitHub sign-in is separate.</p>
    {error && <p role="alert">{error}</p>}
    {notice && <p role="status">{notice}</p>}
    <AppInstallationHelp busy={busy || lookingUp}/>
    <label>Member emails<textarea name="members" required placeholder="developer@company.com, colleague@company.com"/></label>
    <p className="hint">Existing repository collaborators will appear in Manage members after creation. These emails grant sign-in access immediately after the pipeline is created. Members must use the same verified email in Google or GitHub.</p>
    <label>Stages · in promotion order</label>
    {stages.map((s, i) => <div className="stage-inputs" key={i}><span>{i + 1}</span><input aria-label={`Stage ${i + 1} name`} required value={s.name} onChange={e => setStages(stages.map((v, n) => n === i ? { ...v, name: e.target.value } : v))}/><input aria-label={`Stage ${i + 1} branch`} required value={s.branch} onChange={e => setStages(stages.map((v, n) => n === i ? { ...v, branch: e.target.value } : v))}/><button type="button" title="Remove stage" disabled={stages.length <= 2} onClick={() => setStages(stages.filter((_, n) => n !== i))}>×</button></div>)}
    <button className="text-button" type="button" disabled={stages.length >= 8} onClick={() => setStages([...stages, { name: '', branch: '' }])}>+ Add stage</button>
    <p className="hint">Use squash merging only. Stages are fixed after creation in this first version.</p>
    <button disabled={busy || lookingUp} className="button primary">{busy ? 'Preparing stage branches…' : 'Create pipeline'}</button>
  </form>;
}

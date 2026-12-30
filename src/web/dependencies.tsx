import React, { useState } from 'react';
import type { Board, WorkItem } from '../shared/types';
import { reachedStage } from '../shared/dependencies';

export function DependencyPicker({
  items,
  item,
  busy,
}: {
  items: WorkItem[];
  item?: WorkItem;
  busy: boolean;
}) {
  const [selected, setSelected] = useState(item?.dependencyIds ?? []);
  const candidates = items.filter(
    (peer) =>
      peer.id !== item?.id &&
      !['creating', 'failed', 'discarded'].includes(peer.status),
  );
  return (
    <fieldset disabled={busy} className="dependency-picker">
      <legend>Required work items (optional)</legend>
      <p className="hint">
        Select up to 20 prerequisites from this pipeline. They must reach each
        destination before this item, or be promoted with it. Dependencies can
        change only before the first development merge.
      </p>
      {!candidates.length && <p>No eligible work items yet.</p>}
      {candidates.map((peer) => (
        <label key={peer.id}>
          <input
            type="checkbox"
            name="dependencyIds"
            value={peer.id}
            checked={selected.includes(peer.id)}
            disabled={!selected.includes(peer.id) && selected.length >= 20}
            onChange={(event) =>
              setSelected((ids) =>
                event.target.checked
                  ? [...ids, peer.id]
                  : ids.filter((id) => id !== peer.id),
              )
            }
          />
          <span>
            {peer.key}: {peer.title}
          </span>
        </label>
      ))}
      {selected
        .filter((id) => !candidates.some((peer) => peer.id === id))
        .map((id) => (
          <label key={id}>
            <input
              type="checkbox"
              name="dependencyIds"
              value={id}
              checked
              onChange={() =>
                setSelected((ids) => ids.filter((value) => value !== id))
              }
            />
            <span>Unavailable prerequisite — uncheck to remove</span>
          </label>
        ))}
    </fieldset>
  );
}

export function DependenciesForm({
  board,
  item,
  busy,
  onSubmit,
}: {
  board: Board;
  item: WorkItem;
  busy: boolean;
  onSubmit: (data: { dependencyIds: string[]; version: number }) => void;
}) {
  // Polling must not silently pair old form selections with a newer saved version.
  const [version] = useState(item.version);
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        onSubmit({
          dependencyIds: new FormData(event.currentTarget)
            .getAll('dependencyIds')
            .map(String),
          version,
        });
      }}
    >
      <p>
        Editing prerequisites for {item.key}. Cycles and dependencies outside
        this pipeline are rejected. If the item changes while this form is open,
        close and reopen it before retrying.
      </p>
      <DependencyPicker items={board.items} item={item} busy={busy} />
      <button className="button primary" disabled={busy}>
        Save dependencies
      </button>
    </form>
  );
}

export function DependencySummary({
  board,
  item,
}: {
  board: Board;
  item: WorkItem;
}) {
  if (!item.dependencyIds?.length) return null;
  const target =
    item.status === 'in_progress'
      ? 0
      : Math.min(item.stageIndex + 1, board.pipeline.stages.length - 1);
  const dependencies = item.dependencyIds.map((id) =>
    board.items.find((peer) => peer.id === id),
  );
  const waiting = dependencies.filter(
    (peer) => !peer || !reachedStage(peer, target),
  );
  return (
    <div className="dependency-summary">
      <p>
        <strong>Requires:</strong>{' '}
        {dependencies.map((peer) => peer?.key ?? 'Unavailable item').join(', ')}
      </p>
      {!!waiting.length && (
        <p>
          Required in {board.pipeline.stages[target].name}:{' '}
          {waiting.map((peer) => peer?.key ?? 'Unavailable item').join(', ')}.
          Select required items together or promote prerequisites first.
        </p>
      )}
    </div>
  );
}

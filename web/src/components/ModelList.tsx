// src/components/ModelList.tsx
import { useMemo, useState } from 'react';
import { t3kClient } from '../client';
import type { PreviewKind, PreviewSource } from '../preview';
import { Format, Gear, type Model, type Tone } from '../types';
import { PreviewButton } from './PreviewButton';

interface Props {
  models: Model[];
  /** The parent tone decides how each model is auditioned. */
  tone: Pick<Tone, 'format' | 'gear'>;
}

function canPreview(tone: Props['tone']): boolean {
  return tone.format === Format.Nam || tone.format === Format.Ir;
}

function previewKind(tone: Props['tone']): PreviewKind {
  if (tone.format === Format.Ir) return 'ir';
  return tone.gear === Gear.Amp ? 'amp-head' : 'capture';
}

function ModelRow({ model, tone }: { model: Model; tone: Props['tone'] }) {
  const [downloading, setDownloading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // model_url requires Bearer auth, so the client fetches the file.
  const source = useMemo<PreviewSource>(() => ({
    id: `model-${model.id}`,
    kind: previewKind(tone),
    load: () => t3kClient.fetchModelFile(model.model_url),
  }), [model.id, model.model_url, tone.format, tone.gear]);

  const handleDownload = async () => {
    setDownloading(true);
    setError(null);
    try {
      await t3kClient.downloadModel(model.model_url, model.name);
    } catch {
      setError('Download failed');
    } finally {
      setDownloading(false);
    }
  };

  return (
    <div className="model-row">
      <div className="model-row-info">
        <span className="model-row-name">{model.name}</span>
      </div>
      <div className="model-row-actions">
        {error && <span className="model-row-error">{error}</span>}
        {canPreview(tone) ? (
          <PreviewButton source={source} name={model.name} />
        ) : (
          <span className="model-row-unsupported">Preview unavailable</span>
        )}
        <button className="btn btn-secondary btn-small" onClick={handleDownload} disabled={downloading}>
          {downloading ? 'Downloading…' : 'Download'}
        </button>
      </div>
    </div>
  );
}

export function ModelList({ models, tone }: Props) {
  if (models.length === 0) {
    return <p className="empty-list">No models available for this tone.</p>;
  }

  return (
    <div className="model-list">
      {models.map((model) => (
        <ModelRow key={model.id} model={model} tone={tone} />
      ))}
    </div>
  );
}

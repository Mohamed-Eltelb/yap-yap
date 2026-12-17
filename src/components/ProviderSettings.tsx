import { useId, useLayoutEffect, useRef, useState, type FormEvent } from 'react';
import {
  ArrowLeft,
  ArrowUpRight,
  ChevronRight,
  Eye,
  EyeOff,
  Info,
  Loader2,
  RefreshCw,
  Settings2,
  X,
} from 'lucide-react';
import { providerLogos } from './ProviderIcon';
import { providerGuideUrl } from '../data/links';
import { isProviderConfigured, PROVIDER_CATALOG, PROVIDER_ORDER } from '../services/providers/catalog';
import { listProviderModels, modelImageSupport, resolveDesktopAssistantImageModel, testProviderConnection } from '../services/providers/engine';
import type { ProviderConfig, ProviderId, ProviderModel, SettingsState } from '../types/app';
import { SelectMenu } from './SelectMenu';
import './ProviderSettings.css';

interface Props {
  providers: Record<ProviderId, ProviderConfig>;
  settings: SettingsState;
  onUpdateProvider: (id: ProviderId, patch: Partial<ProviderConfig>) => void;
  onRemoveProvider: (id: ProviderId) => void;
  onUpdateSettings: (patch: Partial<SettingsState>) => void;
  /** Opens on this provider's form. Back still leads to the full list. */
  startWith?: ProviderId;
  /** Called after a save or removal instead of going back to the provider list, for embedding one provider's form. */
  onDone?: () => void;
}

type View = { type: 'list' } | { type: 'add' | 'manage'; id: ProviderId };

function ProviderIcon({ id }: { id: ProviderId }) {
  return (
    <span aria-hidden="true" className="provider-icon" data-provider={id}>
      {id === 'custom' ? <Settings2 size={17} /> : <img src={providerLogos[id]} alt="" width={20} height={20} />}
    </span>
  );
}

export function ProviderSettings({ providers, settings, onUpdateProvider, onRemoveProvider, onUpdateSettings, startWith, onDone }: Props) {
  const [view, navigate] = useState<View>(() => startWith
    ? { type: isProviderConfigured(providers[startWith]) ? 'manage' : 'add', id: startWith }
    : { type: 'list' });
  const heading = useRef<HTMLHeadingElement>(null);
  const configured = PROVIDER_ORDER.filter((id) => isProviderConfigured(providers[id]));
  const available = PROVIDER_ORDER.filter((id) => !configured.includes(id));

  useLayoutEffect(() => {
    heading.current?.focus();
    heading.current?.scrollIntoView({ block: 'start' });
  }, [view.type]);

  if ('id' in view) {
    const { id } = view;
    const adding = view.type === 'add';
    const name = PROVIDER_CATALOG[id].name;
    const back = () => navigate({ type: 'list' });
    return (
      <div className="provider-settings">
        <BackButton onClick={back}>Providers &amp; API Keys</BackButton>
        <header className="provider-heading provider-form-heading">
          <ProviderIcon id={id} />
          <h2 ref={heading} tabIndex={-1}>
            {adding ? `Connect ${name}` : `Manage ${name}`}
          </h2>
        </header>
        <ProviderForm
          key={id}
          provider={providers[id]}
          adding={adding}
          onCancel={back}
          onRefresh={(discoveredModels) => onUpdateProvider(id, { discoveredModels })}
          onRemove={adding ? undefined : () => {
            onRemoveProvider(id);
            if (onDone) onDone(); else navigate({ type: 'list' });
          }}
          onSave={(patch) => {
            onUpdateProvider(id, patch);
            if (onDone) onDone(); else navigate({ type: 'list' });
          }}
        />
      </div>
    );
  }

  const speechOptions = configured
    .filter((id) => PROVIDER_CATALOG[id].supportsStt)
    .map((id) => ({ value: id, label: providers[id].name, icon: <ProviderIcon id={id} /> }));
  const aiOptions = configured
    .filter((id) => PROVIDER_CATALOG[id].supportsLlm)
    .map((id) => ({ value: id, label: providers[id].name, icon: <ProviderIcon id={id} /> }));

  // Screen questions go to a provider; each provider's page picks its exact image model.
  const imageProviders = configured.filter((id) => ['openai', 'groq', 'gemini', 'anthropic', 'custom'].includes(id));
  const imageValue = settings.imageProvider ?? 'same';
  const imageResult = resolveDesktopAssistantImageModel(providers, settings.activeLlmProvider, settings.imageProvider);
  const imageNote = imageValue === 'none' ? 'Questions about a screen area are off'
    : 'reason' in imageResult ? imageResult.reason
    : `Uses ${imageResult.target.model}`;

  return (
    <div className="provider-settings">
      <header className="provider-heading provider-overview">
        <h2 ref={heading} tabIndex={-1}>Providers &amp; API Keys</h2>
      </header>

      {configured.length > 0 && (
        <>
          <section className="provider-defaults" aria-labelledby="default-providers-heading">
            <h3 className="provider-list-heading" id="default-providers-heading">Default providers</h3>
            <div className="provider-default">
              <div className="provider-default-role">
                <span className="provider-default-label">Dictation</span>
                {/whisper/i.test(providers[settings.activeSttProvider]?.sttModel ?? '') && (
                  // Measured: Whisper often mistakes short, accented speech for another language.
                  <span className="provider-default-description">Whisper can mistake the language if you speak several</span>
                )}
              </div>
              <SelectMenu
                id="default-stt-provider"
                label="Default dictation provider"
                value={settings.activeSttProvider}
                options={speechOptions}
                placeholder={speechOptions.length ? 'Select a provider' : 'Add a speech provider'}
                onChange={(activeSttProvider) => onUpdateSettings({ activeSttProvider })}
              />
            </div>
            <div className="provider-default">
              <div className="provider-default-role">
                <span className="provider-default-label">AI</span>
                <span className="provider-default-description">Cleanup, translation &amp; Ask Anything</span>
              </div>
              <SelectMenu
                id="default-llm-provider"
                label="Default AI provider"
                value={settings.activeLlmProvider}
                options={[...aiOptions, { value: 'none', label: 'None' }]}
                placeholder={aiOptions.length ? 'Select a provider' : 'Add an AI provider'}
                onChange={(activeLlmProvider) => onUpdateSettings({ activeLlmProvider })}
              />
            </div>
            <div className="provider-default">
              <div className="provider-default-role">
                <span className="provider-default-label">Images</span>
                <span className="provider-default-description" data-warning={'reason' in imageResult && imageValue !== 'none' ? true : undefined}>
                  {imageNote}
                </span>
              </div>
              <SelectMenu
                id="default-image-model"
                label="Image provider"
                value={imageValue === 'same' || imageValue === 'none' || imageProviders.includes(imageValue) ? imageValue : 'same'}
                options={[
                  { value: 'same', label: 'Same as AI' },
                  ...imageProviders.map((id) => ({ value: id, label: providers[id].name, icon: <ProviderIcon id={id} /> })),
                  { value: 'none', label: 'None' },
                ]}
                onChange={(value) => onUpdateSettings({ imageProvider: value === 'same' ? undefined : value as ProviderId | 'none' })}
              />
            </div>
          </section>

          <section aria-labelledby="configured-providers-heading">
            <h3 className="provider-list-heading" id="configured-providers-heading">Connected providers</h3>
            <ul className="provider-list">
              {configured.map((id) => {
                const provider = providers[id];
                const meta = PROVIDER_CATALOG[id];
                const summary = [provider.sttModel, provider.llmModel].filter(Boolean).join(' · ');
                return (
                  <li key={id}>
                    <button type="button" className="provider-row provider-choice" aria-label={`Manage ${meta.name}`} onClick={() => navigate({ type: 'manage', id })}>
                      <ProviderIcon id={id} />
                      <span className="provider-row-content">
                        <strong>{meta.name}</strong>
                        <span>{provider.status === 'error' ? 'Check connection' : summary}</span>
                      </span>
                      <span className="provider-manage-label" aria-hidden="true">Manage</span>
                      <ChevronRight size={15} className="provider-chevron" aria-hidden="true" />
                    </button>
                  </li>
                );
              })}
            </ul>
          </section>
        </>
      )}

      {available.length > 0 && (
        <section aria-labelledby="available-providers-heading">
          <h3 className="provider-list-heading" id="available-providers-heading">
            Available providers
          </h3>
          <ul id="available-providers" className="provider-list">
            {available.map((id) => {
              const meta = PROVIDER_CATALOG[id];
              return (
                <li key={id}>
                  <button type="button" className="provider-row provider-choice" onClick={() => navigate({ type: 'add', id })}>
                    <ProviderIcon id={id} />
                    <span className="provider-row-content">
                      <strong>{meta.name}</strong>
                      <span>{meta.tagline}</span>
                    </span>
                    <ChevronRight size={16} className="provider-chevron" aria-hidden="true" />
                  </button>
                </li>
              );
            })}
          </ul>
        </section>
      )}

      <p className="provider-privacy">API keys are stored on this device and sent directly to your provider.</p>
    </div>
  );
}

function BackButton({ onClick, children }: { onClick: () => void; children: string }) {
  return (
    <button type="button" className="provider-back" onClick={onClick}>
      <ArrowLeft size={15} aria-hidden="true" />
      {children}
    </button>
  );
}

function ProviderForm({ provider, adding, onCancel, onRefresh, onRemove, onSave }: {
  provider: ProviderConfig;
  adding: boolean;
  onCancel: () => void;
  onRefresh: (models: NonNullable<ProviderConfig['discoveredModels']>) => void;
  onRemove?: () => void;
  onSave: (patch: Partial<ProviderConfig>) => void;
}) {
  const meta = PROVIDER_CATALOG[provider.id];
  const custom = provider.id === 'custom';
  const [apiKey, setApiKey] = useState(adding ? '' : provider.apiKey);
  const [baseUrl, setBaseUrl] = useState(provider.baseUrl ?? meta.defaultBaseUrl ?? '');
  const [sttModel, setSttModel] = useState(provider.sttModel);
  const [llmModel, setLlmModel] = useState(provider.llmModel);
  const [imageModel, setImageModel] = useState(provider.imageModel ?? '');
  const [showKey, setShowKey] = useState(false);
  const [checking, setChecking] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [refreshMessage, setRefreshMessage] = useState('');
  const [error, setError] = useState('');
  const removalDialog = useRef<HTMLDialogElement>(null);
  const keepProviderButton = useRef<HTMLButtonElement>(null);
  const removalTitleId = useId();
  const removalDescriptionId = useId();
  const pending = useRef<symbol | null>(null);
  const key = apiKey.trim();
  const endpoint = baseUrl.trim().replace(/\/+$/, '');
  const originalEndpoint = (provider.baseUrl?.trim() || meta.defaultBaseUrl)?.replace(/\/+$/, '');
  const connectionChanged = key !== provider.apiKey.trim() || (custom && endpoint !== originalEndpoint);
  // ElevenLabs has no endpoint that lists speech-to-text models, so its list is built in.
  const canRefresh = provider.id !== 'elevenlabs';
  const discovered = canRefresh && !adding && !connectionChanged ? provider.discoveredModels : undefined;
  const busy = checking || refreshing;

  useLayoutEffect(() => () => { pending.current = null; }, []);

  async function refreshModels() {
    if (pending.current || connectionChanged) return;
    const attempt = Symbol();
    pending.current = attempt;
    setRefreshing(true);
    setRefreshMessage('');
    const result = await listProviderModels(provider);
    if (pending.current !== attempt) return;
    pending.current = null;
    setRefreshing(false);

    if (result.ok && result.models && (result.models.speech.length || result.models.ai.length)) {
      onRefresh(result.models);
      setRefreshMessage('Model list updated.');
    } else {
      setRefreshMessage('No models could be loaded. You can keep your current model or enter a model ID.');
    }
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending.current) return;
    setError('');

    const models = {
      sttModel: sttModel.trim() || provider.sttModel,
      llmModel: llmModel.trim() || provider.llmModel,
      imageModel: imageModel.trim() || undefined,
      modelsSelected: true,
    };

    if (meta.requiresKey && !key) {
      setError('Enter an API key to continue.');
      return;
    }
    if (custom) {
      const parsed = URL.parse(endpoint);
      if (!parsed || !['http:', 'https:'].includes(parsed.protocol) || parsed.username || parsed.password || parsed.search || parsed.hash) {
        setError('Enter a valid HTTP or HTTPS base URL, such as http://localhost:11434/v1.');
        return;
      }
    }

    const needsVerification = adding || connectionChanged || provider.status !== 'connected';

    if (!needsVerification) {
      onSave(models);
      return;
    }

    const attempt = Symbol();
    pending.current = attempt;
    setChecking(true);
    const connection = { ...provider, ...models, apiKey: key, baseUrl: custom ? endpoint : provider.baseUrl };
    const result = await testProviderConnection(connection);
    if (pending.current !== attempt) return;
    pending.current = null;
    setChecking(false);

    if (!result.ok) {
      const message = key
        ? result.message.replaceAll(key, '[redacted]').replaceAll(encodeURIComponent(key), '[redacted]')
        : result.message;
      setError(message || 'Could not verify this connection.');
      return;
    }

    onSave({
      ...connection,
      sttModel: adding ? initialModel(models.sttModel, result.models?.speech) : models.sttModel,
      llmModel: adding ? initialModel(models.llmModel, result.models?.ai) : models.llmModel,
      discoveredModels: result.models ?? (connectionChanged ? undefined : provider.discoveredModels),
      status: 'connected',
      statusMessage: undefined,
      lastTestedAt: new Date().toISOString(),
    });
  }

  return (
    <>
      <form onSubmit={submit} className="provider-form">
        <fieldset disabled={busy} aria-busy={busy}>
          {custom && (
            <div className="provider-field">
              <label htmlFor="provider-endpoint">Base URL</label>
              <input id="provider-endpoint" type="text" inputMode="url" value={baseUrl} spellCheck={false} onChange={(event) => { setBaseUrl(event.target.value); setError(''); setRefreshMessage(''); }} />
            </div>
          )}
          <div className="provider-field">
            <div className="provider-field-label">
              <label htmlFor="provider-api-key">API key {custom && <span>(optional)</span>}</label>
              <span className="provider-field-links">
                <a href={providerGuideUrl(meta.id)} target="_blank" rel="noreferrer">Setup guide <ArrowUpRight size={13} aria-hidden="true" /></a>
                <a href={meta.docsUrl} target="_blank" rel="noreferrer">Get an API key <ArrowUpRight size={13} aria-hidden="true" /></a>
              </span>
            </div>
            <div className="provider-key-input">
              <input
                id="provider-api-key"
                type={showKey ? 'text' : 'password'}
                placeholder={meta.keyPlaceholder}
                autoComplete="off"
                spellCheck={false}
                value={apiKey}
                onChange={(event) => { setApiKey(event.target.value); setError(''); setRefreshMessage(''); }}
              />
              <button type="button" className="provider-reveal" aria-label={showKey ? 'Hide API key' : 'Show API key'} onClick={() => setShowKey(!showKey)}>
                {showKey ? <EyeOff size={16} /> : <Eye size={16} />}
              </button>
            </div>
          </div>

          {!adding && (
            <>
              <div className="provider-model-header">
                <h3>Models</h3>
                {canRefresh && (
                  <button
                    type="button"
                    className="provider-refresh"
                    aria-label={refreshing ? 'Refreshing models' : 'Refresh models'}
                    title="Refresh models"
                    disabled={busy || connectionChanged}
                    onClick={refreshModels}
                  >
                    <RefreshCw size={14} className={refreshing ? 'animate-spin' : undefined} aria-hidden="true" />
                  </button>
                )}
              </div>
              <div className="provider-models">
                {meta.supportsStt && (
                  <ModelField id="provider-speech-model" label="Speech model" help="Turns your recorded speech into text." value={sttModel} options={discovered?.speech.length ? discovered.speech : custom ? [] : meta.sttModels} onChange={setSttModel} />
                )}
                {meta.supportsLlm && (
                  <ModelField id="provider-ai-model" label="AI model" help="Cleans up transcripts when Smart Cleanup is enabled, translates text, and answers Ask Anything requests." value={llmModel} options={discovered?.ai.length ? discovered.ai : custom ? [] : meta.llmModels} onChange={setLlmModel} />
                )}
                {['openai', 'groq', 'gemini', 'anthropic', 'custom'].includes(provider.id) && (
                  <ImageModelField
                    provider={provider}
                    models={discovered?.ai.length ? discovered.ai : custom ? [] : meta.llmModels}
                    aiModel={llmModel.trim() || provider.llmModel}
                    value={imageModel}
                    onChange={setImageModel}
                  />
                )}
              </div>
              {canRefresh && connectionChanged && <p className="provider-model-note">Save the connection to load models for the new credentials.</p>}
              <p className="provider-model-note" role="status">{refreshMessage}</p>
            </>
          )}
        </fieldset>

        {error && <p className="provider-error" role="alert">{error}</p>}
        <div className="provider-form-actions">
          {onRemove && (
            <button
              type="button"
              className="provider-remove"
              disabled={busy}
              onClick={() => {
                removalDialog.current?.showModal();
                keepProviderButton.current?.focus();
              }}
            >
              Remove provider
            </button>
          )}
          <button type="button" className="provider-secondary provider-cancel" onClick={onCancel}>Cancel</button>
          <button type="submit" className="provider-primary" disabled={busy}>
            {checking && <Loader2 size={15} className="animate-spin" aria-hidden="true" />}
            {checking ? 'Verifying…' : adding ? 'Verify & add' : 'Save changes'}
          </button>
        </div>
      </form>
      {onRemove && (
        <dialog
          ref={removalDialog}
          className="yy-language-dialog provider-removal-dialog"
          aria-labelledby={removalTitleId}
          aria-describedby={removalDescriptionId}
          onCancel={(event) => event.stopPropagation()}
        >
          <button
            type="button"
            className="yy-language-close"
            aria-label="Close removal confirmation"
            onClick={() => removalDialog.current?.close()}
          >
            <X size={14} aria-hidden="true" />
          </button>
          <header>
            <h2 id={removalTitleId}>Remove {meta.name}?</h2>
            <p id={removalDescriptionId}>This deletes the saved connection and API key from this device.</p>
          </header>
          <div className="provider-remove-confirm">
            <button ref={keepProviderButton} type="button" className="provider-secondary" onClick={() => removalDialog.current?.close()}>
              Cancel
            </button>
            <button type="button" className="provider-remove-confirm-button" onClick={onRemove}>
              Remove
            </button>
          </div>
        </dialog>
      )}
    </>
  );
}

/**
 * Picks the model for questions about a screen area. Lists only models the provider says
 * read images, or that belong to a documented image-reading family. A server that says
 * nothing (most OpenAI-compatible servers) lists all its models, marked unconfirmed.
 */
function ImageModelField({ provider, models, aiModel, value, onChange }: {
  provider: ProviderConfig;
  models: ProviderModel[];
  aiModel: string;
  value: string;
  onChange: (value: string) => void;
}) {
  const support = (id: string) => modelImageSupport(provider, id);
  const confirmed = models.filter((model) => support(model.id) === true);
  const unconfirmed = models.filter((model) => support(model.id) === undefined);
  const options = [...confirmed, ...unconfirmed.map((model) => ({ ...model, label: `${model.label?.trim() || model.id} (not confirmed)` }))];
  const aiReads = support(aiModel) === true;
  const sameLabel = aiReads ? `Same as AI model (${aiModel})` : 'Same as AI model (can’t read images)';
  const help = 'Answers questions about a screen area you select. The selection is sent to this model.';
  const choices = [{ value: '', label: sameLabel }, ...options.map((model) => ({ value: model.id, label: model.label?.trim() || model.id }))];
  if (value && !choices.some((option) => option.value === value)) choices.push({ value, label: support(value) === false ? `${value} (can’t read images)` : value });

  return (
    <div className="provider-field">
      <div className="provider-field-label">
        <div className="provider-model-label">
          <label htmlFor="provider-image-model">Image model</label>
          <span className="provider-model-help" tabIndex={0} aria-label={`Image model. ${help}`} data-tooltip={help}>
            <Info size={14} aria-hidden="true" />
          </span>
        </div>
      </div>
      {options.length || value ? (
        <SelectMenu id="provider-image-model" label="Image model" value={value} options={choices} onChange={onChange} />
      ) : (
        <input id="provider-image-model" type="text" placeholder="Model ID" spellCheck={false} value={value} onChange={(event) => onChange(event.target.value)} />
      )}
      {!confirmed.length && !aiReads && (
        <p className="provider-model-note">
          {unconfirmed.length || provider.id === 'custom'
            ? 'This server doesn’t say which models read images. Pick one you know does, such as a vision or VL model.'
            : `None of ${provider.name}’s models read images.`}
        </p>
      )}
    </div>
  );
}

function initialModel(preferred: string, options?: ProviderModel[]): string {
  return options?.length && !options.some((model) => model.id === preferred) ? options[0].id : preferred;
}

function ModelField({ id, label, help, value, options, onChange }: {
  id: string;
  label: string;
  help: string;
  value: string;
  options: ProviderModel[];
  onChange: (value: string) => void;
}) {
  const [manual, setManual] = useState(false);
  const showInput = manual || !options.length;
  const choices = options.map((model) => ({
    value: model.id,
    label: model.label?.trim() || model.id,
  }));
  if (value && !choices.some((option) => option.value === value)) choices.unshift({ value, label: value });

  return (
    <div className="provider-field">
      <div className="provider-field-label">
        <div className="provider-model-label">
          <label htmlFor={id}>{label}</label>
          <span className="provider-model-help" tabIndex={0} aria-label={`${label}. ${help}`} data-tooltip={help}>
            <Info size={14} aria-hidden="true" />
          </span>
        </div>
        {options.length > 0 && (
          <button type="button" className="provider-model-mode" onClick={() => setManual(!manual)}>
            {manual ? 'Choose model' : 'Enter ID'}
          </button>
        )}
      </div>
      {showInput ? (
        <input id={id} type="text" value={value} spellCheck={false} onChange={(event) => onChange(event.target.value)} />
      ) : (
        <SelectMenu id={id} label={label} value={value} options={choices} onChange={onChange} />
      )}
    </div>
  );
}

const MAX_ASSISTANT_MESSAGE_LENGTH = 12_000;
const assistantState = { contextId: null, busy: false, status: null };
const assistant = document.querySelector('#assistant');
const assistantForm = document.querySelector('#assistant-form');
const assistantInput = assistantForm.elements.message;
const assistantSend = assistantForm.querySelector('[type="submit"]');
const assistantTool = assistant.querySelector('[data-action="assistant-tool"]');
const assistantPanel = document.querySelector('#assistant-tool-panel');
const assistantThread = document.querySelector('#assistant-thread');
const assistantResult = document.querySelector('#assistant-result');

function assistantSuggestions() {
  const item = itemById(assistantState.contextId);
  if (!item) return ['今天的主线是什么？', '一会要做：整理交稿清单', '今天完成了哪些任务？'];
  if (item.kind === 'idea') return ['把这条选题放到稍后做', '把这条选题标为已选用'];
  if (item.kind === 'share') return ['把这篇文章标为待调整', '这篇文章已发布到知识库'];
  if (item.kind === 'task' && item.status === 'done') return ['把这个任务重新打开', '今天还有哪些主线任务？'];
  return ['把这个标为完成', '把这件事安排到主线'];
}

function updateAssistantInput() {
  assistantSend.disabled = assistantState.busy || !assistantInput.value.trim();
  assistantSend.textContent = assistantState.busy ? '发送中' : '发送';
  assistantInput.readOnly = assistantState.busy;
}

function paintAssistant() {
  const { status, busy } = assistantState;
  document.querySelector('#assistant-provider').textContent = status?.configured
    ? `${status.label} · ${status.model}${status.local ? ' · 本机' : ''}`
    : status?.label || '正在查找模型配置…';

  const context = itemById(assistantState.contextId);
  document.querySelector('#assistant-context').hidden = !context;
  document.querySelector('#assistant-context-title').textContent = context ? `关联记录 · ${context.title}` : '';
  assistant.querySelector('[data-action="assistant-clear-context"]').disabled = busy;

  const intro = document.querySelector('#assistant-intro');
  const showIntro = !busy && !assistantResult.hasChildNodes();
  intro.hidden = !showIntro;
  const suggestions = document.querySelector('#assistant-suggestions');
  suggestions.hidden = !showIntro;
  suggestions.innerHTML = assistantSuggestions().map((choice) =>
    `<button type="button" class="button secondary" data-action="assistant-example" title="填入输入区">${escapeHtml(choice)}</button>`).join('');
  if (!status?.configured) {
    suggestions.insertAdjacentHTML('beforeend', `<button type="button" class="button quiet" data-action="model-settings">${icon('link')}配置模型</button>`);
  }
  document.querySelector('#assistant-progress').hidden = !busy;
  updateAssistantInput();
}

function showAssistantResult(text, item, failed = false) {
  if (assistantPanel.hidden) {
    announce(text, !failed);
    return;
  }
  const link = item ? `<a href="${escapeHtml(itemHref(item))}" class="text-link" data-action="assistant-open-item">打开记录${icon('arrow-right')}</a>` : '';
  const error = failed ? ' field-error' : '';
  assistantResult.innerHTML = `<div class="chat-turn${error}"><p>${escapeHtml(text)}</p>${link}</div>`;
}

function setAssistantPanel(open) {
  assistantPanel.hidden = !open;
  assistantTool.setAttribute('aria-expanded', String(open));
  if (open) assistantThread.scrollTop = assistantThread.scrollHeight;
  else {
    assistantResult.replaceChildren();
    paintAssistant();
  }
}

async function checkAssistantModel() {
  try { assistantState.status = await api('/api/assistant/status'); }
  catch { assistantState.status = { label: '连接失败' }; }
  paintAssistant();
}

function openAssistant(contextId, message = '') {
  if (assistantState.busy) {
    announce('助理正在处理上一条消息。');
    return;
  }
  assistantState.contextId = contextId || null;
  assistantResult.replaceChildren();
  paintAssistant();
  assistantInput.focus();
  if (message) sendAssistant(message);
}

async function sendAssistant(message, fromInput = false) {
  const contextId = assistantState.contextId;
  assistantResult.replaceChildren();
  setAssistantPanel(true);
  if ([...message].length > MAX_ASSISTANT_MESSAGE_LENGTH) {
    showAssistantResult('单条消息最多 12,000 个字符，请分段处理。大段原文也可以先存到「心流」。', null, true);
    paintAssistant();
    return;
  }
  assistantState.busy = true;
  paintAssistant();
  try {
    const reply = await api('/api/assistant', { message, context_id: contextId });
    if (reply.model_issue) throw new Error(reply.model_issue);
    if (fromInput) assistantInput.value = '';
    assistantState.contextId = null;
    showAssistantResult(reply.reply, reply.item);
    if (reply.item) await refresh(true);
  } catch (error) {
    if (!assistantInput.value) assistantInput.value = message;
    showAssistantResult(error.message || '工作台暂未连接。', null, true);
  } finally {
    assistantState.busy = false;
    paintAssistant();
    assistantThread.scrollTop = 0;
  }
}

assistantForm.addEventListener('submit', (event) => {
  event.preventDefault();
  const message = assistantInput.value.trim();
  if (!message || assistantState.busy) return;
  assistantInput.focus();
  sendAssistant(message, true);
});

assistantInput.addEventListener('input', updateAssistantInput);
assistantInput.addEventListener('keydown', (event) => {
  if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
    event.preventDefault();
    if (!assistantSend.disabled) assistantForm.requestSubmit();
  }
});

assistant.addEventListener('click', (event) => {
  const target = event.target.closest('[data-action]');
  switch (target?.dataset.action) {
    case 'assistant-tool':
      setAssistantPanel(assistantPanel.hidden);
      break;
    case 'assistant-close-panel':
      setAssistantPanel(false);
      assistantTool.focus();
      break;
    case 'assistant-clear-context':
      openAssistant(null);
      break;
    case 'assistant-example':
      assistantInput.value = target.textContent;
      updateAssistantInput();
      assistantInput.focus();
      break;
    case 'assistant-open-item':
      event.preventDefault();
      location.hash = target.hash;
      setAssistantPanel(false);
      break;
  }
});

assistant.addEventListener('keydown', (event) => {
  if (event.key === 'Escape' && !assistantPanel.hidden && !event.isComposing) {
    setAssistantPanel(false);
    assistantTool.focus();
  }
});

let modelPresets = {};
let configuredModel = {};
let modelSettingsBusy = false;
const vaultForm = document.querySelector('#vault-settings-form');
const vaultStatus = document.querySelector('#vault-status');

function modelSettingsDialog() {
  return document.querySelector('#model-settings-dialog');
}

function modelMessage(message, error = false) {
  const box = document.querySelector('#model-settings-result');
  box.textContent = message;
  box.hidden = !message;
  box.classList.toggle('error', error);
}

function fillModelSettings(info) {
  modelPresets = info.presets || {};
  configuredModel = info;
  const form = document.querySelector('#model-settings-form');
  form.elements.base_url.value = info.base_url || '';
  form.elements.model.value = info.model || '';
  form.elements.api_key.value = '';
  form.elements.clear_key.checked = false;
  const picker = document.querySelector('#model-preset');
  picker.replaceChildren(new Option('自定义 OpenAI 兼容接口', 'compatible'));
  for (const [key, preset] of Object.entries(modelPresets)) picker.add(new Option(preset.label, key));
  picker.value = info.preset || 'compatible';
  updateModelHints(form);
  document.querySelector('[data-action="model-reset"]').hidden = !info.saved;
  assistantState.status = info.status;
  paintAssistant();
}

function updateModelHints(form) {
  const preset = modelPresets[document.querySelector('#model-preset').value];
  const sameAddress = (configuredModel.base_url || '') === form.elements.base_url.value.trim().replace(/\/+$/, '');
  const existing = sameAddress && configuredModel.has_key;
  document.querySelector('#model-preset-hint').textContent = preset?.hint || '填写兼容接口地址和模型名。';
  document.querySelector('#model-clear-key-label').hidden = !existing;
  document.querySelector('#model-key-hint').textContent = existing ? '已有密钥，同一接口留空可沿用。' : '密钥保存在这台电脑。';
}

async function runModelSettings(operation) {
  if (modelSettingsBusy) return;
  const form = document.querySelector('#model-settings-form');
  modelSettingsBusy = true;
  const controls = form.querySelectorAll('button, input, select');
  controls.forEach((control) => { control.disabled = true; });
  try { await operation(form); }
  catch (error) { modelMessage(error.message, true); }
  finally {
    modelSettingsBusy = false;
    controls.forEach((control) => { control.disabled = false; });
  }
}

function openModelSettings() {
  const dialog = modelSettingsDialog();
  document.querySelector('#model-settings-form').reset();
  modelMessage('正在读取设置…');
  if (!dialog.open) dialog.showModal();
  runModelSettings(async () => {
    const info = await api('/api/assistant/settings');
    fillModelSettings(info);
    modelMessage(info.source ? `当前来源 · ${info.source}` : '填入模型信息后，可以先测试连接。');
  });
  runVaultSettings(async (input) => {
    const { vault } = await api('/api/settings');
    input.value = vault.vault;
    paintVaultStatus(vault);
  });
}

function paintVaultStatus(vault) {
  vaultStatus.className = `vault-status ${vault.configured ? 'vault-ok' : 'vault-warn'}`;
  vaultStatus.textContent = vault.configured ? '知识库已就绪' : '请选择包含 CLAUDE.md 的目录。';
}

async function runVaultSettings(operation) {
  const input = vaultForm.elements.vault;
  const submit = vaultForm.querySelector('button');
  if (input.disabled) return;
  input.disabled = submit.disabled = true;
  vaultStatus.className = 'vault-status';
  vaultStatus.textContent = '正在更新…';
  try { await operation(input); }
  catch (error) {
    vaultStatus.classList.add('vault-error');
    vaultStatus.textContent = error.message;
  } finally {
    input.disabled = submit.disabled = false;
  }
}

function modelDraft(form) {
  return { base_url: form.elements.base_url.value, model: form.elements.model.value,
    api_key: form.elements.api_key.value, clear_key: form.elements.clear_key.checked };
}

document.querySelector('#model-preset').addEventListener('change', (event) => {
  const form = event.target.form;
  const preset = modelPresets[event.target.value];
  if (preset) {
    form.elements.base_url.value = preset.base_url;
    form.elements.model.value = preset.model;
    form.elements.api_key.value = '';
    form.elements.clear_key.checked = false;
  }
  updateModelHints(form);
  modelMessage('');
});

document.querySelector('#model-base-url').addEventListener('input', (event) => updateModelHints(event.target.form));

document.querySelector('#model-settings-form').addEventListener('submit', (event) => {
  event.preventDefault();
  runModelSettings(async (form) => {
    modelMessage('正在保存…');
    const info = await api('/api/assistant/settings', modelDraft(form));
    fillModelSettings(info);
    modelMessage(info.status.configured ? '已保存，助理会使用该模型。' : `已保存。${info.status.detail || '需要先启动模型服务。'}`);
  });
});

vaultForm.addEventListener('submit', (event) => {
  event.preventDefault();
  runVaultSettings(async (input) => {
    const vault = await api('/api/settings/vault', { vault: input.value.trim() });
    input.value = vault.vault;
    paintVaultStatus(vault);
    await loadKnowledgeNotes();
    if (route().page === 'knowledge') render();
  });
});

modelSettingsDialog().addEventListener('close', () => {
  document.querySelector('#model-key').value = '';
});

document.addEventListener('click', (event) => {
  const button = event.target.closest('[data-action^="model-"]');
  if (!button) return;
  if (button.dataset.action === 'model-settings') openModelSettings();
  if (button.dataset.action === 'model-test') {
    const form = button.form || document.querySelector('#model-settings-form');
    if (!form.reportValidity()) return;
    runModelSettings(async (settings) => {
      modelMessage('正在发一条简短消息测试连接…');
      const result = await api('/api/assistant/settings/test', modelDraft(settings));
      modelMessage(`连接通过 · ${result.model}`);
    });
  }
  if (button.dataset.action === 'model-reset') {
    runModelSettings(async () => {
      const info = await api('/api/assistant/settings/reset', {});
      fillModelSettings(info);
      modelMessage(info.status.configured ? `已恢复自动配置 · ${info.status.label}` : '已恢复自动发现。');
    });
  }
});

window.addEventListener('DOMContentLoaded', checkAssistantModel);

let flowSnapshot = '';
let flowLoadSequence = 0;
const flowGuides = new WeakMap();
const flowGuideRequests = new WeakSet();

function flowPage() {
  flowSnapshot = '';
  return `<section class="list-page flow-page">
    <header class="page-heading"><span class="section-icon purple">${icon('bulb')}</span><div>
      <h1>心流</h1><p>把看到的好内容和突然想到的思路，用自己的话留一遍。</p>
    </div></header>
    <form id="flow-form" class="panel fields flow-card">
      <label class="field">你的复述 <textarea name="reflection" rows="4" maxlength="12000" required placeholder="我看到或想到了什么？为什么有用？它能解决什么问题？"></textarea><small>可以用腾讯输入法、豆包输入法等直接语音输入。AI 助理会读取复述和追问回答，链接及附带原文保留在本机。</small></label>
      <details><summary>附上来源或原文</summary><div class="fields flow-source">
        <label class="field">文章或视频链接 <input name="source" type="url" maxlength="2000" placeholder="https://"></label>
        <label class="field">原文、提示词或摘录 <textarea name="excerpt" maxlength="200000" rows="3"></textarea></label>
      </div></details>
      <section id="flow-guide" class="fields flow-guide" aria-label="AI 快捷助理" hidden>
        <div id="flow-questions" class="fields"></div>
        <div class="flow-actions"><button type="button" class="button primary" data-flow-guide="preview">生成整理稿</button><button type="button" class="button secondary" data-flow-guide="cancel">退出追问</button></div>
        <div id="flow-preview" class="flow-preview" hidden></div>
      </section>
      <div class="flow-actions">
        <button type="button" class="button primary" data-flow-guide="start">${icon('bulb')}AI 快捷助理</button>
        <button type="submit" class="button secondary">直接保存</button>
        <span id="flow-save-status" role="status"></span>
      </div>
    </form>
    <section aria-labelledby="flow-log-heading">
      <div class="flow-actions flow-log-heading"><h2 id="flow-log-heading">心流日志</h2><button type="button" class="button secondary" data-flow-action="retry">刷新整理</button></div>
      <p id="flow-log-status" role="status"></p>
      <div id="flow-log" aria-busy="true">正在读取心流…</div>
    </section>
  </section>`;
}

function flowEntry(entry) {
  const summary = entry.summary;
  const hour = new Intl.DateTimeFormat('zh-CN', { timeZone: 'Asia/Shanghai', hour: '2-digit', minute: '2-digit', hour12: false })
    .format(new Date(entry.created_at));
  const title = summary?.title || entry.reflection.split('\n')[0].slice(0, 72);
  return `<details class="panel flow-card flow-entry" id="flow-${entry.id}">
    <summary><time datetime="${escapeHtml(entry.created_at)}">${hour}</time> <strong>${escapeHtml(title)}</strong></summary>
    ${summary ? flowSummary(summary) : `<p class="flow-muted">${escapeHtml(entry.error || '原话已保存，等待 AI 提炼。')}</p>`}
    <h4>我的原话</h4><p class="flow-text">${escapeHtml(entry.reflection)}</p>
    ${entry.interview?.length ? `<details><summary>追问与回答</summary>${entry.interview.map(pair =>
      `<h4>${escapeHtml(pair.question)}</h4><p class="flow-text">${escapeHtml(pair.answer || '已跳过')}</p>`).join('')}</details>` : ''}
    ${entry.source ? `<a class="flow-link" href="${escapeHtml(entry.source)}" target="_blank" rel="noopener noreferrer">打开来源</a>` : ''}
    ${entry.excerpt ? `<details><summary>原文或提示词</summary><p class="flow-text">${escapeHtml(entry.excerpt)}</p></details>` : ''}
    <div class="flow-actions">
      ${entry.idea_id ? `<a class="button secondary" href="#idea/${entry.idea_id}">打开选题</a>` : `<button type="button" class="button secondary" data-flow-action="idea" data-entry="${entry.id}">转为选题</button>`}
      ${entry.knowledge_path ? `<a class="button secondary" href="#knowledge/${encodeURIComponent(entry.knowledge_path)}">打开知识笔记</a>` : `<button type="button" class="button secondary" data-flow-action="knowledge" data-entry="${entry.id}">沉淀到知识库</button>`}
      <a class="flow-link" href="/api/flow/document?id=${entry.id}" download>下载 Markdown</a>
      <a class="flow-link" href="#flow/${entry.id}">此条链接</a>
    </div>
    <p class="flow-entry-status" role="status"></p>
  </details>`;
}

function revealFlowEntry(id) {
  if (!/^[a-f0-9]{32}$/.test(id || '')) return;
  const entry = document.getElementById(`flow-${id}`);
  if (!entry) return;
  entry.open = true;
  entry.scrollIntoView({ block: 'nearest' });
}

async function loadFlow() {
  const log = document.getElementById('flow-log');
  if (!log) return;
  const sequence = ++flowLoadSequence;
  try {
    const data = await api('/api/flow');
    if (!log.isConnected || sequence !== flowLoadSequence) return;
    const snapshot = JSON.stringify(data);
    if (snapshot === flowSnapshot) return;
    flowSnapshot = snapshot;
    const open = new Set([...log.querySelectorAll('.flow-entry[open]')].map(entry => entry.id));
    const groups = new Map();
    for (const entry of data.entries) {
      if (!groups.has(entry.day)) groups.set(entry.day, []);
      groups.get(entry.day).push(entry);
    }
    const digests = new Map(data.days.map(day => [day.day, day.digest]));
    log.innerHTML = [...groups].map(([day, entries]) => `<section class="flow-day">
      <h3><time datetime="${day}">${day}</time> <span>${entries.length} 条</span></h3>
      ${digests.has(day) ? `<details class="panel flow-card flow-digest" open><summary>每日整理</summary><p class="flow-text">${escapeHtml(digests.get(day))}</p></details>` : ''}
      ${entries.map(flowEntry).join('')}
    </section>`).join('') || '<div class="panel flow-card flow-muted">还没有心流。可以先说说今天看到的一件有用的事。</div>';
    for (const id of open) {
      const entry = document.getElementById(id);
      if (entry) entry.open = true;
    }
    if (!open.has(`flow-${route().id}`)) revealFlowEntry(route().id);
  } catch (error) {
    if (log.isConnected && !flowSnapshot) log.textContent = error.message;
  } finally {
    if (sequence === flowLoadSequence) log.setAttribute('aria-busy', 'false');
  }
}

function flowSummary(summary) {
  return `<div class="flow-result">
    <h4>核心收获</h4><p>${escapeHtml(summary.insight)}</p>
    ${summary.use ? `<h4>可以怎么用</h4><p>${escapeHtml(summary.use)}</p>` : ''}
    <div class="flow-actions">${summary.tags.map(tag => `<span class="chip purple">${escapeHtml(tag)}</span>`).join('')}</div>
  </div>`;
}

function flowCaptureValues(form) {
  return Object.fromEntries(new FormData(form));
}

function flowInterview(form, guide) {
  return [...form.querySelectorAll('[data-flow-answer]')].map((field, index) => ({
    question: guide.questions[index], answer: field.value.trim(),
  }));
}

function clearFlowPreview(form) {
  const preview = form.querySelector('#flow-preview');
  const submit = form.querySelector('[type="submit"]');
  preview.hidden = true;
  preview.replaceChildren();
  submit.hidden = flowGuides.has(form);
  submit.textContent = '直接保存';
}

function resetFlowGuide(form) {
  flowGuides.delete(form);
  form.querySelector('#flow-guide').hidden = true;
  form.querySelector('#flow-questions').replaceChildren();
  form.querySelector('[data-flow-guide="start"]').hidden = false;
  clearFlowPreview(form);
}

document.addEventListener('input', event => {
  const field = event.target;
  const form = field.form;
  const guide = form && flowGuides.get(form);
  if (!guide || (field.name !== 'reflection' && !field.hasAttribute('data-flow-answer'))) return;
  if (field.name === 'reflection' && field.value.trim() !== guide.reflection) {
    resetFlowGuide(form);
    form.querySelector('#flow-save-status').textContent = '原话已更改，可以根据新版原话重新追问。';
  } else {
    guide.summary = null;
    clearFlowPreview(form);
  }
});

document.addEventListener('click', async event => {
  const button = event.target.closest('[data-flow-guide]');
  if (!button || button.disabled) return;
  const form = button.form;
  const status = form.querySelector('#flow-save-status');
  const action = button.dataset.flowGuide;
  if (action === 'cancel') {
    resetFlowGuide(form);
    status.textContent = '';
    form.querySelector('[data-flow-guide="start"]').focus();
    return;
  }
  if (flowGuideRequests.has(form)) return;
  const reflection = form.elements.reflection.value.trim();
  if (!reflection) {
    status.textContent = '请先用自己的话说一遍。';
    form.elements.reflection.focus();
    return;
  }
  const guide = flowGuides.get(form);
  const interview = guide ? flowInterview(form, guide) : [];
  if (action === 'preview' && !interview.some(pair => pair.answer)) {
    status.textContent = '先回答至少一个问题，其余可以跳过。';
    form.querySelector('[data-flow-answer]').focus();
    return;
  }
  const submit = form.querySelector('[type="submit"]');
  flowGuideRequests.add(form);
  button.disabled = true;
  submit.disabled = true;
  status.textContent = action === 'start' ? 'AI 正在准备追问…' : 'AI 正在生成整理稿…';
  try {
    const stage = action === 'start' ? 'questions' : 'preview';
    const result = await api('/api/flow/guide', { stage, reflection, interview });
    if (!form.isConnected || reflection !== form.elements.reflection.value.trim() || flowGuides.get(form) !== guide) {
      if (form.isConnected && action === 'start') status.textContent = '原话已更新，可以重新追问。';
      return;
    }
    if (action === 'start') {
      flowGuides.set(form, { reflection, questions: result.questions });
      form.querySelector('#flow-questions').innerHTML = result.questions.map(question =>
        `<label class="field">${escapeHtml(question)}<textarea rows="2" maxlength="4000" data-flow-answer placeholder="可以继续用语音回答"></textarea></label>`).join('');
      form.querySelector('#flow-guide').hidden = false;
      button.hidden = true;
      submit.hidden = true;
      status.textContent = '回答至少一个问题，再生成整理稿。';
      form.querySelector('[data-flow-answer]').focus();
    } else {
      if (JSON.stringify(interview) !== JSON.stringify(flowInterview(form, guide))) {
        status.textContent = '回答有更新，请重新生成整理稿。';
        return;
      }
      guide.summary = result.summary;
      const preview = form.querySelector('#flow-preview');
      preview.innerHTML = `<h3>${escapeHtml(result.summary.title)}</h3>${flowSummary(result.summary)}`;
      preview.hidden = false;
      submit.hidden = false;
      submit.textContent = '保存整理稿';
      preview.tabIndex = -1;
      preview.focus();
      status.textContent = '确认后保存到心流文档。';
    }
  } catch (error) {
    if (flowGuides.get(form) === guide) status.textContent = error.message;
  } finally {
    flowGuideRequests.delete(form);
    button.disabled = false;
    submit.disabled = false;
  }
});

document.addEventListener('submit', async event => {
  const form = event.target;
  if (form.id !== 'flow-form') return;
  event.preventDefault();
  const submit = form.querySelector('button[type=submit]');
  if (submit.disabled || flowGuideRequests.has(form)) return;
  const status = form.querySelector('#flow-save-status');
  const values = flowCaptureValues(form);
  if (!values.reflection.trim()) {
    status.textContent = '请用自己的话复述一下。';
    form.elements.reflection.focus();
    return;
  }
  const guide = flowGuides.get(form);
  if (guide && !guide.summary) {
    status.textContent = '先生成整理稿，再保存。';
    return;
  }
  const data = guide ? { ...values, summary: guide.summary, interview: flowInterview(form, guide) } : values;
  submit.disabled = true;
  const start = form.querySelector('[data-flow-guide="start"]');
  start.disabled = true;
  const inputs = [...form.querySelectorAll('textarea, input, [data-flow-guide="preview"], [data-flow-guide="cancel"]')];
  for (const input of inputs) input.disabled = true;
  try {
    const result = await api('/api/flow', data);
    form.reset();
    resetFlowGuide(form);
    status.textContent = guide ? '已保存到心流文档。' : '已保存，AI 将根据原话提炼。';
    await loadFlow();
    revealFlowEntry(result.id);
  } catch (error) {
    status.textContent = error.message;
  } finally {
    for (const input of inputs) input.disabled = false;
    submit.disabled = false;
    start.disabled = false;
  }
});

document.addEventListener('click', async event => {
  const button = event.target.closest('[data-flow-action]');
  if (!button || button.disabled) return;
  const action = button.dataset.flowAction;
  const status = button.closest('.flow-entry')?.querySelector('.flow-entry-status') || document.getElementById('flow-log-status');
  button.disabled = true;
  try {
    await api(`/api/flow/${action}`, { id: button.dataset.entry });
    if (action === 'idea') refresh(true);
    status.textContent = action === 'retry' ? '已请求 AI 重新检查待整理的记录。' : '已保存。';
    await loadFlow();
  } catch (error) {
    status.textContent = error.message;
  } finally {
    button.disabled = false;
  }
});

setInterval(loadFlow, 5000);

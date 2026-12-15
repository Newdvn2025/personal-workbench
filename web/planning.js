const canvasViews = { task: null, idea: null };
let canvasDrag = null;
let canvasSelected = null;
const reports = new Map();
let reportDate = '';
let reportBusy = false;

function canvasPage(kind) {
  return `<section class="list-page">
    <header class="work-heading"><div><h1>${kind === 'task' ? '任务画板' : '选题画板'}</h1>
      <p>拖卡片标题移动位置。拖右侧「连线」到另一张卡片，或依次点击两个连接点。</p></div>
      <a class="button secondary" href="#${kind}">返回${kind === 'task' ? '任务' : '选题库'}</a></header>
    <div class="panel canvas-scroll" tabindex="0" aria-label="自由画板"><div class="canvas-stage" data-canvas-kind="${kind}">
      <canvas class="canvas-lines" aria-hidden="true"></canvas>
    </div></div><div class="canvas-connections" aria-label="已连接卡片"></div>
  </section>`;
}

function canvasGroup(item) {
  return item.kind === 'task' ? TASK_LANES[item.lane].label : item.column || '待归类';
}

async function mountCanvas(kind, scroll = [0, 0]) {
  const stage = document.querySelector('.canvas-stage');
  try {
    canvasViews[kind] ||= await api(`/api/canvas?kind=${kind}`);
    if (!stage?.isConnected) return;
    const entries = state.items.filter(item => item.kind === kind);
    const groups = kind === 'task' ? Object.values(TASK_LANES).map(lane => lane.label) : [...state.ideaColumns, '待归类'];
    const positions = new Map(canvasViews[kind].nodes.map(node => [node.id, node]));
    groups.forEach((name, group) => {
      const x = 20 + group * 258;
      const heading = document.createElement('h2');
      heading.textContent = name;
      heading.className = 'canvas-group';
      heading.style.left = x + 'px';
      stage.append(heading);
      entries.filter(item => canvasGroup(item) === name).forEach((item, index) => {
        const node = positions.get(item.id) || { x, y: 60 + index * 100 };
        const card = document.createElement('article');
        card.className = 'canvas-card panel';
        card.dataset.id = item.id;
        placeCanvasCard(card, node.x, node.y);
        card.innerHTML = `<button type="button" class="canvas-handle" aria-label="移动卡片" title="拖动或用方向键移动">⠿</button>
          <div><a href="${itemHref(item)}" title="${escapeHtml(item.title)}">${escapeHtml(item.title)}</a>
          <small>${escapeHtml(name)} · ${KINDS[kind].statuses[item.status][0]}</small></div>
          <button type="button" class="canvas-port" aria-label="连接 ${escapeHtml(item.title)}" aria-pressed="${canvasSelected?.id === item.id}" title="连线">＋</button>`;
        stage.append(card);
      });
    });
    stage.style.minWidth = (groups.length * 258 + 20) + 'px';
    if (!entries.length) stage.insertAdjacentHTML('beforeend', '<p class="canvas-empty">添加记录后，卡片会出现在对应分组。</p>');
    sizeCanvas(stage);
    const viewport = stage.parentElement;
    [viewport.scrollLeft, viewport.scrollTop] = scroll;
    drawCanvas(stage);
    renderConnections(stage);
  } catch (error) {
    if (stage?.isConnected) stage.textContent = error.message;
  }
}

function placeCanvasCard(card, x, y) {
  card.style.left = x + 'px';
  card.style.top = y + 'px';
}

function sizeCanvas(stage) {
  const cards = [...stage.querySelectorAll('.canvas-card')];
  stage.style.width = Math.max(680, ...cards.map(card => card.offsetLeft + 260)) + 'px';
  stage.style.height = Math.max(480, ...cards.map(card => card.offsetTop + 105)) + 'px';
}

function drawCanvas(stage, pointer) {
  // Draw only the visible viewport to keep large boards responsive.
  const canvas = stage.querySelector('canvas');
  const view = stage.parentElement;
  canvas.style.left = view.scrollLeft + 'px';
  canvas.style.top = view.scrollTop + 'px';
  const ratio = window.devicePixelRatio || 1;
  const width = view.clientWidth;
  const height = view.clientHeight;
  canvas.style.width = width + 'px';
  canvas.style.height = height + 'px';
  canvas.width = width * ratio;
  canvas.height = height * ratio;
  const context = canvas.getContext('2d');
  context.scale(ratio, ratio);
  context.translate(-view.scrollLeft, -view.scrollTop);
  context.strokeStyle = getComputedStyle(stage).getPropertyValue('--purple').trim();
  context.lineWidth = 2;
  const cards = new Map([...stage.querySelectorAll('.canvas-card')].map(card => [card.dataset.id, card]));
  const point = card => [card.offsetLeft + card.offsetWidth - 15, card.offsetTop + card.offsetHeight / 2];
  function line(a, b) {
    const bend = Math.max(36, Math.abs(b[0] - a[0]) * .45);
    context.beginPath();
    context.moveTo(...a);
    context.bezierCurveTo(a[0] + bend, a[1], b[0] + bend, b[1], ...b);
    context.stroke();
  }
  for (const edge of canvasViews[stage.dataset.canvasKind]?.edges || []) {
    if (cards.has(edge.source) && cards.has(edge.target)) line(point(cards.get(edge.source)), point(cards.get(edge.target)));
  }
  if (pointer && cards.has(pointer.id)) line(point(cards.get(pointer.id)), [pointer.x, pointer.y]);
}

function renderConnections(stage) {
  const panel = stage.parentElement.nextElementSibling;
  const edges = canvasViews[stage.dataset.canvasKind].edges;
  panel.innerHTML = edges.length ? `<details><summary>查看或移除连线（${edges.length}）</summary>${edges.map(edge => {
    const a = itemById(edge.source);
    const b = itemById(edge.target);
    return a && b ? `<div class="flow-actions"><span>${escapeHtml(a.title)} ↔ ${escapeHtml(b.title)}</span>
      <button class="button quiet" data-edge-source="${a.id}" data-edge-target="${b.id}">移除</button></div>` : '';
  }).join('')}</details>` : '';
}

async function canvasMutation(stage, action, source, values) {
  const kind = stage.dataset.canvasKind;
  try {
    await api('/api/canvas', { kind, action, source, ...values });
    canvasViews[kind] = await api(`/api/canvas?kind=${kind}`);
  } catch (error) {
    announce(error.message, false);
  }
  if (stage.isConnected) render();
}

document.addEventListener('pointerdown', event => {
  const handle = event.target.closest('.canvas-handle, .canvas-port');
  if (!handle || event.button !== 0 || canvasDrag) return;
  const card = handle.closest('.canvas-card');
  const stage = card.closest('.canvas-stage');
  const rect = stage.getBoundingClientRect();
  canvasDrag = { card, stage, handle, x: card.offsetLeft, y: card.offsetTop,
    dx: event.clientX - rect.left, dy: event.clientY - rect.top, pointer: event.pointerId, moved: false };
  handle.setPointerCapture(event.pointerId);
});

document.addEventListener('pointermove', event => {
  const drag = canvasDrag;
  if (!drag || drag.pointer !== event.pointerId) return;
  const { stage, card, handle, x, y, dx, dy } = drag;
  const rect = stage.getBoundingClientRect();
  const currentX = event.clientX - rect.left;
  const currentY = event.clientY - rect.top;
  if (!drag.moved && Math.hypot(currentX - dx, currentY - dy) < 5) return;
  drag.moved = true;
  if (handle.matches('.canvas-port')) drawCanvas(stage, { id: card.dataset.id, x: currentX, y: currentY });
  else {
    placeCanvasCard(card, canvasCoordinate(x + currentX - dx), canvasCoordinate(y + currentY - dy));
    sizeCanvas(stage);
    drawCanvas(stage);
  }
});

const canvasCoordinate = value => Math.max(0, Math.min(30000, Math.round(value)));

function endCanvasDrag(event) {
  const drag = canvasDrag;
  if (!drag || drag.pointer !== event.pointerId) return;
  canvasDrag = null;
  const { card, stage, handle } = drag;
  if (!drag.moved) return;
  if (event.type === 'pointercancel') {
    placeCanvasCard(card, drag.x, drag.y);
    sizeCanvas(stage);
    drawCanvas(stage);
    return;
  }
  handle.dataset.dragged = 'true';
  setTimeout(() => { delete handle.dataset.dragged; }, 0);
  if (handle.matches('.canvas-handle')) {
    canvasMutation(stage, 'move', card.dataset.id, { x: card.offsetLeft, y: card.offsetTop });
  } else {
    const target = document.elementFromPoint(event.clientX, event.clientY)?.closest('.canvas-card');
    if (target && target !== card && stage.contains(target)) {
      canvasSelected = null;
      canvasMutation(stage, 'connect', card.dataset.id, { target: target.dataset.id });
    }
    drawCanvas(stage);
  }
}
document.addEventListener('pointerup', endCanvasDrag);
document.addEventListener('pointercancel', endCanvasDrag);
document.addEventListener('scroll', event => {
  const stage = event.target.querySelector?.(':scope > .canvas-stage');
  if (stage) drawCanvas(stage);
}, true);
window.addEventListener('resize', () => {
  const stage = document.querySelector('.canvas-stage');
  if (stage) drawCanvas(stage);
});

document.addEventListener('keydown', event => {
  const delta = { ArrowLeft: [-16, 0], ArrowRight: [16, 0], ArrowUp: [0, -16], ArrowDown: [0, 16] }[event.key];
  if (!delta || !event.target.matches('.canvas-handle')) return;
  event.preventDefault();
  const card = event.target.closest('.canvas-card');
  const id = card.dataset.id;
  canvasMutation(card.closest('.canvas-stage'), 'move', id,
    { x: canvasCoordinate(card.offsetLeft + delta[0]), y: canvasCoordinate(card.offsetTop + delta[1]) })
    .then(() => document.querySelector(`.canvas-card[data-id="${id}"] .canvas-handle`)?.focus());
});

document.addEventListener('click', event => {
  const port = event.target.closest('.canvas-port');
  const stage = document.querySelector('.canvas-stage');
  if (!stage) return;
  if (port && !port.dataset.dragged) {
    const kind = stage.dataset.canvasKind;
    const id = port.closest('.canvas-card').dataset.id;
    const previous = canvasSelected?.kind === kind ? canvasSelected.id : null;
    canvasSelected = previous ? null : { kind, id };
    for (const button of stage.querySelectorAll('.canvas-port')) {
      button.setAttribute('aria-pressed', String(button === port && !previous));
    }
    if (previous && previous !== id) canvasMutation(stage, 'connect', previous, { target: id });
  }
  const remove = event.target.closest('[data-edge-source]');
  if (remove) canvasMutation(stage, 'disconnect', remove.dataset.edgeSource, { target: remove.dataset.edgeTarget });
});

function reportPanel() {
  const today = isoDate.format(new Date());
  return `<section class="panel daily-report"><div class="panel-head"><h2>工作日报</h2>
    <div class="flow-actions"><label>查看日期 <input type="date" id="report-day" value="${reportDate || today}" max="${today}"></label>
    <button type="button" class="button primary" id="report-generate">${icon('bulb')}AI 总结今日报告</button></div></div>
    <div id="report-status" role="status"></div><div id="report-content" class="markdown"></div></section>`;
}

async function loadReport() {
  const content = document.querySelector('#report-content');
  if (!content) return;
  const day = document.querySelector('#report-day').value;
  document.querySelector('#report-generate').disabled = reportBusy;
  try {
    if (!reports.has(day)) reports.set(day, (await api(`/api/daily-report?day=${encodeURIComponent(day)}`)).report);
    if (!content.isConnected || document.querySelector('#report-day').value !== day) return;
    const report = reports.get(day);
    if (report) content.innerHTML = renderMarkdown(report.body);
    else content.textContent = '这一天还没有日报。';
  } catch (error) {
    if (content.isConnected) content.textContent = error.message;
  }
}

document.addEventListener('change', event => {
  if (event.target.id !== 'report-day' || !event.target.value) return;
  reportDate = event.target.value;
  loadReport();
});
document.addEventListener('click', async event => {
  if (!event.target.closest('#report-generate') || reportBusy) return;
  reportBusy = true;
  const status = document.querySelector('#report-status');
  status.textContent = '正在整理今天的工作记录…';
  document.querySelector('#report-generate').disabled = true;
  try {
    const result = await api('/api/daily-report', {});
    reports.set(result.day, result.report);
    reportDate = result.day;
    if (route().page === 'overview') {
      document.querySelector('#report-day').value = result.day;
      document.querySelector('#report-status').textContent = '今日这一份日报已更新。';
      loadReport();
    }
  } catch (error) {
    const current = document.querySelector('#report-status');
    if (current) current.textContent = error.message;
  } finally {
    reportBusy = false;
    const button = document.querySelector('#report-generate');
    if (button) button.disabled = false;
  }
});

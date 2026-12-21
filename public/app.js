/* 领星 MCP 网关管理前端 */
'use strict';

const $ = (sel) => document.querySelector(sel);
const $$ = (sel) => Array.from(document.querySelectorAll(sel));

function toast(msg, ms = 2200) {
  const el = $('#toast');
  el.textContent = msg;
  el.classList.remove('hidden');
  clearTimeout(toast._t);
  toast._t = setTimeout(() => el.classList.add('hidden'), ms);
}

async function api(path, opts = {}) {
  const res = await fetch('/api' + path, {
    headers: { 'Content-Type': 'application/json' },
    ...opts,
    body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
  });
  if (res.status === 401) {
    showLogin();
    throw new Error('未登录');
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `请求失败 (${res.status})`);
  return data;
}

/* ---------- 视图切换 ---------- */

function showLogin() {
  $('#view-login').classList.remove('hidden');
  $('#view-app').classList.add('hidden');
}

function showApp(username) {
  $('#view-login').classList.add('hidden');
  $('#view-app').classList.remove('hidden');
  $('#me-name').textContent = username || '';
  // 加载版本号（从 settings API）
  api('/settings').then((s) => {
    const el = $('#app-version');
    if (el && s.version) el.textContent = `v${s.version}`;
  }).catch(() => {});
  switchPage('tools');
}

function switchPage(name) {
  document.querySelectorAll('.nav-btn').forEach((b) => b.classList.toggle('active', b.dataset.page === name));
  $('#page-tools').classList.toggle('hidden', name !== 'tools');
  $('#page-users').classList.toggle('hidden', name !== 'users');
  $('#page-settings').classList.toggle('hidden', name !== 'settings');
  $('#page-logs').classList.toggle('hidden', name !== 'logs');
  $('#page-billing').classList.toggle('hidden', name !== 'billing');
  // 顶部标题跟随
  const titleMap = { tools: '工具列表', users: '运营用户', settings: '系统设置', logs: '调用统计', billing: '费用分摊' };
  const titleEl = $('#content-title');
  if (titleEl) titleEl.textContent = titleMap[name] ?? '';
  if (name === 'tools') { populateUpstreamFilter().then(() => loadTools()); }
  if (name === 'users') loadUsers();
  if (name === 'settings') loadSettings();
  if (name === 'logs') loadLogs();
  if (name === 'billing') loadBilling();
}

/* ---------- 登录 ---------- */

$('#login-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  $('#login-error').classList.add('hidden');
  try {
    await api('/login', { method: 'POST', body: { username: $('#login-user').value, password: $('#login-pass').value } });
    const me = await api('/me');
    showApp(me.username);
  } catch (err) {
    $('#login-error').textContent = err.message === '未登录' ? '登录失败' : err.message;
    $('#login-error').classList.remove('hidden');
  }
});

$('#btn-logout').addEventListener('click', async () => {
  try { await api('/logout', { method: 'POST' }); } catch {}
  showLogin();
});

document.querySelectorAll('.nav-btn').forEach((b) => b.addEventListener('click', () => switchPage(b.dataset.page)));

/* ---------- 工具列表（含批量选择） ---------- */

const toolState = { q: '', page: 1, pageSize: 50, toolType: '', upstream: '', shopScope: '', enabled: '', total: 0, selected: new Set(), selectFiltered: false };

/** 工具列表页切到时，把后端 upstream 列表灌进筛选 select（带工具数） */
async function populateUpstreamFilter() {
  try {
    const data = await api('/upstreams');
    const sel = $('#tool-upstream-filter');
    const cur = toolState.upstream;
    sel.innerHTML = '<option value="">全部上游</option>' +
      data.items.map((u) => `<option value="${u.id}" ${cur === u.id ? 'selected' : ''}>${escapeHtml(u.name)} (${u.tool_count})</option>`).join('');
  } catch (e) { /* ignore */ }
}

function toolKey(upstream, toolId) { return `${upstream}::${toolId}`; }

function updateBatchBar() {
  const n = toolState.selected.size;
  const bar = $('#batch-bar');
  if (n === 0 && !toolState.selectFiltered) {
    bar.classList.add('hidden');
    return;
  }
  bar.classList.remove('hidden');
  let txt = `已选 ${n} 个`;
  if (toolState.selectFiltered) txt += `（含全部搜索结果：${toolState.total} 个）`;
  $('#batch-info').textContent = txt;
  const pageIds = $$('#tools-tbody input.row-chk').map((c) => toolKey(c.dataset.upstream, c.dataset.id));
  $('#chk-all-page').checked = pageIds.length > 0 && pageIds.every((id) => toolState.selected.has(id));
}

async function loadTools() {
  const params = new URLSearchParams({ q: toolState.q, page: toolState.page, page_size: toolState.pageSize });
  if (toolState.toolType) params.set('tool_type', toolState.toolType);
  if (toolState.upstream) params.set('upstream', toolState.upstream);
  if (toolState.shopScope) params.set('shop_scope', toolState.shopScope);
  if (toolState.enabled !== '') params.set('enabled', toolState.enabled);
  const data = await api('/tools?' + params);
  toolState.total = data.total;
  $('#page-info').textContent = `共 ${data.total} 个工具 · 第 ${toolState.page} / ${Math.max(1, Math.ceil(data.total / toolState.pageSize))} 页`;
  const tbody = $('#tools-tbody');
  tbody.innerHTML = '';
  for (const t of data.items) {
    const tr = document.createElement('tr');

    const td0 = document.createElement('td');
    const chk = document.createElement('input');
    chk.type = 'checkbox';
    chk.className = 'row-chk';
    chk.dataset.id = t.tool_id;
    chk.dataset.upstream = t.upstream;
    const key = toolKey(t.upstream, t.tool_id);
    chk.checked = toolState.selected.has(key);
    chk.addEventListener('change', () => {
      if (chk.checked) toolState.selected.add(key);
      else {
        toolState.selected.delete(key);
        toolState.selectFiltered = false;
      }
      updateBatchBar();
    });
    td0.appendChild(chk);

    const td1 = document.createElement('td');
    td1.innerHTML = `<code>${escapeHtml(t.tool_id)}</code>`;
    if (t.has_schema) {
      const s = document.createElement('div');
      s.className = 'muted';
      s.style.fontSize = '11px';
      s.textContent = 'Schema ✓';
      td1.appendChild(s);
    }

    const tdUp = document.createElement('td');
    const upstreamLabels = {
      lingxing: { label: '领星', cls: 'ok' },
      xiyou: { label: '西柚', cls: 'caller' },
      sif: { label: 'SIF', cls: 'warn' },
      nocodb: { label: 'NocoDB', cls: 'warn' },
    };
    const upInfo = upstreamLabels[t.upstream] ?? { label: t.upstream, cls: '' };
    tdUp.innerHTML = `<span class="tag ${upInfo.cls}" title="上游服务商">${escapeHtml(upInfo.label)}</span>`;

    const td2 = document.createElement('td');
    td2.innerHTML = `<b>${escapeHtml(t.name)}</b>`;
    if (t.description) {
      const d = document.createElement('span');
      d.className = 'desc';
      d.textContent = t.description;
      d.title = t.description;
      td2.appendChild(d);
    }

    const td3 = document.createElement('td');
    if (t.tool_type === 'write') td3.innerHTML = '<span class="tag warn">write</span>';
    else if (t.tool_type === 'read') td3.innerHTML = '<span class="tag ok">read</span>';
    else td3.innerHTML = '<span class="muted">-</span>';

    // 数据维度列：基于 sync 时自动计算的 shop_scope_suggest（schema 是否声明店铺字段）。
    // 店铺维度 = 调用须带白名单内店铺参数；全局数据 = 无店铺字段，受限运营默认被
    // shop_unreviewed 拦截，确需开放才在「店铺隔离」里设 global_safe（例外清单）。
    const tdDim = document.createElement('td');
    if (t.shop_scope_suggest === 'shop_scoped') {
      tdDim.innerHTML = '<span class="tag ok" title="schema 声明了店铺字段：调用必须携带用户店铺白名单内的店铺参数">店铺维度</span>';
    } else if (t.shop_scope_suggest === 'global_safe') {
      tdDim.innerHTML = '<span class="tag" style="color:#7c3aed;border-color:#7c3aed" title="schema 无店铺字段，返回全 ERP 级数据（产品库/供应商/汇率等）。受限运营默认不可调（shop_unreviewed），确需开放才设为 global_safe">全局数据</span>';
    } else {
      tdDim.innerHTML = '<span class="muted" title="尚未同步 schema 或建议值未生成，重新执行一次工具同步即可">-</span>';
    }

    const tdScope = document.createElement('td');
    const sel = document.createElement('select');
    sel.style.width = '100px';
    sel.style.fontSize = '12px';
    sel.title = '店铺隔离范围。unreviewed=未审核，shop_scoped=必须带店铺参数，global_safe=全 ERP 级';
    const scopeLabels = {
      unreviewed: { text: '未审核', color: '#d97706' },
      shop_scoped: { text: '店铺隔离', color: '#2563eb' },
      global_safe: { text: '全局安全', color: '#059669' },
    };
    for (const [val, lbl] of Object.entries(scopeLabels)) {
      const opt = document.createElement('option');
      opt.value = val; opt.textContent = lbl.text;
      if ((t.shop_scope || 'unreviewed') === val) opt.selected = true;
      sel.appendChild(opt);
    }
    sel.addEventListener('change', async () => {
      try {
        await api(`/tools/${encodeURIComponent(t.upstream)}/${encodeURIComponent(t.tool_id)}`, {
          method: 'PATCH',
          body: { shop_scope: sel.value },
        });
        toast(`已标记为「${scopeLabels[sel.value].text}」`);
      } catch (e) { toast(e.message); sel.value = t.shop_scope || 'unreviewed'; }
    });
    tdScope.appendChild(sel);
    // 建议值（sync 自动生成的）：只提示，不允许点击自动采纳
    // 评审指出：global_safe 的建议只表示"schema 里没认出店铺字段"，
    // 不能证明工具不返回跨店数据（sid_list 类工具就是这种情况）。
    // 管理员必须自己判断后手动选择。
    if (t.shop_scope_suggest && t.shop_scope_suggest !== (t.shop_scope || 'unreviewed')) {
      const hint = document.createElement('div');
      hint.style.fontSize = '10px'; hint.style.marginTop = '2px';
      hint.style.color = '#d97706';
      hint.textContent = `建议: ${scopeLabels[t.shop_scope_suggest]?.text || t.shop_scope_suggest}（需手动确认）`;
      tdScope.appendChild(hint);
    }

    const td4 = document.createElement('td');
    td4.innerHTML = t.enabled
      ? '<span class="tag ok" title="已启用">● 启用</span>'
      : '<span class="tag no" title="已停用">○ 停用</span>';

    const td5 = document.createElement('td');
    const toggle = document.createElement('button');
    toggle.className = `btn small ${t.enabled ? 'ghost' : 'primary'}`;
    toggle.textContent = t.enabled ? '停用' : '启用';
    toggle.onclick = async () => {
      try {
        await api(`/tools/${encodeURIComponent(t.tool_id)}/enabled`, {
          method: 'PUT',
          body: { enabled: !t.enabled, upstream: t.upstream },
        });
        loadTools();
      } catch (e) { toast(e.message); }
    };
    const detail = document.createElement('button');
    detail.className = 'btn small ghost';
    detail.textContent = '详情';
    detail.style.marginLeft = '6px';
    detail.onclick = () => showToolDetail(t.upstream, t.tool_id);
    td5.append(toggle, detail);

    tr.append(td0, td1, tdUp, td2, td3, tdDim, tdScope, td4, td5);
    tbody.appendChild(tr);
  }
  if (!data.items.length) {
    tbody.innerHTML = '<tr><td colspan="9" style="text-align:center;color:var(--muted);padding:30px">暂无数据，点击右上角「同步工具」从上游拉取</td></tr>';
  }
  updateBatchBar();
}

$('#btn-search').addEventListener('click', () => {
  toolState.q = $('#tool-search').value.trim();
  toolState.toolType = $('#tool-type-filter').value;
  toolState.upstream = $('#tool-upstream-filter').value;
  toolState.shopScope = $('#tool-shop-scope-filter').value;
  toolState.enabled = $('#tool-enabled-filter').value;
  toolState.page = 1;
  toolState.selected.clear(); toolState.selectFiltered = false; updateBatchBar();
  loadTools().catch((e) => toast(e.message));
});
$('#tool-search').addEventListener('keydown', (e) => { if (e.key === 'Enter') $('#btn-search').click(); });
$('#tool-type-filter').addEventListener('change', () => $('#btn-search').click());
$('#tool-upstream-filter').addEventListener('change', () => $('#btn-search').click());
$('#tool-shop-scope-filter').addEventListener('change', () => $('#btn-search').click());
$('#tool-enabled-filter').addEventListener('change', () => $('#btn-search').click());
$('#btn-prev').addEventListener('click', () => {
  if (toolState.page > 1) { toolState.page--; loadTools().catch((e) => toast(e.message)); }
});
$('#btn-next').addEventListener('click', () => {
  if (toolState.page * toolState.pageSize < toolState.total) { toolState.page++; loadTools().catch((e) => toast(e.message)); }
});

$('#chk-all-page').addEventListener('change', (e) => {
  const checked = e.target.checked;
  $$('#tools-tbody input.row-chk').forEach((c) => {
    c.checked = checked;
    const key = toolKey(c.dataset.upstream, c.dataset.id);
    if (checked) toolState.selected.add(key);
    else toolState.selected.delete(key);
  });
  if (!checked) toolState.selectFiltered = false;
  updateBatchBar();
});

$('#btn-select-filtered').addEventListener('click', async () => {
  // 把所有页的 (upstream, tool_id) 拉全（最多 2000）
  for (let page = 1; page <= 40; page++) {
    const params = new URLSearchParams({ q: toolState.q, page, page_size: 50 });
    if (toolState.toolType) params.set('tool_type', toolState.toolType);
    if (toolState.upstream) params.set('upstream', toolState.upstream);
    if (toolState.shopScope) params.set('shop_scope', toolState.shopScope);
    if (toolState.enabled !== '') params.set('enabled', toolState.enabled);
    const d = await api('/tools?' + params);
    for (const it of d.items) toolState.selected.add(toolKey(it.upstream, it.tool_id));
    if (page * 50 >= d.total) break;
  }
  toolState.selectFiltered = true;
  $$('#tools-tbody input.row-chk').forEach((c) => (c.checked = true));
  $('#chk-all-page').checked = true;
  updateBatchBar();
});

$('#btn-clear-select').addEventListener('click', () => {
  toolState.selected.clear();
  toolState.selectFiltered = false;
  $$('#tools-tbody input.row-chk').forEach((c) => (c.checked = false));
  $('#chk-all-page').checked = false;
  updateBatchBar();
});

async function batchApply(enabled) {
  try {
    const body = toolState.selectFiltered
      ? { all: true, q: toolState.q, upstream: toolState.upstream, filter_enabled: toolState.enabled, enabled }
      : {
          items: [...toolState.selected].map((k) => {
            const i = k.indexOf('::');
            return { upstream: k.slice(0, i), tool_id: k.slice(i + 2) };
          }),
          enabled,
        };
    const r = await api('/tools/batch-enabled', { method: 'POST', body });
    toast(`已${enabled ? '启用' : '停用'} ${r.changed} 个工具`);
    toolState.selected.clear();
    toolState.selectFiltered = false;
    loadTools();
  } catch (e) { toast(e.message); }
}
$('#btn-batch-enable').addEventListener('click', () => batchApply(true));
$('#btn-batch-disable').addEventListener('click', () => batchApply(false));

$('#batch-shop-scope').addEventListener('change', async () => {
  const sel = $('#batch-shop-scope');
  const scope = sel.value;
  if (!scope) return;
  // 如果选了"选中全部搜索结果"，selected 里可能只有当前页，
  // 需要用搜索条件重新拉全量 tool_id 列表再批量提交
  let items;
  if (toolState.selectFiltered) {
    // 用 search 条件拉全部 tool_ids（只取 upstream + tool_id 两列）
    const params = new URLSearchParams({ q: toolState.q, page: '1', page_size: '500' });
    if (toolState.toolType) params.set('tool_type', toolState.toolType);
    if (toolState.upstream) params.set('upstream', toolState.upstream);
    if (toolState.shopScope) params.set('shop_scope', toolState.shopScope);
    const r = await api('/tools?' + params);
    items = r.items.map((t) => ({ upstream: t.upstream, tool_id: t.tool_id }));
    // 如果还有更多页，提示手动处理
    if (r.total > toolState.pageSize) {
      toast(`共 ${r.total} 个，一次性处理前 ${toolState.pageSize} 个。建议缩小搜索条件分批处理。`);
    }
  } else {
    items = [...toolState.selected].map((key) => {
      const [upstream, tool_id] = key.split('::');
      return { upstream, tool_id };
    });
  }
  if (items.length === 0) { toast('请先勾选工具'); sel.value = ''; return; }
  const scopeLabels = { unreviewed: '未审核', shop_scoped: '店铺隔离', global_safe: '全局安全' };
  if (!confirm(`确定把 ${items.length} 个工具统一标记为「${scopeLabels[scope]}」？`)) { sel.value = ''; return; }
  try {
    const r = await api('/tools/batch-shop-scope', { method: 'POST', body: { shop_scope: scope, items } });
    toast(`批量审核完成：${r.ok_count} 成功 / ${r.fail_count} 失败`);
    sel.value = '';
    toolState.selected.clear();
    toolState.selectFiltered = false;
    updateBatchBar();
    loadTools();
  } catch (e) { toast(e.message); }
});

$('#btn-sync').addEventListener('click', async () => {
  const btn = $('#btn-sync');
  btn.disabled = true;
  btn.textContent = '同步中…';
  $('#sync-status').textContent = '正在从上游拉取工具清单与 Schema，请稍候…';
  try {
    const r = await api('/tools/sync', { method: 'POST' });
    $('#sync-status').textContent = `上次同步：${new Date().toLocaleString()}`;
    const errUps = r.results ? Object.entries(r.results).filter(([, v]) => v.errors && v.errors.length) : [];
    const errText = errUps.length ? ` ⚠️ ${errUps.map(([k, v]) => `${k}: ${String(v.errors[0]).slice(0, 60)}`).join('；')}` : '';
    toast(`同步完成：清单 ${r.total_listed}，入库 ${r.synced}，缺 Schema ${r.schema_missing}，失败 ${r.failed}（${(r.duration_ms / 1000).toFixed(1)}s）${errText}`);
    loadTools().catch(() => {});
  } catch (e) {
    $('#sync-status').textContent = '';
    toast(e.message);
  } finally {
    btn.disabled = false;
    btn.textContent = '同步工具';
  }
});

async function showToolDetail(upstream, toolId) {
  try {
    const qs = upstream ? `?upstream=${encodeURIComponent(upstream)}` : '';
    const t = await api('/tools/' + encodeURIComponent(toolId) + qs);
    $('#modal-title').textContent = `${t.upstream}/${t.tool_id}（暴露名: ${t.exposed_name}）`;
    $('#modal-body').textContent = JSON.stringify(t.input_schema ?? { note: '无 Schema，参数以 {type: object} 兜底' }, null, 2);
    $('#modal-mask').classList.remove('hidden');
  } catch (e) { toast(e.message); }
}
$('#modal-close').addEventListener('click', () => $('#modal-mask').classList.add('hidden'));
$('#modal-mask').addEventListener('click', (e) => { if (e.target === $('#modal-mask')) $('#modal-mask').classList.add('hidden'); });

/* ---------- 运营用户 ---------- */

async function loadUsers() {
  const data = await api('/users');
  const tbody = $('#users-tbody');
  tbody.innerHTML = '';
  for (const u of data.items) {
    const tr = document.createElement('tr');

    const td1 = document.createElement('td');
    td1.innerHTML = `<b>${escapeHtml(u.username)}</b>`;

    const td2 = document.createElement('td');
    td2.innerHTML = `<code>${escapeHtml(u.key_prefix)}…</code>`;

    const td3 = document.createElement('td');
    td3.innerHTML = u.enabled ? '<span class="tag ok">启用</span>' : '<span class="tag no">停用</span>';

    const td3b = document.createElement('td');
    const upVal = u.upstream || '';
    td3b.innerHTML = upVal
      ? `<code style="font-size:12px">${escapeHtml(upVal)}</code>`
      : `<span class="muted" style="font-size:12px;color:#16a34a">全部上游</span>`;

    const td4 = document.createElement('td');
    td4.textContent = u.all_tools ? '全部工具' : `白名单 ${u.tool_count} 个`;

    const td5 = document.createElement('td');
    td5.textContent = u.all_shops ? '全部店铺' : `指定 ${u.shop_count} 店`;

    const td6 = document.createElement('td');
    td6.textContent = u.rate_limit > 0 ? `${u.rate_limit}/分钟` : '不限';

    const td7 = document.createElement('td');
    td7.className = 'muted';
    td7.textContent = u.last_used_at ? new Date(u.last_used_at).toLocaleString() : '从未';

    const td8 = document.createElement('td');
    td8.className = 'row';
    const mkBtn = (text, fn, cls = 'btn small') => {
      const b = document.createElement('button');
      b.className = cls;
      b.textContent = text;
      b.onclick = fn;
      return b;
    };
    td8.append(
      mkBtn('权限', () => openUserPerm(u)),
      mkBtn(u.enabled ? '停用' : '启用', async () => {
        try {
          await api(`/users/${u.id}`, { method: 'PUT', body: { enabled: !u.enabled } });
          loadUsers();
        } catch (e) { toast(e.message); }
      }),
      mkBtn('重置Key', async () => {
        if (!confirm(`重置 ${u.username} 的 Key？旧 Key 立即失效。`)) return;
        try {
          const r = await api(`/users/${u.id}/reset-key`, { method: 'POST' });
          showNewKey(r.downstream_key, u.username);
        } catch (e) { toast(e.message); }
      }),
      mkBtn('删除', async () => {
        if (!confirm(`删除用户 ${u.username}？不可恢复。`)) return;
        try {
          await api(`/users/${u.id}`, { method: 'DELETE' });
          loadUsers();
        } catch (e) { toast(e.message); }
      }, 'btn small danger')
    );

    tr.append(td1, td2, td3, td3b, td4, td5, td6, td7, td8);
    tbody.appendChild(tr);
  }
  if (!data.items.length) {
    tbody.innerHTML = '<tr><td colspan="9" style="text-align:center;color:var(--muted);padding:30px">还没有运营用户，右上角添加</td></tr>';
  }
}

function showNewKey(key, username) {
  $('#new-key-tip').classList.remove('hidden');
  $('#new-key-value').value = key;
  $('#new-key-tip').querySelector('b').textContent = `${username} 的 Key（只显示一次，请立即复制发给运营）：`;
  const cfg = {
    mcpServers: {
      'fangzhong-mcp': {
        type: 'streamableHttp',
        url: `${location.origin}/mcp`,
        headers: { Authorization: `Bearer ${key}` },
      },
    },
  };
  $('#new-key-mcp').textContent = JSON.stringify(cfg, null, 2);
  $('#new-key-tip').scrollIntoView({ behavior: 'smooth', block: 'center' });
}
$('#btn-copy-new-key').addEventListener('click', () => copyText($('#new-key-value').value, 'Key 已复制'));
$('#btn-copy-new-key-mcp').addEventListener('click', () => copyText($('#new-key-mcp').textContent, 'MCP 配置已复制'));
$('#btn-dismiss-new-key').addEventListener('click', () => $('#new-key-tip').classList.add('hidden'));

$('#btn-add-user').addEventListener('click', async () => {
  const username = $('#new-user-name').value.trim();
  const rate = parseInt($('#new-user-rate').value, 10) || 0;
  const upstream = $('#new-user-upstream').value.trim();
  if (!username) { toast('请填写用户名'); return; }
  try {
    const r = await api('/users', { method: 'POST', body: { username, rate_limit: rate, upstream } });
    showNewKey(r.downstream_key, username);
    $('#new-user-name').value = '';
    $('#new-user-rate').value = '';
    $('#new-user-upstream').value = '';
    await loadUsers();
    // 自动弹权限弹窗，使用新用户的 id
    await ensureToolsCache();
    openUserPerm({ id: r.id, username });
  } catch (e) { toast(e.message); }
});

/* ---------- 用户权限弹窗 ---------- */

const permState = {
  userId: null, mode: 'user', // mode: 'user' 或 'template'
  allTools: true, toolKeys: new Set(), allShops: true, shopIds: new Set(), shopsCache: null
};
// 工具授权按 (upstream, tool_id) 精确标识，避免同名工具跨上游误授权
const toolKeyOf = (t) => `${t.upstream || 'lingxing'}::${t.tool_id}`;

function updatePermSummary() {
  const toolsCount = (permState.toolsCache || []).length;
  const shopsCount = (permState.shopsCache || []).length;
  const tTxt = permState.allTools
    ? `全部启用工具（${toolsCount ? `共 ${toolsCount} 个` : ''}）`
    : `已选 ${permState.toolKeys.size} 个工具`;
  const sTxt = permState.allShops
    ? `全部店铺${shopsCount ? `（${shopsCount} 店）` : ''}`
    : `已选 ${permState.shopIds.size} 个店铺`;
  const tEl = $('#perm-summary-tools');
  const sEl = $('#perm-summary-shops');
  if (tEl) tEl.textContent = tTxt;
  if (sEl) sEl.textContent = sTxt;
}
// 暴露给 checkbox 回调（renderPermTools 内部 chk.change 会直接改 permState.toolIds/shopIds，渲染完需要刷新摘要）
permState.updateSummary = updatePermSummary;

async function openUserPerm(u) {
  const detail = await api('/users/' + u.id);
  permState.mode = 'user';
  document.getElementById('perm-upstream-section').style.display = '';
  permState.userId = u.id;
  permState.allTools = detail.all_tools;
  permState.toolKeys = new Set(detail.tool_keys || []);
  permState.allShops = detail.all_shops;
  permState.shopIds = new Set(detail.shop_ids);
  $('#user-modal-title').textContent = `权限设置：${u.username}`;
  $('#user-modal-tip').textContent = '';

  // 每次都拉最新 shops（同步店铺后需要刷新缓存）
  const s = await api('/shops');
  permState.shopsCache = s.items;
  renderPermTools();
  renderPermShops();

  document.querySelector('input[name="perm-tools"][value="all"]').checked = detail.all_tools;
  document.querySelector('input[name="perm-tools"][value="custom"]').checked = !detail.all_tools;
  document.querySelector('input[name="perm-shops"][value="all"]').checked = detail.all_shops;
  document.querySelector('input[name="perm-shops"][value="custom"]').checked = !detail.all_shops;
  $('#perm-upstream').value = detail.upstream || '';

  $('#user-modal-save').textContent = '保存权限';
  updatePermSummary();
  $('#user-mask').classList.remove('hidden');
}

async function openTemplateEditor() {
  const s = await api('/settings');
  permState.mode = 'template';
  document.getElementById('perm-upstream-section').style.display = 'none';
  permState.userId = null;
  permState.allTools = !!s.default_tools_all;
  permState.toolKeys = new Set(s.default_tool_keys || []);
  permState.allShops = !!s.default_shops_all;
  permState.shopIds = new Set(s.default_shops);
  $('#user-modal-title').textContent = '默认权限模板（新建运营用户自动继承）';
  $('#user-modal-tip').textContent = '';

  // 每次都拉最新 shops（同步店铺后需要刷新缓存）
  const shops = await api('/shops');
  permState.shopsCache = shops.items;
  renderPermTools();
  renderPermShops();

  document.querySelector('input[name="perm-tools"][value="all"]').checked = permState.allTools;
  document.querySelector('input[name="perm-tools"][value="custom"]').checked = !permState.allTools;
  document.querySelector('input[name="perm-shops"][value="all"]').checked = permState.allShops;
  document.querySelector('input[name="perm-shops"][value="custom"]').checked = !permState.allShops;

  $('#user-modal-save').textContent = '保存模板';
  updatePermSummary();
  $('#user-mask').classList.remove('hidden');
}

function renderPermTools() {
  const q = ($('#perm-tool-search').value || '').toLowerCase();
  const list = $('#perm-tool-list');
  list.innerHTML = '';
  // 全量工具列表（缓存于首次拉取）
  const tools = permState.toolsCache || [];
  for (const t of tools) {
    if (q && !(t.tool_id + ' ' + (t.name || '')).toLowerCase().includes(q)) continue;
    const label = document.createElement('label');
    label.className = 'perm-item';
    const chk = document.createElement('input');
    chk.type = 'checkbox';
    chk.style.width = 'auto';
    const key = toolKeyOf(t);
    chk.checked = permState.toolKeys.has(key);
    chk.addEventListener('change', () => {
      if (chk.checked) permState.toolKeys.add(key);
      else permState.toolKeys.delete(key);
    });
    const text = document.createElement('span');
    text.className = 'text';
    text.textContent = `${t.upstream ? `[${t.upstream}] ` : ''}${t.tool_id}（${t.name || ''}）`;
    label.append(chk, text);
    list.appendChild(label);
  }
  if (!tools.length) list.innerHTML = '<span class="muted">请先在工具列表页同步工具</span>';
  updatePermSummary();
}

async function ensureToolsCache() {
  if (permState.toolsCache) return;
  const items = [];
  for (let page = 1; page <= 40; page++) {
    const d = await api('/tools?' + new URLSearchParams({ page, page_size: 50, enabled: '1' }));
    items.push(...d.items);
    if (page * 50 >= d.total) break;
  }
  permState.toolsCache = items;
}

const _openUserPerm = openUserPerm;
openUserPerm = async function (u) {
  await ensureToolsCache();
  return _openUserPerm(u);
};

function renderPermShops() {
  const list = $('#perm-shop-list');
  list.innerHTML = '';
  const q = ($('#perm-shop-search')?.value || '').toLowerCase();
  const allShops = permState.shopsCache || [];
  const shops = q
    ? allShops.filter((s) => (s.sid + ' ' + s.name + ' ' + (s.country || '')).toLowerCase().includes(q))
    : allShops;
  for (const s of shops) {
    const label = document.createElement('label');
    label.className = 'perm-item';
    const chk = document.createElement('input');
    chk.type = 'checkbox';
    chk.style.width = 'auto';
    chk.checked = permState.shopIds.has(s.sid);
    chk.addEventListener('change', () => {
      if (chk.checked) permState.shopIds.add(s.sid);
      else permState.shopIds.delete(s.sid);
    });
    const st = document.createElement('span');
    st.className = 'text';
    st.textContent = `${s.sid} ${s.name}（${s.country}）`;
    label.append(chk, st);
    list.appendChild(label);
  }
  if (!shops.length) list.innerHTML = '<span class="muted">请先在「系统设置」同步店铺</span>';
  updatePermSummary();
}

document.querySelectorAll('input[name="perm-tools"]').forEach((r) =>
  r.addEventListener('change', () => { permState.allTools = r.value === 'all' ? r.checked : !r.checked; updatePermSummary(); })
);
document.querySelectorAll('input[name="perm-shops"]').forEach((r) =>
  r.addEventListener('change', () => { permState.allShops = r.value === 'all' ? r.checked : !r.checked; updatePermSummary(); })
);
$('#perm-tool-search').addEventListener('input', renderPermTools);
$('#perm-shop-search')?.addEventListener('input', renderPermShops);
$('#perm-tool-all').addEventListener('click', () => {
  (permState.toolsCache || []).forEach((t) => permState.toolKeys.add(toolKeyOf(t)));
  renderPermTools();
});
$('#perm-tool-none').addEventListener('click', () => {
  permState.toolKeys.clear();
  renderPermTools();
});
$('#perm-tool-read').addEventListener('click', () => {
  (permState.toolsCache || []).filter((t) => t.tool_type === 'read').forEach((t) => permState.toolKeys.add(toolKeyOf(t)));
  renderPermTools();
});
$('#perm-tool-write').addEventListener('click', () => {
  (permState.toolsCache || []).filter((t) => t.tool_type === 'write').forEach((t) => permState.toolKeys.add(toolKeyOf(t)));
  renderPermTools();
});
$('#perm-shop-all').addEventListener('click', () => {
  (permState.shopsCache || []).forEach((s) => permState.shopIds.add(s.sid));
  renderPermShops();
});
$('#perm-shop-none').addEventListener('click', () => {
  permState.shopIds.clear();
  renderPermShops();
});
$('#user-modal-close').addEventListener('click', () => $('#user-mask').classList.add('hidden'));
$('#user-mask').addEventListener('click', (e) => { if (e.target === $('#user-mask')) $('#user-mask').classList.add('hidden'); });

$('#user-modal-save').addEventListener('click', async () => {
  try {
    const toolKeys = [...permState.toolKeys];
    const payload = {
      all_tools: document.querySelector('input[name="perm-tools"][value="all"]').checked,
      tool_keys: toolKeys,
      all_shops: document.querySelector('input[name="perm-shops"][value="all"]').checked,
      shop_ids: [...permState.shopIds],
      upstream: $('#perm-upstream').value.trim(),
    };
    if (permState.mode === 'template') {
      await api('/settings', {
        method: 'PUT',
        body: {
          default_tools_all: payload.all_tools,
          default_shops_all: payload.all_shops,
          default_tool_keys: toolKeys,
          default_tools: [...new Set(toolKeys.map((k) => k.split('::').slice(1).join('::')))],
          default_shops: payload.shop_ids,
        },
      });
      $('#user-modal-tip').textContent = '模板已保存';
      toast('默认权限模板已保存');
      if ($('#page-settings').classList.contains('hidden') === false) {
        loadSettings().catch(() => {});
      }
    } else {
      if (!permState.userId) return;
      await api('/users/' + permState.userId, { method: 'PUT', body: payload });
      $('#user-modal-tip').textContent = '已保存';
      toast('权限已保存');
      loadUsers();
    }
    setTimeout(() => $('#user-mask').classList.add('hidden'), 500);
  } catch (e) { $('#user-modal-tip').textContent = e.message; }
});

/* ---------- 设置 ---------- */

async function loadSettings() {
  const s = await api('/settings');
  // 默认显示 masked，点击"显示"才拿明文
  $('#down-key').value = s.downstream_key_masked || '';
  $('#down-key').dataset.masked = '1';
  $('#sync-status').textContent = s.last_sync_at ? `上次同步：${new Date(s.last_sync_at).toLocaleString()} · 已缓存 ${s.tool_count} 个工具` : `尚未同步 · 已缓存 ${s.tool_count} 个工具`;
  $('#shop-count').textContent = s.shop_count > 0 ? `已同步 ${s.shop_count} 店` : '未同步';
  $('#chk-block-write').checked = !!s.block_write;
  renderSnippet(s.downstream_key_masked);

  // 默认权限模板摘要
  const tc = s.tool_type_count || { read: 0, write: 0, other: 0 };
  let toolsTxt, shopsTxt;
  if (s.default_tools_all) toolsTxt = `全部启用工具（read ${tc.read} + write ${tc.write}${tc.other ? ` + 其他 ${tc.other}` : ''}）`;
  else toolsTxt = `自定义白名单 ${s.default_tools?.length || 0} 个工具`;
  if (s.default_shops_all) shopsTxt = `全部店铺（${s.shop_count || 0} 店）`;
  else shopsTxt = `指定 ${s.default_shops?.length || 0} 店`;
  $('#tpl-summary').textContent = `模板：${toolsTxt} · ${shopsTxt}`;

  // 加载 upstream 列表
  loadUpstreams().catch(() => {});
}

/* ---------- Upstreams 多上游管理 ---------- */
let editingUpstreamId = null;

async function loadUpstreams() {
  const { items } = await api('/upstreams');
  renderUpstreams(items);
}

function renderUpstreams(items) {
  const host = $('#upstreams-list');
  if (!items.length) { host.innerHTML = '<p class="muted">暂无上游，请点击下方「添加上游」接入</p>'; return; }
  host.innerHTML = items.map((u) => upstreamCardHTML(u)).join('');
  // 绑定每个卡片的按钮
  items.forEach((u) => bindUpstreamCard(u.id));
}

function upstreamCardHTML(u) {
  const isEditing = editingUpstreamId === u.id;
  if (!isEditing) {
    // 展示模式
    return `
      <div class="upstream-card" data-id="${u.id}" style="border:1px solid var(--border);border-radius:10px;padding:12px 16px;margin-bottom:10px;background:var(--bg-soft)">
        <div class="row" style="align-items:center">
          <b>${u.name}</b>
          <span class="muted" style="font-size:12px;margin-left:6px">(${u.id})</span>
          <span style="margin-left:8px;padding:2px 8px;border-radius:10px;font-size:11px;${u.active ? 'background:#dcfce7;color:#166534' : 'background:#fee2e2;color:#991b1b'}">${u.active ? '启用' : '停用'}</span>
          <span class="muted" style="margin-left:6px;font-size:12px">${u.adapter_label} · ${u.tool_count} 工具</span>
          <div class="spacer"></div>
          <button class="btn small" data-act="test" data-id="${u.id}">测试</button>
          <button class="btn small primary" data-act="sync" data-id="${u.id}">同步</button>
          <button class="btn small" data-act="edit" data-id="${u.id}">编辑</button>
          ${u.id === 'lingxing' ? '' : `<button class="btn small danger" data-act="delete" data-id="${u.id}">删除</button>`}
        </div>
        <div class="muted" style="margin-top:4px;font-size:12px">${u.url} · API Key: ${u.api_key_set ? u.api_key_masked : '<span style="color:#b91c1c">未设置</span>'}</div>
        ${u.headers_preview ? `<div class="muted" style="margin-top:2px;font-size:12px">🔑 Headers: ${u.headers_preview}</div>` : ''}
        ${u.notes ? `<div class="muted" style="margin-top:2px;font-size:12px">${u.notes}</div>` : ''}
      </div>`;
  }
  // 编辑模式
  return `
    <div class="upstream-card editing" data-id="${u.id}" style="border:2px solid var(--primary);border-radius:10px;padding:12px 16px;margin-bottom:10px;background:#f0f9ff">
      <div class="row wrap" style="gap:10px">
        <label style="flex-direction:column;flex:1;min-width:100px">显示名<input class="ed-name" value="${escapeHTML(u.name)}" /></label>
        <label style="flex-direction:column;flex:1;min-width:100px">地址<input class="ed-url" value="${escapeHTML(u.url)}" /></label>
      </div>
      <div class="row wrap" style="gap:10px;margin-top:6px">
        <label style="flex-direction:column;flex:1;min-width:100px">适配器
          <select class="ed-adapter" style="padding:7px 8px;border-radius:8px;border:1px solid var(--border)">
            <option value="flat-mcp" ${u.adapter==='flat-mcp'?'selected':''}>标准扁平 MCP</option>
            <option value="lingxing-meta" ${u.adapter==='lingxing-meta'?'selected':''}>领星元工具模式</option>
          </select>
        </label>
        <label style="flex-direction:column;flex:1;min-width:140px">API Key（留空不改）<input class="ed-key" type="password" placeholder="当前: ${u.api_key_set ? u.api_key_masked : '未设置'}" /></label>
        <label style="flex-direction:row;align-items:center;gap:6px;margin:0">
          <input type="checkbox" class="ed-active" ${u.active ? 'checked' : ''} style="width:auto" /> 启用
        </label>
      </div>
      <label style="flex-direction:column;margin-top:6px">备注<input class="ed-notes" value="${escapeHTML(u.notes || '')}" /></label>
      <label style="flex-direction:column;margin-top:6px">Headers（JSON 对象，可选 — 自定义鉴权头如 NocoDB 的 x-api-key；值可含 {caller} 占位符，每次调用替换为调用者用户名，如 {"X-Client-Id":"{caller}"}）<textarea class="ed-headers" rows="2" style="font-family:monospace;font-size:12px;padding:7px 8px;border-radius:8px;border:1px solid var(--border)">${escapeHTML(u.headers || '{}')}</textarea></label>
      <div class="row" style="margin-top:10px">
        <button class="btn primary small" data-act="save-edit" data-id="${u.id}">保存</button>
        <button class="btn small" data-act="cancel-edit" data-id="${u.id}">取消</button>
        <span class="muted ed-msg" style="margin-left:8px"></span>
      </div>
    </div>`;
}

function escapeHTML(s) { const d = document.createElement('div'); d.textContent = s; return d.innerHTML; }

function bindUpstreamCard(id) {
  const host = $('#upstreams-list');
  const card = host.querySelector(`.upstream-card[data-id="${CSS.escape(id)}"]`);
  if (!card) return;
  card.querySelectorAll('[data-act]').forEach((btn) => {
    btn.addEventListener('click', () => handleUpstreamAction(btn.dataset.act, id, card));
  });
}

async function handleUpstreamAction(act, id, card) {
  if (act === 'test') {
    const btn = card.querySelector('[data-act="test"]'); if (btn) btn.textContent = '测试中…';
    try {
      const r = await api(`/upstreams/${id}/test`, { method: 'POST' });
      toast(r.ok ? `✅ 连通：${r.tool_count} 个工具` : `❌ ${r.error}`);
    } catch (e) { toast('失败：' + e.message); }
    await loadUpstreams();
  } else if (act === 'sync') {
    card.querySelector('[data-act="sync"]').textContent = '同步中…';
    try {
      const r = await api(`/upstreams/${id}/sync`, { method: 'POST' });
      toast(`✅ ${r.synced}/${r.total_listed} 工具 · ${r.duration_ms}ms`);
      loadSettings().catch(() => {});
    } catch (e) { toast('失败：' + e.message); }
    await loadUpstreams();
  } else if (act === 'edit') {
    editingUpstreamId = id;
    await loadUpstreams();
  } else if (act === 'delete') {
    if (!confirm(`确认删除 upstream ${id}？其工具将被停用但不删除。`)) return;
    try {
      await api(`/upstreams/${id}`, { method: 'DELETE' });
      toast('已删除');
      await loadUpstreams();
    } catch (e) { toast(e.message); }
  } else if (act === 'save-edit') {
    const patch = {
      name: card.querySelector('.ed-name').value.trim(),
      url: card.querySelector('.ed-url').value.trim(),
      adapter: card.querySelector('.ed-adapter').value,
      active: card.querySelector('.ed-active').checked,
      notes: card.querySelector('.ed-notes').value.trim(),
      headers: card.querySelector('.ed-headers').value.trim() || '{}',
    };
    const key = card.querySelector('.ed-key').value.trim();
    if (key) patch.api_key = key;
    try {
      await api(`/upstreams/${id}`, { method: 'PUT', body: patch });
      toast('已保存');
      editingUpstreamId = null;
      await loadUpstreams();
    } catch (e) { card.querySelector('.ed-msg').textContent = e.message; }
  } else if (act === 'cancel-edit') {
    editingUpstreamId = null;
    await loadUpstreams();
  }
}

/* 新增 upstream 表单 */
$('#nu-test').addEventListener('click', async () => {
  const el = $('#nu-test-result');
  el.textContent = '测试中…';
  try {
    const body = {
      url: $('#nu-url').value.trim(),
      api_key: $('#nu-key').value.trim(),
      adapter: $('#nu-adapter').value,
      headers: $('#nu-headers').value.trim() || '{}',
    };
    const r = await api(`/upstreams/${$('#nu-id').value.trim() || 'new'}/test`, { method: 'POST', body });
    el.textContent = r.ok ? `✅ 连通：${r.tool_count} 个工具` : `❌ ${r.error}`;
  } catch (e) { el.textContent = '失败：' + e.message; }
});

$('#nu-save').addEventListener('click', async () => {
  const id = $('#nu-id').value.trim();
  const body = {
    id,
    name: $('#nu-name').value.trim(),
    url: $('#nu-url').value.trim(),
    api_key: $('#nu-key').value.trim(),
    adapter: $('#nu-adapter').value,
    active: $('#nu-active').checked,
    notes: $('#nu-notes').value.trim(),
    headers: $('#nu-headers').value.trim() || '{}',
  };
  try {
    await api('/upstreams', { method: 'POST', body });
    toast('已保存 upstream');
    // 清表单
    $('#nu-id').value = ''; $('#nu-name').value = ''; $('#nu-url').value = '';
    $('#nu-key').value = ''; $('#nu-notes').value = ''; $('#nu-headers').value = '{}';
    $('#nu-test-result').textContent = '';
    $('#upstream-new-form').open = false;
    await loadUpstreams();
    // 如果勾了启用，顺便同步
    if (body.active) {
      try {
        const r = await api(`/upstreams/${id}/sync`, { method: 'POST' });
        toast(`✅ 同步完成：${r.synced}/${r.total_listed}`);
        loadSettings().catch(() => {});
      } catch (e) { toast('自动同步失败：' + e.message); }
    }
  } catch (e) { toast(e.message); }
});

$('#btn-sync-all-up').addEventListener('click', async () => {
  const el = $('#sync-all-result');
  el.textContent = '同步中…';
  try {
    const r = await api('/upstreams/sync-all', { method: 'POST' });
    const parts = Object.entries(r.results).map(([k, v]) => `${k}: ${v.synced}/${v.total_listed}` + (v.errors && v.errors.length ? `（❌ ${String(v.errors[0]).slice(0, 80)}）` : ''));
    const anyErr = Object.values(r.results).some((v) => v.errors && v.errors.length);
    el.textContent = `${anyErr ? '⚠️' : '✅'} 共 ${r.synced} 工具（${parts.join(' · ')}）`;
    loadSettings().catch(() => {});
  } catch (e) { el.textContent = '❌ ' + e.message; }
});

$('#btn-tpl-edit').addEventListener('click', async () => {
  await ensureToolsCache();
  await openTemplateEditor();
});

$('#btn-tpl-readonly').addEventListener('click', async () => {
  if (!confirm('确认把默认模板设为：全部 read 类工具 + 全部店铺？')) return;
  await ensureToolsCache();
  const readIds = (permState.toolsCache || []).filter((t) => t.tool_type === 'read').map((t) => t.tool_id);
  try {
    await api('/settings', {
      method: 'PUT',
      body: {
        default_tools_all: false,
        default_shops_all: true,
        default_tools: readIds,
      },
    });
    toast(`已设为只读模板：${readIds.length} 个 read 工具 + 全部店铺`);
    loadSettings().catch(() => {});
  } catch (e) { toast(e.message); }
});

function renderSnippet(key) {
  const cfg = {
    mcpServers: {
      'fangzhong-mcp': {
        type: 'streamableHttp',
        url: `${location.origin}/mcp`,
        headers: { Authorization: `Bearer ${key}` },
      },
    },
  };
  $('#mcp-snippet').textContent = JSON.stringify(cfg, null, 2);
}

$('#btn-sync-shops').addEventListener('click', async (e) => {
  const btn = e.target;
  btn.disabled = true;
  btn.textContent = '同步中…';
  try {
    const r = await api('/shops/sync', { method: 'POST' });
    $('#shop-count').textContent = `已同步 ${r.count} 店`;
    permState.shopsCache = null;
    toast(`店铺同步完成，共 ${r.count} 店`);
  } catch (err) { toast(err.message); }
  finally { btn.disabled = false; btn.textContent = '同步店铺'; }
});

$('#chk-block-write').addEventListener('change', async (e) => {
  try {
    await api('/settings', { method: 'PUT', body: { block_write: e.target.checked } });
    toast(e.target.checked ? '已禁止运营调用 write 工具' : '已允许运营调用 write 工具');
  } catch (err) {
    toast(err.message);
    e.target.checked = !e.target.checked;
  }
});

$('#btn-copy-key').addEventListener('click', () => copyText($('#down-key').value, 'Key 已复制'));
$('#btn-copy-snippet').addEventListener('click', () => copyText($('#mcp-snippet').textContent, '配置已复制'));

$('#btn-reset-key').addEventListener('click', async () => {
  if (!confirm('重置后所有使用旧 Key 的客户端都会失效，确定重置？')) return;
  try {
    const r = await api('/downstream-key/reset', { method: 'POST' });
    $('#down-key').value = r.downstream_key;
    $('#down-key').dataset.masked = '0';
    renderSnippet(r.downstream_key);
    toast('已重置，请复制新 Key');
  } catch (e) { toast(e.message); }
});

$('#btn-show-key').addEventListener('click', async () => {
  const input = $('#down-key');
  if (input.dataset.masked === '0') {
    // 已是明文 → 切回 masked
    const s = await api('/settings');
    input.value = s.downstream_key_masked || '';
    input.dataset.masked = '1';
    $('#btn-show-key').textContent = '👁 显示';
    renderSnippet(s.downstream_key_masked);
    return;
  }
  try {
    const r = await api('/settings/downstream-key');
    input.value = r.downstream_key;
    input.dataset.masked = '0';
    $('#btn-show-key').textContent = '🙈 隐藏';
    renderSnippet(r.downstream_key);
  } catch (e) { toast(e.message); }
});

$('#btn-change-pass').addEventListener('click', async () => {
  const el = $('#pass-result');
  try {
    await api('/change-password', { method: 'POST', body: { old_password: $('#old-pass').value, new_password: $('#new-pass').value } });
    el.textContent = '密码已修改';
    $('#old-pass').value = '';
    $('#new-pass').value = '';
  } catch (e) { el.textContent = e.message; }
});

function copyText(text, msg) {
  const fallback = () => {
    try {
      const ta = document.createElement('textarea');
      ta.value = text; ta.style.position = 'fixed'; ta.style.opacity = '0';
      document.body.appendChild(ta); ta.select();
      const ok = document.execCommand('copy');
      document.body.removeChild(ta);
      toast(ok ? msg : '复制失败，请手动选择复制');
    } catch { toast('复制失败，请手动选择复制'); }
  };
  if (navigator.clipboard && window.isSecureContext) {
    navigator.clipboard.writeText(text).then(() => toast(msg)).catch(fallback);
  } else fallback();
}

function escapeHtml(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

/* ---------- 调用统计 ---------- */

const logState = { q: '', upstream: '', caller: '', success: '', since: '', until: '', preset: '7', granularity: 'day', toolMetric: 'calls', page: 1, pageSize: 50, total: 0 };

// Chart.js 实例（切换 filter/granularity 时 destroy 重建）
const chartInstances = { trend: null, tools: null };

/** 从筛选控件同步日期范围到 logState.since/until */
function syncLogDateRange() {
  const preset = $('#log-since-preset').value;
  if (preset === 'custom') {
    document.getElementById('log-since-date').style.display = '';
    document.getElementById('log-until-date').style.display = '';
    document.getElementById('log-date-sep').style.display = '';
    const s = $('#log-since-date').value;
    const u = $('#log-until-date').value;
    logState.since = s ? new Date(s + 'T00:00:00').toISOString() : '';
    logState.until = u ? new Date(u + 'T23:59:59').toISOString() : '';
  } else {
    document.getElementById('log-since-date').style.display = 'none';
    document.getElementById('log-until-date').style.display = 'none';
    document.getElementById('log-date-sep').style.display = 'none';
    if (!preset) { logState.since = ''; logState.until = ''; return; }
    const days = preset === 'today' ? 1 : Number(preset);
    const now = new Date();
    const start = new Date(now.getTime() - days * 24 * 3600 * 1000);
    logState.since = start.toISOString();
    logState.until = '';
  }
}

async function loadLogs() {
  const statsParams = new URLSearchParams();
  if (logState.upstream) statsParams.set('upstream', logState.upstream);
  if (logState.caller) statsParams.set('caller', logState.caller);
  if (logState.since) statsParams.set('since', logState.since);
  if (logState.until) statsParams.set('until', logState.until);

  const trendParams = new URLSearchParams(statsParams.toString());
  trendParams.set('granularity', logState.granularity || 'day');

  const [stats, callers, upstreams, trend] = await Promise.all([
    api('/call-logs/stats?' + statsParams.toString()),
    api('/users'),
    api('/upstreams'),
    api('/call-logs/stats/trend?' + trendParams.toString()),
  ]);
  renderLogStats(stats, trend);

  // 填充调用者筛选下拉（保留当前选中，供调用者分布下钻）
  const sel = $('#log-caller-filter');
  const callerNames = [...new Set(['admin', ...callers.items.map((u) => u.username), ...(logState.caller ? [logState.caller] : [])])];
  sel.innerHTML = '<option value="">全部调用者</option>' +
    callerNames.map((n) => `<option value="${escapeHtml(n)}" ${logState.caller === n ? 'selected' : ''}>${escapeHtml(n)}</option>`).join('');

  // 填充 upstream 筛选下拉
  const usel = $('#log-upstream-filter');
  const curUp = logState.upstream;
  usel.innerHTML = '<option value="">全部上游</option>' +
    upstreams.items.map((u) => `<option value="${u.id}" ${curUp === u.id ? 'selected' : ''}>${escapeHtml(u.name)}</option>`).join('');

  await loadLogList();
}

/* 上游配色（调用统计页统一：表格 / 堆叠条 / 图表同色） */
const LOG_PALETTE = ['#2563eb', '#d97706', '#16a34a', '#7c3aed', '#0891b2', '#db2777', '#65a30d', '#ea580c'];
const logUpColors = new Map();

function logLabel(upstream) {
  return upstream && String(upstream).trim() ? upstream : '内置/未归属';
}

function logColorOf(upstream) {
  if (!upstream || !String(upstream).trim()) return '#94a3b8';
  return logUpColors.get(upstream) || '#64748b';
}

function buildLogColors(stats) {
  logUpColors.clear();
  let i = 0;
  for (const u of stats.upstream_stats || []) {
    if (u.upstream && String(u.upstream).trim()) {
      logUpColors.set(u.upstream, LOG_PALETTE[i % LOG_PALETTE.length]);
      i++;
    }
  }
}

/** 带筛选条件跳转到下方调用记录（下钻） */
function drillLogs({ q = '', upstream = '', caller = '', success = '' }) {
  logState.q = q;
  logState.upstream = upstream;
  logState.caller = caller;
  logState.success = success;
  logState.page = 1;
  $('#log-search').value = q;
  $('#log-success-filter').value = success;
  loadLogs().catch((e) => toast(e.message));
}

function renderLogStats(stats, trend) {
  const root = $('#log-stats');
  buildLogColors(stats);
  const rate = stats.total > 0 ? (stats.success / stats.total) * 100 : null;
  const rateText = rate != null ? rate.toFixed(1) + '%' : '—';
  const failRate = rate != null ? (100 - rate).toFixed(1) + '%' : '—';
  const totalUpstream = Number(stats.total_credits || 0);
  const totalGw = Number(stats.total_gateway_points || 0);
  const ups = stats.upstream_stats || [];
  const upNonEmpty = ups.filter((u) => u.upstream && String(u.upstream).trim());
  const slowest = upNonEmpty.slice().sort((a, b) => (b.avg_ms || 0) - (a.avg_ms || 0))[0];

  root.innerHTML = `
    <div class="log-stat-card"><div class="label">总调用</div><div class="value">${stats.total}</div>
      <div class="muted" style="font-size:12px;margin-top:4px">${stats.unique_callers || 0} 位调用者 · ${stats.unique_tools || 0} 种工具</div></div>
    <div class="log-stat-card success"><div class="label">成功</div><div class="value">${stats.success || 0}</div>
      <div class="log-kpi-bar"><i style="width:${rate != null ? rate.toFixed(1) : 0}%;background:#059669"></i></div>
      <div class="muted" style="font-size:12px;margin-top:4px">成功率 ${rateText}</div></div>
    <div class="log-stat-card failed"><div class="label">失败 / 拒绝</div><div class="value">${stats.failed || 0}</div>
      <div class="log-kpi-bar"><i style="width:${rate != null ? (100 - rate).toFixed(1) : 0}%;background:#dc2626"></i></div>
      <div class="muted" style="font-size:12px;margin-top:4px">失败率 ${failRate}</div></div>
    <div class="log-stat-card credits"><div class="label">Upstream Credits</div><div class="value" style="color:#d97706">${totalUpstream.toLocaleString()}</div></div>
    <div class="log-stat-card credits"><div class="label">Gateway Points</div><div class="value" style="color:#16a34a">${totalGw.toLocaleString()}</div></div>
    <div class="log-stat-card avg"><div class="label">平均耗时</div><div class="value">${stats.avg_ms != null ? stats.avg_ms + ' ms' : '—'}</div>
      <div class="muted" style="font-size:12px;margin-top:4px">${slowest ? `最慢 ${escapeHtml(logLabel(slowest.upstream))} ${Number(slowest.avg_ms || 0).toLocaleString()} ms` : '无上游耗时数据'}</div></div>
  `;

  // 清掉旧的可视化节点（避免重复渲染时叠加）
  for (const sel of ['.log-stats-detail', '.log-charts', '.log-analysis']) {
    const old = document.querySelector(sel);
    if (old) old.remove();
  }

  // 图表区：趋势（成功/失败堆叠 + 成功率折线）+ Top 工具（按上游着色 / 指标可切换）
  const charts = document.createElement('div');
  charts.className = 'log-charts';
  charts.innerHTML = `
    <div class="log-chart-card">
      <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:8px">
        <div class="detail-head" style="margin:0;font-size:14px">📈 用量与失败趋势 <span class="muted" style="font-weight:400">（堆叠柱=成功/失败，折线=成功率）</span></div>
        <div class="log-chart-toggle">
          <button class="btn small ${logState.granularity === 'day' ? '' : 'ghost'}" data-grain="day">按天</button>
          <button class="btn small ${logState.granularity === 'hour' ? '' : 'ghost'}" data-grain="hour">按小时</button>
        </div>
      </div>
      <div style="position:relative;height:220px"><canvas id="chart-trend"></canvas></div>
    </div>
    <div class="log-chart-card">
      <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:8px">
        <div class="detail-head" style="margin:0;font-size:14px">🛠️ Top 工具 <span class="muted" style="font-weight:400">（按上游着色，失败红色堆叠）</span></div>
        <div class="log-chart-toggle">
          <button class="btn small ${logState.toolMetric === 'calls' ? '' : 'ghost'}" data-metric="calls">调用次数</button>
          <button class="btn small ${logState.toolMetric === 'points' ? '' : 'ghost'}" data-metric="points">Gateway Points</button>
          <button class="btn small ${logState.toolMetric === 'credits' ? '' : 'ghost'}" data-metric="credits">Credits</button>
        </div>
      </div>
      <div style="position:relative;height:220px">
        <canvas id="chart-tools"></canvas>
        <div id="chart-tools-empty" class="log-chart-empty muted hidden"></div>
      </div>
    </div>
  `;
  root.after(charts);

  // 分析区：上游健康度表 + 失败诊断 / 调用者分布
  const analysis = document.createElement('div');
  analysis.className = 'log-analysis';
  analysis.innerHTML = renderUpstreamHealth(ups) + `<div class="log-analysis-grid">${renderFailurePanel(stats)}${renderCallerPanel(stats)}</div>`;
  charts.after(analysis);

  // 粒度切换 / Top 工具指标切换
  charts.querySelectorAll('.log-chart-toggle button[data-grain]').forEach((btn) => {
    btn.addEventListener('click', () => { logState.granularity = btn.dataset.grain; loadLogs().catch((e) => toast(e.message)); });
  });
  charts.querySelectorAll('.log-chart-toggle button[data-metric]').forEach((btn) => {
    btn.addEventListener('click', () => {
      logState.toolMetric = btn.dataset.metric;
      charts.querySelectorAll('button[data-metric]').forEach((b) => b.classList.toggle('ghost', b.dataset.metric !== logState.toolMetric));
      renderToolBarChart(stats.top_tools || []);
    });
  });
  // 下钻：上游行 / 失败工具 / 高频错误 / 调用者
  analysis.querySelectorAll('.log-up-row').forEach((tr) => {
    tr.addEventListener('click', () => drillLogs({ upstream: tr.dataset.upstream }));
  });
  analysis.querySelectorAll('.fail-row[data-tool]').forEach((el) => {
    el.addEventListener('click', () => drillLogs({ q: el.dataset.tool, upstream: el.dataset.upstream || '', success: '0' }));
  });
  analysis.querySelectorAll('.fail-row[data-error]').forEach((el) => {
    el.addEventListener('click', () => drillLogs({ q: (el.dataset.error || '').slice(0, 40), success: '0' }));
  });
  analysis.querySelectorAll('.caller-row').forEach((el) => {
    el.addEventListener('click', () => drillLogs({ caller: el.dataset.caller }));
  });

  // 渲染图表
  renderTrendChart(trend || []);
  renderToolBarChart(stats.top_tools || []);
}

/** 上游健康度表：调用量 / 成功率 / 平均耗时（条形可视化），点击行按上游筛选 */
function renderUpstreamHealth(ups) {
  if (!ups.length) {
    return `<div class="log-panel"><div class="log-panel-head">📦 上游健康度</div><div class="muted" style="font-size:12px">所选范围暂无调用</div></div>`;
  }
  const maxAvg = Math.max(1, ...ups.map((u) => Number(u.avg_ms) || 0));
  const maxCount = Math.max(1, ...ups.map((u) => Number(u.count) || 0));
  const rows = ups.map((u) => {
    const count = Number(u.count) || 0;
    const success = Number(u.success) || 0;
    const failed = Number(u.failed) || 0;
    const avg = Number(u.avg_ms) || 0;
    const rate = count > 0 ? (success / count) * 100 : 0;
    const rateColor = rate >= 95 ? '#059669' : rate >= 80 ? '#d97706' : '#dc2626';
    const slow = avg >= 3000;
    const clickable = !!(u.upstream && String(u.upstream).trim());
    return `<tr class="${clickable ? 'log-up-row' : ''}"${clickable ? ` data-upstream="${escapeHtml(u.upstream)}" title="点击按 ${escapeHtml(u.upstream)} 筛选下方记录"` : ''}>
      <td><span class="up-dot" style="background:${logColorOf(u.upstream)}"></span>${escapeHtml(logLabel(u.upstream))}</td>
      <td><div class="log-cell-strong">${count.toLocaleString()}</div><div class="share-bar"><i style="width:${Math.min(100, (count / maxCount) * 100).toFixed(1)}%;background:${logColorOf(u.upstream)}"></i></div></td>
      <td><div class="log-cell-strong" style="color:${rateColor}">${rate.toFixed(1)}%</div><div class="share-bar"><i style="width:${rate.toFixed(1)}%;background:${rateColor}"></i></div><div class="muted" style="font-size:11px">成功 ${success.toLocaleString()} / 失败 <span style="color:#dc2626">${failed.toLocaleString()}</span></div></td>
      <td><div class="log-cell-strong"${slow ? ' style="color:#dc2626"' : ''}>${avg.toLocaleString()} ms${slow ? ' ⚠' : ''}</div><div class="share-bar"><i style="width:${Math.min(100, (avg / maxAvg) * 100).toFixed(1)}%;background:${slow ? '#dc2626' : '#2563eb'}"></i></div></td>
      <td>${Number(u.credits) > 0 ? Number(u.credits).toLocaleString() : '<span class="muted">—</span>'}</td>
      <td>${Number(u.gateway_points) > 0 ? Number(u.gateway_points).toLocaleString() : '<span class="muted">—</span>'}</td>
    </tr>`;
  }).join('');
  return `<div class="log-panel">
    <div class="log-panel-head">📦 上游健康度 <span class="muted" style="font-weight:400">（${ups.length} 个来源 · 点击行按上游筛选 · 平均耗时 ≥3s 标红）</span></div>
    <div class="table-wrap">
      <table class="log-up-table">
        <thead><tr>
          <th style="width:150px">上游</th><th style="width:130px">调用量</th><th style="width:180px">成功率</th>
          <th style="width:170px">平均耗时</th><th style="width:90px">Credits</th><th style="width:90px">自建分</th>
        </tr></thead>
        <tbody>${rows}</tbody>
      </table>
    </div>
  </div>`;
}

/** 失败诊断：失败最多的工具 + 高频错误消息，点击下钻到失败记录 */
function renderFailurePanel(stats) {
  const ft = stats.failed_tools || [];
  const et = stats.error_top || [];
  const failed = Number(stats.failed) || 0;
  const ftHtml = ft.length ? ft.map((t) => {
    const pct = t.total_count > 0 ? ((t.failed_count / t.total_count) * 100).toFixed(1) : '0.0';
    return `<div class="fail-row" data-tool="${escapeHtml(t.tool_name)}" data-upstream="${escapeHtml(t.upstream || '')}" title="点击查看该工具的失败记录">
      <span class="up-dot" style="background:${logColorOf(t.upstream)}"></span>
      <code class="fail-tool">${escapeHtml(t.tool_name)}</code>
      <span class="muted">${t.failed_count}/${t.total_count} 次 · 失败率 ${pct}%</span>
      <b class="fail-count">${t.failed_count}</b>
    </div>`;
  }).join('') : '<div class="muted" style="font-size:12px">所选范围无失败调用</div>';
  const etHtml = et.length ? et.map((e) => `<div class="fail-row" data-error="${escapeHtml(e.error)}" title="${escapeHtml(e.error)}（点击下钻）">
      <span class="fail-err">${escapeHtml(e.error)}</span>
      <b class="fail-count">${e.count}</b>
    </div>`).join('') : '<div class="muted" style="font-size:12px">无可用错误信息</div>';
  return `<div class="log-panel">
    <div class="log-panel-head">🧭 失败诊断 <span class="muted" style="font-weight:400">（共 ${failed.toLocaleString()} 次失败 · 点击条目下钻）</span></div>
    <div class="fail-sub">失败最多的工具</div>
    ${ftHtml}
    <div class="fail-sub">高频错误</div>
    ${etHtml}
  </div>`;
}

/** 调用者分布：全员横条排行，条内按上游堆叠，点击按调用者筛选 */
function renderCallerPanel(stats) {
  const callers = stats.top_callers || [];
  const total = Number(stats.total) || 0;
  const maxCount = Math.max(1, ...callers.map((c) => Number(c.count) || 0));
  const rows = callers.length ? callers.map((c) => {
    const count = Number(c.count) || 0;
    const segs = (c.upstream_breakdown || []).map((b) => {
      const pct = count > 0 ? (b.count / count) * 100 : 0;
      return `<i style="width:${pct.toFixed(1)}%;background:${logColorOf(b.upstream)}" title="${escapeHtml(logLabel(b.upstream))}：${b.count} 次${b.credits ? ` / ${b.credits} credits` : ''}${b.gateway_points ? ` / ${b.gateway_points} gw` : ''}"></i>`;
    }).join('');
    const share = total > 0 ? ((count / total) * 100).toFixed(1) : '0.0';
    return `<div class="caller-row" data-caller="${escapeHtml(c.caller)}" title="点击按 ${escapeHtml(c.caller)} 筛选下方记录">
      <div class="caller-row-head">
        <b>${escapeHtml(c.caller)}</b>
        <span class="muted">${count.toLocaleString()} 次 · 占 ${share}%</span>
        <span class="spacer"></span>
        <span class="muted">${c.credits ? `${Number(c.credits).toLocaleString()} cr · ` : ''}均 ${Number(c.avg_ms || 0).toLocaleString()} ms</span>
      </div>
      <div class="caller-bar" style="width:${Math.max(4, (count / maxCount) * 100).toFixed(1)}%">${segs}</div>
    </div>`;
  }).join('') : '<div class="muted" style="font-size:12px">暂无调用者数据</div>';
  return `<div class="log-panel">
    <div class="log-panel-head">👤 调用者分布 <span class="muted" style="font-weight:400">（${callers.length} 人 · 条内按上游堆叠 · 点击筛选）</span></div>
    <div class="caller-list">${rows}</div>
  </div>`;
}

/** 趋势图：成功/失败堆叠柱 + 成功率折线 */
function renderTrendChart(buckets) {
  const canvas = $('#chart-trend');
  if (!canvas) return;
  if (chartInstances.trend) { chartInstances.trend.destroy(); chartInstances.trend = null; }

  if (!buckets.length || !window.Chart) {
    if (!window.Chart) {
      canvas.parentElement.innerHTML = '<div class="muted" style="position:absolute;inset:0;display:flex;align-items:center;justify-content:center">Chart.js 加载中…</div>';
    } else {
      canvas.parentElement.innerHTML = '<div class="muted" style="position:absolute;inset:0;display:flex;align-items:center;justify-content:center">该时间范围无调用数据</div>';
    }
    return;
  }

  const labels = buckets.map((b) => b.bucket);
  chartInstances.trend = new Chart(canvas, {
    type: 'bar',
    data: {
      labels,
      datasets: [
        { type: 'bar', label: '成功', data: buckets.map((b) => b.success), backgroundColor: 'rgba(37,99,235,0.72)', stack: 'calls', yAxisID: 'y', borderRadius: 2 },
        { type: 'bar', label: '失败', data: buckets.map((b) => b.failed), backgroundColor: 'rgba(220,38,38,0.82)', stack: 'calls', yAxisID: 'y', borderRadius: 2 },
        { type: 'line', label: '成功率 %', data: buckets.map((b) => (b.calls > 0 ? Number(((b.success / b.calls) * 100).toFixed(1)) : null)), borderColor: '#059669', backgroundColor: 'rgba(5,150,105,0.08)', yAxisID: 'y1', borderWidth: 2, tension: 0.3, pointRadius: 0, pointHoverRadius: 3, spanGaps: true, fill: false },
      ],
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      animation: false,
      interaction: { mode: 'index', intersect: false },
      plugins: {
        legend: { position: 'top', align: 'end', labels: { boxWidth: 10, font: { size: 11 }, padding: 12 } },
        tooltip: {
          callbacks: {
            afterBody: (items) => {
              const b = buckets[items[0].dataIndex];
              if (!b) return '';
              return [`Gateway Points: ${Number(b.gateway_points || 0).toLocaleString()}`, `Upstream Credits: ${Number(b.upstream_credits || 0).toLocaleString()}`];
            },
          },
        },
      },
      scales: {
        x: { stacked: true, ticks: { maxRotation: 0, autoSkip: true, maxTicksLimit: 10, font: { size: 10 } }, grid: { display: false } },
        y: { stacked: true, beginAtZero: true, position: 'left', title: { display: true, text: '调用量', font: { size: 10 } }, grid: { color: 'rgba(0,0,0,0.04)' }, ticks: { font: { size: 10 }, precision: 0 } },
        y1: { beginAtZero: true, max: 100, position: 'right', title: { display: true, text: '成功率 %', font: { size: 10 } }, grid: { drawOnChartArea: false }, ticks: { font: { size: 10 }, callback: (v) => v + '%' } },
      },
    },
  });
}

/** Top 工具图：横向条，按上游着色；调用次数模式失败红色堆叠；支持 调用/Points/Credits 指标切换 */
function renderToolBarChart(topTools) {
  const canvas = $('#chart-tools');
  const empty = $('#chart-tools-empty');
  if (!canvas) return;
  if (chartInstances.tools) { chartInstances.tools.destroy(); chartInstances.tools = null; }

  if (!window.Chart) {
    if (empty) { empty.textContent = 'Chart.js 加载中…'; empty.classList.remove('hidden'); }
    return;
  }
  if (!topTools.length) {
    if (empty) { empty.textContent = '无工具调用数据'; empty.classList.remove('hidden'); }
    return;
  }

  const metric = logState.toolMetric || 'calls';
  const field = metric === 'points' ? 'gateway_points' : metric === 'credits' ? 'credits' : 'count';
  if (metric !== 'calls' && topTools.every((t) => !(Number(t[field]) > 0))) {
    if (empty) {
      empty.textContent = metric === 'credits' ? '所选范围 Top 工具无 Credits 消耗（该上游不按 Credits 计费）' : '所选范围 Top 工具无 Gateway Points 消耗';
      empty.classList.remove('hidden');
    }
    return;
  }
  if (empty) empty.classList.add('hidden');

  const names = topTools.map((t) => (t.tool_name.length > 22 ? t.tool_name.slice(0, 22) + '…' : t.tool_name));
  const ups = [...new Set(topTools.map((t) => t.upstream || ''))];
  let datasets;
  if (metric === 'calls') {
    datasets = ups.map((u) => ({
      label: logLabel(u),
      data: topTools.map((t) => ((t.upstream || '') === u ? Math.max(0, (t.count || 0) - (t.failed_count || 0)) : 0)),
      backgroundColor: logColorOf(u),
      stack: 'tools',
      borderRadius: 3,
    }));
    datasets.push({
      label: '失败',
      data: topTools.map((t) => t.failed_count || 0),
      backgroundColor: '#dc2626',
      stack: 'tools',
      borderRadius: 3,
    });
  } else {
    datasets = ups.map((u) => ({
      label: logLabel(u),
      data: topTools.map((t) => ((t.upstream || '') === u ? Number(t[field]) || 0 : 0)),
      backgroundColor: logColorOf(u),
      borderRadius: 3,
    }));
  }

  chartInstances.tools = new Chart(canvas, {
    type: 'bar',
    data: { labels: names, datasets },
    options: {
      indexAxis: 'y',
      responsive: true,
      maintainAspectRatio: false,
      animation: false,
      interaction: { mode: 'index', intersect: false },
      plugins: {
        legend: { position: 'top', align: 'end', labels: { boxWidth: 10, font: { size: 11 }, padding: 12 } },
        tooltip: {
          callbacks: {
            title: (items) => topTools[items[0].dataIndex]?.tool_name || '',
            afterBody: (items) => {
              const t = topTools[items[0].dataIndex];
              if (!t) return '';
              const rate = t.count > 0 ? ((t.failed_count / t.count) * 100).toFixed(1) : '0.0';
              const lines = [`调用 ${t.count} 次 · 失败 ${t.failed_count || 0} 次（${rate}%）`];
              if (t.credits) lines.push(`Credits: ${Number(t.credits).toLocaleString()}`);
              if (t.gateway_points) lines.push(`Gateway Points: ${Number(t.gateway_points).toLocaleString()}`);
              return lines;
            },
          },
        },
      },
      scales: {
        x: { stacked: metric === 'calls', beginAtZero: true, grid: { color: 'rgba(0,0,0,0.04)' }, ticks: { font: { size: 10 }, precision: 0 } },
        y: { stacked: metric === 'calls', grid: { display: false }, ticks: { font: { size: 10 } } },
      },
    },
  });
}

async function loadLogList() {
  const params = new URLSearchParams();
  if (logState.q) params.set('q', logState.q);
  if (logState.upstream) params.set('upstream', logState.upstream);
  if (logState.caller) params.set('caller', logState.caller);
  if (logState.success) params.set('success', logState.success);
  if (logState.since) params.set('since', logState.since);
  if (logState.until) params.set('until', logState.until);
  params.set('page', logState.page);
  params.set('page_size', logState.pageSize);

  const { total, items } = await api('/call-logs?' + params.toString());
  logState.total = total;
  $('#log-page-info').textContent = `共 ${total} 条 · 第 ${logState.page} / ${Math.max(1, Math.ceil(total / logState.pageSize))} 页`;
  const tbody = $('#logs-tbody');
  tbody.innerHTML = '';
  for (const l of items) {
    const tr = document.createElement('tr');
    const ts = new Date(l.ts);
    const cells = [
      td(ts.toLocaleString()),
      td(l.upstream || '—', l.upstream ? 'color:#2563eb;font-weight:500' : ''),
      td(l.caller, l.caller === 'admin' ? 'font-weight:600' : ''),
      (() => {
        const c = document.createElement('td');
        c.innerHTML = `<code>${escapeHtml(l.tool_name)}</code>`;
        if (l.tool_id) c.innerHTML += `<div class="desc">${escapeHtml(l.tool_id)}</div>`;
        return c;
      })(),
      (() => {
        const c = document.createElement('td');
        if (l.tool_type === 'write') c.innerHTML = '<span class="tag warn">write</span>';
        else if (l.tool_type === 'read') c.innerHTML = '<span class="tag ok">read</span>';
        else c.innerHTML = '<span class="muted">-</span>';
        return c;
      })(),
      td(l.duration_ms != null ? `${l.duration_ms}ms` : '-'),
      (() => {
        const c = document.createElement('td');
        if (l.cost_credits != null && l.cost_credits > 0) {
          c.innerHTML = `<span style="color:#d97706;font-weight:600">${l.cost_credits}</span>`;
        } else {
          c.innerHTML = '<span class="muted">—</span>';
        }
        return c;
      })(),
      (() => {
        const c = document.createElement('td');
        if (l.success) c.innerHTML = '<span class="tag ok">成功</span>';
        else c.innerHTML = `<span class="tag no">${l.is_error ? '失败' : '拒绝'}</span>`;
        return c;
      })(),
      (() => {
        const c = document.createElement('td');
        const shops = (() => { try { return l.shop_refs ? JSON.parse(l.shop_refs) : null; } catch { return null; } })();
        const parts = [];
        if (l.error) parts.push(`<span class="desc" style="color:#dc2626">${escapeHtml(l.error)}</span>`);
        if (shops && shops.length) parts.push(`<span class="muted">店铺: ${shops.join(', ')}</span>`);
        c.innerHTML = parts.join(' ') || '<span class="muted">—</span>';
        return c;
      })(),
    ];
    tr.append(...cells);
    tbody.appendChild(tr);
  }
  if (!items.length) {
    tbody.innerHTML = '<tr><td colspan="9" style="text-align:center;color:var(--muted);padding:30px">暂无调用记录，运营或管理员使用 MCP 网关后会自动记录</td></tr>';
  }
}

/** 构造一个简单 td（带可选内联样式） */
function td(text, style = '') {
  const c = document.createElement('td');
  c.textContent = text;
  if (style) c.setAttribute('style', style);
  return c;
}

$('#btn-log-search').addEventListener('click', async () => {
  logState.q = $('#log-search').value.trim();
  logState.upstream = $('#log-upstream-filter').value;
  logState.caller = $('#log-caller-filter').value;
  logState.success = $('#log-success-filter').value;
  syncLogDateRange();
  logState.page = 1;
  try { await loadLogs(); } catch (e) { toast(e.message); }
});
$('#log-search').addEventListener('keydown', (e) => { if (e.key === 'Enter') $('#btn-log-search').click(); });
$('#log-since-preset').addEventListener('change', () => syncLogDateRange());
$('#log-since-date').addEventListener('change', () => syncLogDateRange());
$('#log-until-date').addEventListener('change', () => syncLogDateRange());
$('#btn-log-refresh').addEventListener('click', async () => {
  const btn = $('#btn-log-refresh');
  btn.disabled = true; btn.textContent = '刷新中…';
  try { await loadLogs(); } catch (e) { toast(e.message); }
  finally { btn.disabled = false; btn.textContent = '刷新'; }
});
$('#btn-log-prev').addEventListener('click', () => { if (logState.page > 1) { logState.page--; loadLogList().catch((e) => toast(e.message)); } });
$('#btn-log-next').addEventListener('click', () => { if (logState.page * logState.pageSize < logState.total) { logState.page++; loadLogList().catch((e) => toast(e.message)); } });
$('#btn-log-clean').addEventListener('click', async () => {
  if (!confirm('清理 30 天前的调用日志？此操作不可恢复。')) return;
  try {
    const r = await api('/call-logs?days=30', { method: 'DELETE' });
    toast(`已清理 ${r.deleted} 条旧日志`);
    loadLogs().catch(() => {});
  } catch (e) { toast(e.message); }
});
$('#btn-log-export').addEventListener('click', () => {
  const params = new URLSearchParams();
  if (logState.q) params.set('q', logState.q);
  if (logState.upstream) params.set('upstream', logState.upstream);
  if (logState.caller) params.set('caller', logState.caller);
  if (logState.success) params.set('success', logState.success);
  if (logState.since) params.set('since', logState.since);
  if (logState.until) params.set('until', logState.until);
  params.set('page_size', 5000);
  const token = localStorage.getItem('lx_token');
  const url = '/api/call-logs/export.csv?' + params.toString();
  // 用隐藏 iframe 触发下载（带 Authorization header 通过 fetch → blob → a 标签）
  fetch(url, { headers: { Authorization: 'Bearer ' + token } })
    .then((r) => {
      if (!r.ok) throw new Error('导出失败: HTTP ' + r.status);
      return r.blob();
    })
    .then((blob) => {
      const a = document.createElement('a');
      const fname = `call_logs_${new Date().toISOString().slice(0, 10)}.csv`;
      a.href = URL.createObjectURL(blob); a.download = fname; a.click();
      URL.revokeObjectURL(a.href);
    })
    .catch((e) => toast(e.message));
});

/* ---------- 费用分摊（月度对账） ---------- */

const BILLING_PALETTE = ['#2563eb', '#d97706', '#16a34a', '#7c3aed', '#0891b2', '#db2777', '#65a30d', '#ea580c'];

const billingState = {
  month: new Date(Date.now() + 8 * 3600_000).toISOString().slice(0, 7), // 上海时间当前月
  report: null,
  chart: null,
  chartCmp: null,
  upColors: null,
};

function billingColorOf(upstream) {
  return (billingState.upColors && billingState.upColors.get(upstream)) || '#64748b';
}

function buildBillingColors(report) {
  const names = [];
  for (const u of report.upstreams || []) names.push(u.upstream);
  for (const it of report.items || []) if (!names.includes(it.upstream)) names.push(it.upstream);
  const map = new Map();
  names.forEach((n, i) => map.set(n, BILLING_PALETTE[i % BILLING_PALETTE.length]));
  billingState.upColors = map;
}

async function loadBilling() {
  $('#billing-month').value = billingState.month;
  try {
    const report = await api('/billing/report?month=' + encodeURIComponent(billingState.month));
    billingState.report = report;
    buildBillingColors(report);
    renderBillingSummary(report);
    renderBillingUpstreams(report);
    renderBillingTable(report);
    renderBillingChart(report);
  } catch (e) {
    toast(e.message);
  }
}

function renderBillingSummary(report) {
  const s = report.summary;
  const ops = s.total_cny ?? 0;
  const company = s.total_company_cny ?? 0;
  const sim = s.total_metered_sim_cny ?? 0;
  const totalCost = ops + company;
  const monthlyUps = (report.upstreams || []).filter((u) => u.billing_mode === 'monthly');
  const monthlyFee = monthlyUps.reduce((a, u) => a + (u.monthly_fee || 0), 0);
  const monthlyAlloc = monthlyUps.reduce((a, u) => a + (u.allocated_cny || 0), 0);
  const monthlyCompany = monthlyUps.reduce((a, u) => a + (u.company_cny || 0), 0);
  const delta = totalCost - sim;
  let deltaHtml;
  if (delta > 0.004) deltaHtml = `<span style="color:#dc2626">实际总成本比按量口径多花 ¥${delta.toFixed(2)}（超支）</span>`;
  else if (delta < -0.004) deltaHtml = `<span style="color:#059669">实际总成本比按量口径节省 ¥${Math.abs(delta).toFixed(2)}</span>`;
  else deltaHtml = '实际总成本与按量口径持平';
  const monthlySub = monthlyUps.length
    ? `${monthlyUps.length} 个包月上游 · 运营分摊 ¥${monthlyAlloc.toFixed(2)} / 公司承担 ¥${monthlyCompany.toFixed(2)}`
    : '当月无包月上游（全部按量计价）';
  $('#billing-summary').innerHTML = `
    <div class="log-stat-card credits"><div class="label">运营分摊合计（向使用者收）</div><div class="value cny-val">¥ ${ops.toFixed(2)}</div>
      <div class="muted" style="font-size:12px;margin-top:4px">公司承担 ¥${company.toFixed(2)} · 全月总成本 ¥${totalCost.toFixed(2)}</div></div>
    <div class="log-stat-card"><div class="label">包月固定月费合计</div><div class="value" style="color:#6d28d9">¥ ${monthlyFee.toFixed(2)}</div>
      <div class="muted" style="font-size:12px;margin-top:4px">${monthlySub}</div></div>
    <div class="log-stat-card"><div class="label">按量模拟对照（若全按按量单价）</div><div class="value" style="color:#0284c7">¥ ${sim.toFixed(2)}</div>
      <div class="muted" style="font-size:12px;margin-top:4px">${deltaHtml}</div></div>
    <div class="log-stat-card success"><div class="label">有效调用次数</div><div class="value">${s.success_calls}</div><div class="muted" style="font-size:12px;margin-top:4px">总调用 ${s.total_calls}（失败/空壳不参与分摊）</div></div>
    <div class="log-stat-card credits"><div class="label">上游 Credits 消耗</div><div class="value" style="color:#d97706">${Number(s.total_credits).toLocaleString()}</div></div>
    <div class="log-stat-card credits"><div class="label">网关自建分</div><div class="value" style="color:#16a34a">${Number(s.total_points).toLocaleString()}</div></div>
  `;
}

function renderBillingUpstreams(report) {
  const el = $('#billing-upstreams');
  if (!el) return;
  const ups = (report.upstreams || []).filter((u) => u.billing_mode === 'monthly');
  if (!ups.length) {
    el.style.display = 'none';
    el.innerHTML = '';
    return;
  }
  el.style.display = '';
  el.innerHTML = ups.map((u) => {
    const fee = u.monthly_fee || 0;
    const alloc = u.allocated_cny || 0;
    const comp = u.company_cny || 0;
    const sim = u.metered_sim_cny || 0;
    const allocPct = fee > 0 ? Math.min(100, (alloc / fee) * 100) : 0;
    const compPct = Math.max(0, 100 - allocPct);
    const perCall = u.per_call_fee != null ? `¥${Number(u.per_call_fee.toFixed(4))}` : '—';
    let verdictCls = 'flat';
    let verdictHtml = `按量模拟 ¥${sim.toFixed(2)} 与月费持平`;
    if ((u.success_calls || 0) === 0) {
      verdictCls = 'idle';
      verdictHtml = `当月无有效调用：月费 ¥${fee.toFixed(2)} 全额由公司承担 — 建议评估停订，或切换为按量计价`;
    } else {
      const diff = sim - fee;
      const simPct = fee > 0 ? Math.round((sim / fee) * 100) : 0;
      if (diff > 0.004) {
        verdictCls = 'save';
        verdictHtml = `按量模拟 ¥${sim.toFixed(2)} vs 月费 ¥${fee.toFixed(2)} → <b>包月节省 ¥${diff.toFixed(2)}</b>（按量用量相当于月费的 ${simPct}%）`;
      } else if (diff < -0.004) {
        verdictCls = 'over';
        verdictHtml = `按量模拟 ¥${sim.toFixed(2)} vs 月费 ¥${fee.toFixed(2)} → <b>包月超支 ¥${Math.abs(diff).toFixed(2)}</b>（按量用量仅相当于月费的 ${simPct}%）`;
      }
    }
    return `<div class="billing-up-card">
      <div class="billing-up-head">
        <span class="up-dot" style="background:${billingColorOf(u.upstream)}"></span>
        <b>${escapeHtml(u.upstream)}</b>
        <span class="badge badge-monthly">包月</span>
        ${u.company_bear_pct > 0 ? `<span class="muted">公司兜底 ${u.company_bear_pct}%</span>` : ''}
        <span class="spacer"></span>
        <span class="billing-up-fee">¥${fee.toFixed(2)} <small>/月</small></span>
      </div>
      <div class="alloc-bar" title="运营分摊 ¥${alloc.toFixed(2)}（${allocPct.toFixed(1)}%） / 公司承担 ¥${comp.toFixed(2)}（${compPct.toFixed(1)}%）">
        <i class="alloc-ops" style="width:${allocPct.toFixed(1)}%"></i>
        <i class="alloc-company" style="width:${compPct.toFixed(1)}%"></i>
      </div>
      <div class="billing-up-grid">
        <div><span class="muted">有效成功调用</span><b>${u.success_calls || 0} 次</b></div>
        <div><span class="muted">单次分摊</span><b>${perCall}</b></div>
        <div><span class="muted">运营分摊（${allocPct.toFixed(1)}%）</span><b class="cny-val">¥${alloc.toFixed(2)}</b></div>
        <div><span class="muted">公司承担（${compPct.toFixed(1)}%）</span><b style="color:#7c3aed">¥${comp.toFixed(2)}</b></div>
      </div>
      <div class="billing-up-verdict ${verdictCls}">${verdictHtml}</div>
    </div>`;
  }).join('');
}

function renderBillingTable(report) {
  const tbody = $('#billing-tbody');
  if (!report.items.length) {
    tbody.innerHTML = `<tr><td colspan="11" class="muted" style="text-align:center;padding:24px 0">该月份暂无调用数据</td></tr>`;
    return;
  }
  const maxCost = Math.max(...report.items.map((it) => it.cost_cny || 0), 0);
  // 按账号视觉聚合：同一账号只在首行显示名称
  let rows = report.by_caller.map((g) =>
    g.items.map((it, i) => {
      const callerCell = i === 0 ? `<b>${escapeHtml(g.caller)}</b>` : '';
      const isMonthly = it.billing_mode === 'monthly';
      const modeCell = isMonthly
        ? `<span class="badge badge-monthly" title="包月固定费按成功调用量权重分摊${it.per_call_fee != null ? `；单次分摊 ¥${Number(it.per_call_fee.toFixed(4))}` : ''}">包月</span>`
        : `<span class="badge badge-metered" title="按量计价">按量</span>`;
      const sim = it.metered_sim_cny ?? it.cost_cny;
      const pct = maxCost > 0 ? Math.max(2, (it.cost_cny / maxCost) * 100) : 0;
      let simExtra = '';
      if (isMonthly) {
        const d = sim - it.cost_cny;
        if (d > 0.004) simExtra = `<span class="sim-delta" style="color:#047857">省¥${d.toFixed(2)}</span>`;
        else if (d < -0.004) simExtra = `<span class="sim-delta" style="color:#dc2626">超¥${Math.abs(d).toFixed(2)}</span>`;
      }
      return `<tr>
        <td>${callerCell}</td>
        <td><span class="up-dot" style="background:${billingColorOf(it.upstream)}"></span>${escapeHtml(it.upstream)}</td>
        <td>${modeCell}</td>
        <td>${it.total_calls}</td>
        <td>${it.success_calls}</td>
        <td>${it.failed_calls > 0 ? `<span style="color:#dc2626">${it.failed_calls}</span>` : '0'}</td>
        <td>${it.empty_shell_calls > 0 ? `<span class="muted">${it.empty_shell_calls}</span>` : '0'}</td>
        <td>${it.total_credits ? Number(it.total_credits).toLocaleString() : '0'}</td>
        <td>${it.total_points ? Number(it.total_points).toLocaleString() : '0'}</td>
        <td><div class="cost-cell"><span class="cny-val">¥ ${it.cost_cny.toFixed(2)}</span><div class="share-bar"><i style="width:${pct.toFixed(1)}%"></i></div></div></td>
        <td class="muted">¥ ${sim.toFixed(2)}${simExtra}</td>
      </tr>`;
    }).join('')
  ).join('');
  const s = report.summary;
  rows += `<tr class="billing-total-row">
    <td>总计</td><td>—</td><td>—</td><td>${s.total_calls}</td><td>${s.success_calls}</td><td>—</td><td>—</td>
    <td>${Number(s.total_credits).toLocaleString()}</td><td>${Number(s.total_points).toLocaleString()}</td>
    <td class="cny-val">¥ ${s.total_cny.toFixed(2)}</td>
    <td class="muted">¥ ${(s.total_metered_sim_cny ?? 0).toFixed(2)}</td>
  </tr>`;
  const company = s.total_company_cny ?? 0;
  rows += `<tr class="billing-total-row billing-company-row">
    <td>公司承担</td><td>—</td><td>—</td><td>—</td><td>—</td><td>—</td><td>—</td><td>—</td><td>—</td>
    <td class="cny-val" style="color:#7c3aed" title="包月兜底 + 当月无人有效调用 + 舍入差">¥ ${company.toFixed(2)}</td>
    <td class="muted">—</td>
  </tr>`;
  tbody.innerHTML = rows;
}

function renderBillingChart(report) {
  if (typeof Chart === 'undefined') return;
  for (const k of ['chart', 'chartCmp']) {
    if (billingState[k]) { billingState[k].destroy(); billingState[k] = null; }
  }
  const callers = report.by_caller || [];
  if (!callers.length) {
    $('#billing-chart-wrap').style.display = 'none';
    $('#billing-chart-cmp-wrap').style.display = 'none';
    return;
  }
  $('#billing-chart-wrap').style.display = '';
  $('#billing-chart-cmp-wrap').style.display = '';
  renderBillingStackChart(report);
  renderBillingCompareChart(report);
}

function renderBillingStackChart(report) {
  const callers = report.by_caller;
  const ups = (report.upstreams || [])
    .map((u) => u.upstream)
    .filter((up) => callers.some((g) => {
      const it = g.items.find((x) => x.upstream === up);
      return it && it.cost_cny > 0;
    }));
  const company = report.summary.total_company_cny ?? 0;
  const labels = callers.map((g) => g.caller);
  const showCompany = company > 0.004;
  if (showCompany) labels.push('公司承担');
  const datasets = ups.map((up) => ({
    label: up,
    data: callers
      .map((g) => {
        const it = g.items.find((x) => x.upstream === up);
        return it ? it.cost_cny : 0;
      })
      .concat(showCompany ? [0] : []),
    backgroundColor: billingColorOf(up),
    borderRadius: 4,
    stack: 'cost',
  }));
  if (showCompany) {
    datasets.push({
      label: '公司承担',
      data: callers.map(() => 0).concat([Math.round(company * 100) / 100]),
      backgroundColor: '#94a3b8',
      borderRadius: 4,
      stack: 'cost',
    });
  }
  billingState.chart = new Chart($('#chart-billing'), {
    type: 'bar',
    data: { labels, datasets },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      plugins: {
        legend: { position: 'bottom', labels: { boxWidth: 10, boxHeight: 10, font: { size: 11 } } },
        tooltip: {
          filter: (ctx) => Number(ctx.raw) > 0,
          callbacks: {
            footer: (items) => '合计: ¥' + items.reduce((s, it) => s + Number(it.raw || 0), 0).toFixed(2),
          },
        },
      },
      scales: {
        x: { stacked: true, grid: { display: false } },
        y: { stacked: true, beginAtZero: true, ticks: { callback: (v) => '¥' + v } },
      },
    },
  });
}

function renderBillingCompareChart(report) {
  const callers = report.by_caller;
  const monthlyUps = (report.upstreams || []).filter((u) => u.billing_mode === 'monthly');
  const feeTotal = monthlyUps.reduce((a, u) => a + (u.monthly_fee || 0), 0);
  const datasets = [
    {
      label: '实际分摊',
      data: callers.map((g) => g.total_cny),
      backgroundColor: 'rgba(217,119,6,0.85)',
      borderRadius: 5,
    },
    {
      label: '按量模拟',
      data: callers.map((g) =>
        Math.round(g.items.reduce((a, it) => a + (it.metered_sim_cny ?? it.cost_cny), 0) * 100) / 100
      ),
      backgroundColor: 'rgba(56,189,248,0.75)',
      borderRadius: 5,
    },
  ];
  if (feeTotal > 0) {
    datasets.push({
      type: 'line',
      label: '包月月费合计',
      data: callers.map(() => feeTotal),
      borderColor: '#7c3aed',
      borderDash: [6, 4],
      borderWidth: 2,
      pointRadius: 0,
      fill: false,
    });
  }
  billingState.chartCmp = new Chart($('#chart-billing-cmp'), {
    type: 'bar',
    data: { labels: callers.map((g) => g.caller), datasets },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      plugins: {
        legend: { position: 'bottom', labels: { boxWidth: 10, boxHeight: 10, font: { size: 11 } } },
        tooltip: {
          callbacks: {
            label: (ctx) => `${ctx.dataset.label}: ¥${Number(ctx.raw || 0).toFixed(2)}`,
          },
        },
      },
      scales: {
        x: { grid: { display: false } },
        y: { beginAtZero: true, ticks: { callback: (v) => '¥' + v } },
      },
    },
  });
}

$('#billing-month').addEventListener('change', () => {
  billingState.month = $('#billing-month').value || billingState.month;
  loadBilling();
});
$('#btn-billing-query').addEventListener('click', () => {
  billingState.month = $('#billing-month').value || billingState.month;
  loadBilling();
});
$('#btn-billing-export').addEventListener('click', () => {
  const url = '/api/billing/export.csv?month=' + encodeURIComponent(billingState.month);
  fetch(url)
    .then((r) => {
      if (!r.ok) throw new Error('导出失败: HTTP ' + r.status);
      return r.blob();
    })
    .then((blob) => {
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob); a.download = `billing_${billingState.month}.csv`; a.click();
      URL.revokeObjectURL(a.href);
    })
    .catch((e) => toast(e.message));
});

// ---------- 单价设置弹窗 ----------

const BILLING_RATE_LABELS = [
  ['credit_price', 'Credits 单价（元/点）'],
  ['call_price', '按次单价（元/次）'],
  ['point_price', '分单价（元/分，留空按默认规则）'],
];

async function openBillingRates() {
  let data;
  try {
    data = await api('/billing/rates');
  } catch (e) {
    toast(e.message);
    return;
  }
  const list = $('#billing-rates-list');
  const upstreamIds = [...new Set([...(data.upstreams || []), ...Object.keys(data.rates.rates || {})])];
  list.innerHTML = upstreamIds.map((id) => {
    const r = (data.rates.rates || {})[id] || {};
    const mode = r.mode === 'monthly' ? 'monthly' : 'metered';
    return `<div class="row wrap" style="margin-bottom:10px;padding-bottom:8px;border-bottom:1px dashed var(--border)">
      <code style="width:96px;font-weight:600">${escapeHtml(id)}</code>
      <select data-upstream="${escapeHtml(id)}" data-rate="mode" style="width:110px" title="计费模式">
        <option value="metered"${mode === 'metered' ? ' selected' : ''}>按量计价</option>
        <option value="monthly"${mode === 'monthly' ? ' selected' : ''}>包月分摊</option>
      </select>
      ${BILLING_RATE_LABELS.map(([k, label]) => {
        const v = r[k];
        return `<input type="number" min="0" step="0.0001" data-upstream="${escapeHtml(id)}" data-rate="${k}"
          placeholder="${label}" value="${v !== undefined ? v : ''}" style="width:130px" title="${label}" />`;
      }).join('')}
      <input type="number" min="0" step="0.01" data-upstream="${escapeHtml(id)}" data-rate="monthly_fee"
        placeholder="包月费(元/月)" value="${r.monthly_fee !== undefined ? r.monthly_fee : ''}" style="width:120px" title="包月费 元/月（仅包月分摊模式生效）" />
      <input type="number" min="0" max="100" step="1" data-upstream="${escapeHtml(id)}" data-rate="company_bear_pct"
        placeholder="公司兜底%" value="${r.company_bear_pct !== undefined ? r.company_bear_pct : ''}" style="width:100px" title="公司兜底比例 0-100（仅包月分摊模式生效，默认 0=全部由使用者分摊）" />
    </div>`;
  }).join('') || '<div class="muted">暂无上游，先在「系统设置」添加并启用上游</div>';
  $('#billing-dpp').value = data.rates.default_point_price ?? '';
  $('#billing-rates-tip').textContent = '';
  $('#billing-mask').classList.remove('hidden');
}

$('#btn-billing-rates').addEventListener('click', openBillingRates);
$('#billing-modal-close').addEventListener('click', () => $('#billing-mask').classList.add('hidden'));
$('#billing-mask').addEventListener('click', (e) => { if (e.target === $('#billing-mask')) $('#billing-mask').classList.add('hidden'); });

$('#billing-rates-save').addEventListener('click', async () => {
  const rates = {};
  for (const inp of document.querySelectorAll('#billing-rates-list [data-upstream][data-rate]')) {
    const id = inp.dataset.upstream, k = inp.dataset.rate;
    if (k === 'mode') {
      (rates[id] ??= {}).mode = inp.value === 'monthly' ? 'monthly' : 'metered';
      continue;
    }
    if (inp.value === '') continue;
    const v = Number(inp.value);
    if (!Number.isFinite(v) || v < 0) {
      $('#billing-rates-tip').textContent = `${id} 的 ${k} 必须是非负数字`;
      return;
    }
    (rates[id] ??= {})[k] = v;
  }
  for (const [id, r] of Object.entries(rates)) {
    if (r.mode === 'monthly' && !(Number(r.monthly_fee) > 0)) {
      $('#billing-rates-tip').textContent = `${id} 选择包月分摊时必须填写大于 0 的包月费`;
      return;
    }
  }
  const dppRaw = $('#billing-dpp').value;
  const dpp = dppRaw === '' ? NaN : Number(dppRaw);
  if (!Number.isFinite(dpp) || dpp < 0) {
    $('#billing-rates-tip').textContent = '默认分单价必须是非负数字';
    return;
  }
  try {
    await api('/billing/rates', { method: 'PUT', body: { rates, default_point_price: dpp } });
    $('#billing-mask').classList.add('hidden');
    toast('单价已保存，报表已按新单价重估');
    loadBilling();
  } catch (e) {
    toast(e.message);
  }
});

/* ---------- 初始化 ---------- */

(async () => {
  try {
    const me = await api('/me');
    showApp(me.username);
  } catch {
    showLogin();
  }
})();

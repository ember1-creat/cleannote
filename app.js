// =====================================================================
//  올영 클린노트 — 미화 근무자 지점별 체크리스트
//  권한 2가지: 매니저(is_admin) 전체 관리 / 근무자 소속 지점의 오늘 체크리스트만
//  오전·오후로 나뉜 지점은 근무자가 자기 시간대 자료만 봄 (2026-12-14)
// =====================================================================
(() => {
  'use strict';
  const CFG = window.CONFIG || {};
  const sb = window.supabase.createClient(CFG.SUPABASE_URL, CFG.SUPABASE_ANON_KEY, {
    auth: { persistSession: true, autoRefreshToken: true },
  });
  const $ = (id) => document.getElementById(id);
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  let me = null;          // 내 profiles 행
  let branches = [];      // 전체 지점
  const isAdmin = () => !!me?.is_admin; // 매니저

  // ---------------------------------------------------------------
  //  공용 도구
  // ---------------------------------------------------------------
  function errMsg(e) {
    const m = e?.message || String(e || '');
    if (/Invalid login credentials/i.test(m)) return '아이디 또는 비밀번호가 올바르지 않습니다.';
    if (/Failed to fetch|NetworkError|Load failed/i.test(m)) return '인터넷 연결을 확인해 주세요.';
    if (/rate limit/i.test(m)) return '잠시 후 다시 시도해 주세요.';
    if (/violates foreign key/i.test(m)) return '연결된 직원이 있어 삭제할 수 없습니다.';
    if (/duplicate key.*branches_name/i.test(m)) return '같은 이름의 지점이 이미 있습니다.';
    return m;
  }
  function showBusy(text = '처리 중입니다...') { $('busy-text').textContent = text; $('busy').hidden = false; }
  function hideBusy() { $('busy').hidden = true; }

  function uiModal(msg, input = null, cancel = true, label = '') {
    return new Promise((resolve) => {
      const d = $('ui-dialog');
      if (d.open) d.close();
      const inp = $('ui-input');
      $('ui-msg').textContent = String(msg ?? '');
      inp.hidden = input === null; inp.value = input ?? '';
      inp.type = /^\d{4}-\d{2}-\d{2}$/.test(input ?? '') ? 'date' : 'text';
      $('ui-label').textContent = label; $('ui-label').hidden = input === null || !label;
      $('ui-cancel').hidden = !cancel;
      let settled = false;
      const done = (v) => { if (settled) return; settled = true; d.close(); resolve(v); };
      $('ui-form').onsubmit = (e) => { e.preventDefault(); done(input === null ? true : inp.value); };
      $('ui-cancel').onclick = () => done(input === null ? false : null);
      d.oncancel = (e) => { e.preventDefault(); done(input === null ? !cancel : null); };
      d.showModal();
      (input === null ? $('ui-ok') : inp).focus();
    });
  }
  const uiAlert = (msg) => uiModal(msg, null, false);
  const uiConfirm = (msg) => uiModal(msg);
  const uiPrompt = (msg, def = '', label = '') => uiModal(msg, def ?? '', true, label);

  // 한국 시간 기준 날짜
  const kstDate = (d = new Date()) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Seoul' }).format(d);
  const today = () => kstDate();
  const WD = ['일', '월', '화', '수', '목', '금', '토'];
  function dateLabel(ymd) {
    const [y, m, d] = ymd.split('-').map(Number);
    const wd = WD[new Date(Date.UTC(y, m - 1, d)).getUTCDay()];
    return `${m}월 ${d}일 (${wd})${ymd === today() ? ' · 오늘' : ''}`;
  }
  const timeLabel = (ts) => ts ? new Intl.DateTimeFormat('ko-KR', { timeZone: 'Asia/Seoul', hour: '2-digit', minute: '2-digit', hour12: false }).format(new Date(ts)) : '';
  const dtLabel = (ts) => ts ? new Intl.DateTimeFormat('ko-KR', { timeZone: 'Asia/Seoul', month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false }).format(new Date(ts)) : '-';
  function addDays(ymd, n) {
    const [y, m, d] = ymd.split('-').map(Number);
    return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
  }
  const loginId = (email) => String(email || '').split('@')[0];
  const branchName = (id) => branches.find((b) => b.id === id)?.name || '-';
  // 오전·오후로 나뉜 지점: 근무자는 자기 시간대의 항목·체크·사진만 볼 수 있음 (서버 권한으로 막음)
  const SHIFT = { am: '오전', pm: '오후' };
  // 요일: 1=월 … 7=일 (항목의 days가 비어 있으면 매일)
  const DAYS = ['월', '화', '수', '목', '금', '토', '일'];
  const isoDow = (ymd) => { const d = new Date(ymd + 'T00:00:00Z').getUTCDay(); return d === 0 ? 7 : d; };
  const daysLabel = (days) => {
    if (!days || days.length === 7) return '매일';
    const s = [...days].sort((a, b) => a - b).join(',');
    if (s === '1,2,3,4,5') return '평일';
    if (s === '6,7') return '주말';
    return [...days].sort((a, b) => a - b).map((d) => DAYS[d - 1]).join('·');
  };
  const brSplit = (id) => !!branches.find((b) => b.id === id)?.split_shift;
  const kstHour = () => Number(new Intl.DateTimeFormat('en-US', { timeZone: 'Asia/Seoul', hour: 'numeric', hourCycle: 'h23' }).format(new Date()));

  // 1,000건 넘는 조회를 나눠서 전부 가져옴
  async function fetchAll(build) {
    const out = [];
    for (let from = 0; ; from += 1000) {
      const { data, error } = await build().range(from, from + 999);
      if (error) throw error;
      out.push(...data);
      if (data.length < 1000) return out;
    }
  }

  // 엑셀 (xlsx-js-style: 근태 시스템과 같은 도구, 필요할 때만 불러옴)
  let xlsxLoading = null;
  function loadXlsx() {
    if (window.XLSX) return Promise.resolve();
    if (xlsxLoading) return xlsxLoading;
    xlsxLoading = new Promise((resolve, reject) => {
      const s = document.createElement('script');
      s.src = 'https://cdn.jsdelivr.net/npm/xlsx-js-style@1.2.0/dist/xlsx.bundle.js';
      s.onload = () => resolve();
      s.onerror = () => { xlsxLoading = null; reject(new Error('엑셀 도구를 불러오지 못했습니다. 인터넷 연결을 확인하세요.')); };
      document.head.appendChild(s);
    });
    return xlsxLoading;
  }
  const HEAD = { font: { bold: true }, fill: { fgColor: { rgb: 'FFE4DF' } }, border: { bottom: { style: 'thin', color: { rgb: 'BBBBBB' } } } };
  function makeSheet(X, lines, textCols = []) {
    const ws = X.utils.aoa_to_sheet(lines);
    const n = Math.max(...lines.map((l) => l.length));
    ws['!cols'] = Array.from({ length: n }, (_, c) => ({ wch: Math.min(40, Math.max(8, ...lines.map((l) => String(l[c] ?? '').length * 1.6 + 2))) }));
    for (let c = 0; c < n; c++) { const cell = ws[X.utils.encode_cell({ r: 0, c })]; if (cell) cell.s = HEAD; }
    textCols.forEach((c) => { for (let r = 1; r < Math.max(lines.length, 300); r++) { const a = X.utils.encode_cell({ r, c }); ws[a] = ws[a] || { t: 's', v: '' }; ws[a].z = '@'; } });
    if (textCols.length) ws['!ref'] = X.utils.encode_range({ s: { r: 0, c: 0 }, e: { r: Math.max(lines.length, 300) - 1, c: n - 1 } });
    return ws;
  }
  async function downloadXlsx(filename, sheets) {
    try { await loadXlsx(); } catch (e) { uiAlert(e.message); return; }
    const X = window.XLSX;
    const wb = X.utils.book_new();
    sheets.forEach((s) => X.utils.book_append_sheet(wb, makeSheet(X, s.lines, s.textCols || []), s.name));
    X.writeFile(wb, filename, { compression: true });
  }

  async function callStaff(body) {
    const { data, error } = await sb.functions.invoke('manage-staff', { body: { domain: CFG.EMAIL_DOMAIN, ...body } });
    if (error) {
      let msg = error.message;
      try { const j = await error.context.json(); if (j?.error) msg = j.error; } catch (_) { /* 그대로 */ }
      throw new Error(msg);
    }
    if (data?.error) throw new Error(data.error);
    return data;
  }

  try { if ('serviceWorker' in navigator && location.protocol === 'https:') navigator.serviceWorker.register('sw.js').catch(() => {}); } catch (_) {}

  // ---------------------------------------------------------------
  //  화면 전환 / 로그인
  // ---------------------------------------------------------------
  function showView(name) {
    $('loading-view').hidden = name !== 'loading';
    $('login-view').hidden = name !== 'login';
    $('app-view').hidden = name !== 'app';
  }

  async function loadBranches() {
    const { data, error } = await sb.from('branches').select('*').order('name');
    if (error) throw error;
    branches = data.sort(byBranch);
  }
  const activeBranches = () => branches.filter((b) => b.is_active);
  // 층 (매니저 화면용: 모든 지점)
  let allFloors = [];
  async function loadFloors() {
    const { data, error } = await sb.from('floors').select('*').order('sort').order('id');
    if (error) throw error;
    allFloors = data;
  }
  const floorsOf = (bId, activeOnly = false) => allFloors.filter((f) => f.branch_id === bId && (!activeOnly || f.is_active));
  const floorNames = (ids) => ids.map((id) => allFloors.find((f) => f.id === id)?.name).filter(Boolean).join(', ');

  // 체크박스 여러 개 고르기 창 → 고른 값 배열(취소하면 null)
  function pickMany(title, options, selected, hint = '') {
    return new Promise((resolve) => {
      const d = $('pick-dialog');
      $('pick-title').textContent = title;
      $('pick-body').innerHTML = (hint ? `<p class="muted small">${esc(hint)}</p>` : '')
        + options.map((o) => `<label class="chk"><input type="checkbox" value="${o.value}"${selected.includes(o.value) ? ' checked' : ''}> ${esc(o.label)}</label>`).join('');
      let settled = false;
      const done = (v) => { if (settled) return; settled = true; d.close(); resolve(v); };
      $('pick-form').onsubmit = (e) => { e.preventDefault(); done([...$('pick-body').querySelectorAll('input:checked')].map((i) => Number(i.value))); };
      $('pick-cancel').onclick = () => done(null);
      d.oncancel = (e) => { e.preventDefault(); done(null); };
      d.showModal();
    });
  }
  // 사용 중인 지점을 먼저(가나다순), 사용 안 하는 지점은 뒤에 표시
  const byBranch = (a, b) => (b.is_active - a.is_active) || a.name.localeCompare(b.name, 'ko');
  function fillBranchSelect(sel, { all = false, placeholder = '', list = activeBranches() } = {}) {
    const prev = sel.value;
    sel.innerHTML = (all ? '<option value="">전체 지점</option>' : '') + (placeholder ? `<option value="">${esc(placeholder)}</option>` : '')
      + list.slice().sort(byBranch).map((b) => `<option value="${b.id}">${esc(b.name)}${b.is_active ? '' : ' (사용 안 함)'}</option>`).join('');
    if ([...sel.options].some((o) => o.value === prev)) sel.value = prev;
  }

  async function enterApp(user) {
    const { data, error } = await sb.from('profiles').select('*').eq('id', user.id).maybeSingle();
    if (error || !data || data.deleted_at) {
      await sb.auth.signOut({ scope: 'local' });
      showView('login');
      $('login-error').textContent = '사용자 정보를 불러오지 못했습니다. 매니저에게 문의하세요.';
      $('login-error').hidden = false;
      return;
    }
    me = data;
    try { await loadBranches(); if (data.is_admin) await loadFloors(); } catch (e) { uiAlert(errMsg(e)); }
    const bn = me.branch_id ? branchName(me.branch_id) : '';
    $('user-name').textContent = bn && !isAdmin() ? `${bn} · ${me.name}님` : `${me.name}님`;
    $('tabs').hidden = !isAdmin();
    ck.branch = isAdmin() ? (activeBranches()[0]?.id ?? null) : me.branch_id;
    ck.date = today();
    $('ck-filters').hidden = !isAdmin();
    if (isAdmin()) fillBranchSelect($('ck-branch-sel'));
    showView('app');
    switchTab(isAdmin() ? 'status' : 'check');
  }

  $('login-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    $('login-error').hidden = true;
    let id = $('login-id').value.trim().toLowerCase();
    if (!id.includes('@') && CFG.EMAIL_DOMAIN) id = `${id}@${CFG.EMAIL_DOMAIN}`;
    const btn = e.submitter; btn.disabled = true;
    showBusy('로그인 중');
    let error = null; let data = null;
    try {
      for (let attempt = 1; attempt <= 3; attempt++) {
        const res = await sb.auth.signInWithPassword({ email: id, password: $('login-pw').value }).catch((err) => ({ error: err }));
        error = res.error; data = res.data;
        if (!error || /Invalid login credentials/i.test(error.message || '')) break;
        await sleep(1500 * attempt);
      }
      if (!error) { $('login-pw').value = ''; await enterApp(data.user); }
    } finally { hideBusy(); btn.disabled = false; }
    if (error) { $('login-error').textContent = errMsg(error); $('login-error').hidden = false; }
  });

  $('logout-btn').addEventListener('click', async () => {
    if (!(await uiConfirm('로그아웃할까요?'))) return;
    await sb.auth.signOut({ scope: 'local' });
    me = null;
    showView('login');
  });

  // 탭
  let currentTab = 'check';
  function switchTab(v) {
    currentTab = v;
    document.querySelectorAll('.tab').forEach((t) => t.classList.toggle('active', t.dataset.view === v));
    document.querySelectorAll('.view').forEach((el) => { el.hidden = el.id !== `view-${v}`; });
    ({ check: loadCheck, status: loadStatus, items: loadItemsAdmin, branches: loadBranchesAdmin, staff: loadStaff, photos: loadPhotos })[v]?.();
  }
  document.querySelectorAll('.tab').forEach((t) => t.addEventListener('click', () => switchTab(t.dataset.view)));

  // ---------------------------------------------------------------
  //  체크리스트 (층별 · 완료 사진)
  // ---------------------------------------------------------------
  const ck = { branch: null, date: null, floor: null, shift: null, items: [], checks: new Map(), floors: [], mine: null };
  const ckKey = (item, floor) => `${item}|${floor}`;
  const canEditDate = () => isAdmin() || ck.date === today();
  // 체크할 수 있는 층: 매니저는 전부, 근무자는 담당 층 (담당 층이 하나도 없으면 소속 지점 모든 층)
  const canFloor = (fid) => isAdmin() || !ck.mine || ck.mine.has(fid);
  const activeFloors = () => ck.floors.filter((f) => f.is_active);
  const floorName = (fid) => ck.floors.find((f) => f.id === fid)?.name || '';
  const itemsOn = (fid) => ck.items.filter((i) => !i.floor_ids || i.floor_ids.includes(fid));

  async function loadCheck(silent = false) {
    if (!ck.date) ck.date = today();
    // 날짜가 바뀐 채로 열어 둔 근무자 화면은 오늘로 맞춤
    if (!isAdmin()) ck.date = today();
    $('ck-date').value = ck.date; $('ck-date').max = isAdmin() ? '' : today();
    if (isAdmin()) $('ck-branch-sel').value = ck.branch ?? '';
    // 근무자: 매니저가 오전·오후 나누기를 바꿨을 수 있으니 지점 정보를 새로 받음
    if (!isAdmin() && !silent) await loadBranches().catch(() => {});
    const split = !!ck.branch && brSplit(ck.branch);
    if (!split) ck.shift = null;
    else if (!isAdmin()) ck.shift = me.shift || null;
    else if (!ck.shift) ck.shift = kstHour() < 14 ? 'am' : 'pm';
    $('ck-branch').textContent = ck.branch ? branchName(ck.branch) + (ck.shift ? ` · ${SHIFT[ck.shift]}` : '') : '소속 지점 없음';
    $('ck-shifts').hidden = !(isAdmin() && split);
    $('ck-shifts').innerHTML = Object.entries(SHIFT).map(([k, v]) => `<button type="button" class="seg-btn${ck.shift === k ? ' sel' : ''}" data-shift="${k}">${v}</button>`).join('');
    $('view-check').classList.toggle('readonly', !canEditDate());
    if (!ck.branch || (split && !ck.shift)) {
      $('ck-list').innerHTML = ''; $('ck-floors').hidden = true; $('ck-floor-note').hidden = true; $('ck-empty').hidden = false;
      $('ck-empty').innerHTML = isAdmin() ? '지점을 먼저 등록하세요.'
        : !ck.branch ? '소속 지점이 지정되지 않았습니다.<br>매니저에게 문의하세요.'
          : '근무 시간대(오전·오후)가 지정되지 않았습니다.<br>매니저에게 문의하세요.';
      $('ck-date-label').textContent = isAdmin() ? dateLabel(ck.date) : `${me.name}님 · ${dateLabel(ck.date)}`;
      setRing(0, 0); return;
    }
    if (!silent) $('ck-list').innerHTML = '<p class="empty">불러오는 중...</p>';
    let itQ = sb.from('checklist_items').select('*').eq('branch_id', ck.branch).eq('is_active', true);
    if (split) itQ = itQ.eq('shift', ck.shift);
    const [fl, wf, it, ch] = await Promise.all([
      sb.from('floors').select('*').eq('branch_id', ck.branch).order('sort').order('id'),
      isAdmin() ? { data: [] } : sb.from('worker_floors').select('floor_id').eq('user_id', me.id),
      itQ.order('sort').order('id'),
      sb.from('checklist_checks').select('*').eq('branch_id', ck.branch).eq('work_date', ck.date),
    ]);
    const err = fl.error || wf.error || it.error || ch.error;
    if (err) { $('ck-list').innerHTML = `<p class="empty">${esc(errMsg(err))}</p>`; return; }
    ck.floors = fl.data;
    const mine = wf.data.map((r) => r.floor_id).filter((id) => ck.floors.some((f) => f.id === id));
    ck.mine = mine.length ? new Set(mine) : null;
    const dow = isoDow(ck.date);
    ck.items = it.data.filter((i) => !i.days || i.days.includes(dow)); // 그날 요일에 하는 항목만
    const itemIds = new Set(ck.items.map((i) => i.id)); // 나뉜 지점: 지금 보는 시간대의 체크만
    ck.checks = new Map(ch.data.filter((c) => itemIds.has(c.item_id)).map((c) => [ckKey(c.item_id, c.floor_id), c]));
    // 처음 열 때는 내 담당 층부터
    if (!activeFloors().some((f) => f.id === ck.floor)) ck.floor = (activeFloors().find((f) => canFloor(f.id)) || activeFloors()[0])?.id ?? null;
    await signPhotos();
    renderCheck();
  }

  // 비공개 사진은 1시간짜리 임시 주소로 보여 줌
  const MAX_PHOTOS = 3;
  const photosOf = (c) => c?.photo_paths || [];
  const photoUrl = new Map();
  async function signPhotos() {
    const paths = [...ck.checks.values()].flatMap(photosOf).filter((p) => !photoUrl.has(p));
    if (!paths.length) return;
    const { data } = await sb.storage.from('photos').createSignedUrls(paths, 3600);
    (data || []).forEach((d) => { if (d.signedUrl) photoUrl.set(d.path, d.signedUrl); });
  }

  function setRing(done, total) {
    const pct = total ? Math.round((done / total) * 100) : 0;
    const all = total > 0 && done === total;
    $('ck-ring-fg').style.strokeDasharray = `${pct} 100`;
    $('ck-pct').textContent = total ? `${pct}%` : '-';
    $('ck-ring').classList.toggle('done', all);
    $('ck-ring').closest('.hero').classList.toggle('all-done', all);
    $('ck-meta').textContent = !total ? '' : all ? '✓ 모든 항목 완료' : `${done}/${total} 완료 · 남은 항목 ${total - done}개`;
  }
  const floorCount = (fid) => { const its = itemsOn(fid); return [its.filter((i) => ck.checks.has(ckKey(i.id, fid))).length, its.length]; };
  const MEMO_ICON = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z"/></svg>';
  const CAM_ICON = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M14.5 4h-5L7 7H4a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V9a2 2 0 0 0-2-2h-3l-2.5-3z"/><circle cx="12" cy="13" r="3.5"/></svg>';

  function renderCheck() {
    const floors = activeFloors();
    // 진행률: 근무자는 내 담당 층, 매니저(또는 담당 층 없음)는 지점 전체
    const ringFloors = floors.filter((f) => isAdmin() || !ck.mine || ck.mine.has(f.id));
    const sum = ringFloors.reduce((a, f) => { const [d, t] = floorCount(f.id); return [a[0] + d, a[1] + t]; }, [0, 0]);
    setRing(sum[0], sum[1]);
    const mineTxt = !isAdmin() && ck.mine ? ` · 담당 ${floors.filter((f) => ck.mine.has(f.id)).map((f) => f.name).join('·')}` : '';
    $('ck-date-label').textContent = isAdmin() ? dateLabel(ck.date) : `${me.name}님${mineTxt} · ${dateLabel(ck.date)}`;

    $('ck-floors').hidden = floors.length < 2;
    $('ck-floors').innerHTML = floors.map((f) => {
      const [d, t] = floorCount(f.id);
      return `<button type="button" class="floor-tab${f.id === ck.floor ? ' sel' : ''}${t && d === t ? ' full' : ''}${!isAdmin() && ck.mine?.has(f.id) ? ' mine' : ''}" data-floor="${f.id}">
        <b>${esc(f.name)}</b><small>${t ? `${d}/${t}` : '-'}</small></button>`;
    }).join('');

    const editDate = canEditDate();
    const editFloor = canFloor(ck.floor);
    const edit = editDate && editFloor;
    const note = !editDate ? '지난 날짜는 보기만 할 수 있습니다.' : !editFloor ? '다른 담당자의 층입니다. 보기만 할 수 있습니다.' : '';
    $('ck-floor-note').hidden = !note; $('ck-floor-note').textContent = note;
    $('view-check').classList.toggle('readonly', !edit);

    const items = ck.floor ? itemsOn(ck.floor) : [];
    $('ck-empty').hidden = items.length > 0;
    $('ck-empty').innerHTML = !floors.length ? '등록된 층이 없습니다.<br>매니저에게 문의하세요.' : '이 층에 등록된 점검 항목이 없습니다.<br>매니저에게 문의하세요.';
    const groups = [];
    items.forEach((i) => {
      let g = groups.find((x) => x.area === i.area);
      if (!g) groups.push(g = { area: i.area, items: [] });
      g.items.push(i);
    });
    $('ck-list').innerHTML = groups.map((g) => {
      const done = g.items.filter((i) => ck.checks.has(ckKey(i.id, ck.floor))).length;
      return `${g.area || groups.length > 1 ? `<div class="area"><span>${esc(g.area || '기타')}</span><span>${done}/${g.items.length}</span></div>` : ''}`
        + g.items.map((i) => {
          const k = ckKey(i.id, ck.floor);
          const c = ck.checks.get(k);
          const ps = photosOf(c);
          const thumbs = ps.length
            ? `<div class="thumbs">${ps.map((p, n) => `<button class="thumb" type="button" data-photo="${i.id}" data-n="${n}" aria-label="사진 ${n + 1} 보기">${photoUrl.get(p) ? `<img src="${esc(photoUrl.get(p))}" alt="">` : CAM_ICON}</button>`).join('')}</div>`
            : c?.photo_archived_at ? '<div class="thumbs"><span class="thumb arch" title="사진은 PC에 보관됨">보관</span></div>' : '';
          const canAdd = edit && ps.length < MAX_PHOTOS;
          return `<div class="ck-item${c ? ' on' : ''}${pending.has(k) ? ' busy' : ''}" data-id="${i.id}" role="checkbox" aria-checked="${!!c}" tabindex="0">
            <span class="box"></span>
            <div class="txt"><div class="t">${esc(i.title)}${i.photo_required && !c ? ' <span class="cam-tag">사진</span>' : ''}${i.days && !['평일', '매일'].includes(daysLabel(i.days)) ? ` <span class="day-tag">${daysLabel(i.days)}</span>` : ''}</div>
              ${c ? `<div class="who">${esc(c.checked_by_name || '')} · ${timeLabel(c.checked_at)}</div>` : ''}
              ${pending.has(k) ? `<div class="saving">${pendingPhoto.has(k) ? '사진 올리는 중' : c ? '저장 중' : '해제 중'}</div>` : ''}
              ${c?.note ? `<div class="note">${esc(c.note)}</div>` : ''}
              ${thumbs}</div>
            ${canAdd ? `<button class="btn ghost memo cam" type="button" data-cam="${i.id}" aria-label="사진 추가" title="사진 추가 (${ps.length}/${MAX_PHOTOS})">${CAM_ICON}${ps.length ? `<small>${ps.length}/${MAX_PHOTOS}</small>` : ''}</button>` : ''}
            ${edit ? `<button class="btn ghost memo${c?.note ? ' has' : ''}" type="button" data-memo="${i.id}" aria-label="메모" title="메모">${MEMO_ICON}</button>` : ''}
          </div>`;
        }).join('');
    }).join('');
  }

  // 사진 규격: 긴 변 최대 1280px, 1장 300KB 이하(JPEG). 넘으면 화질 → 크기 순으로 낮춰 다시 만듦
  //  아래쪽에 지점·층·항목·시각을 새겨 증빙으로 씀
  const PHOTO_SIDE = 1280; const PHOTO_KB = 300;
  async function compressPhoto(file, label) {
    const url = URL.createObjectURL(file);
    try {
      const img = await new Promise((res, rej) => {
        const im = new Image();
        im.onload = () => res(im);
        im.onerror = () => rej(new Error('이 사진은 열 수 없습니다.\n카메라 설정에서 사진 형식을 JPG(높은 호환성)로 바꿔 주세요.'));
        im.src = url;
      });
      const draw = (side, q) => {
        const s = Math.min(1, side / Math.max(img.naturalWidth, img.naturalHeight));
        const w = Math.round(img.naturalWidth * s); const h = Math.round(img.naturalHeight * s);
        const cv = document.createElement('canvas'); cv.width = w; cv.height = h;
        const g = cv.getContext('2d');
        g.drawImage(img, 0, 0, w, h);
        const fs = Math.max(13, Math.round(w / 42));
        g.font = `600 ${fs}px Pretendard, sans-serif`;
        const pad = Math.round(fs * 0.5);
        g.fillStyle = 'rgba(0,0,0,.5)';
        g.fillRect(0, h - fs - pad * 2, Math.min(w, g.measureText(label).width + pad * 2), fs + pad * 2);
        g.fillStyle = '#fff'; g.textBaseline = 'bottom';
        g.fillText(label, pad, h - pad);
        return new Promise((res) => cv.toBlob(res, 'image/jpeg', q));
      };
      let blob = null;
      for (let side = PHOTO_SIDE; side >= 640; side = Math.round(side * 0.8)) {
        for (const q of [0.8, 0.7, 0.6, 0.5]) {
          blob = await draw(side, q);
          if (!blob) throw new Error('사진을 처리하지 못했습니다.');
          if (blob.size <= PHOTO_KB * 1024) return blob;
        }
      }
      return blob; // 아주 복잡한 사진: 가장 작게 만든 것
    } finally { URL.revokeObjectURL(url); }
  }

  // 누르면 화면에 바로 반영하고(현장 인터넷이 느려도 답답하지 않게), 저장 실패 시 되돌림
  //  photo: { add: blob } 사진 추가 / { remove: path } 사진 1장 삭제 / { replace: path, add: blob } 다시 찍기
  const pending = new Set();
  const pendingPhoto = new Set(); // 사진을 올리는 중인 항목 ('사진 올리는 중' 표시)
  async function setCheck(itemId, checked, note, photo = null) {
    const floor = ck.floor; const k = ckKey(itemId, floor);
    if (pending.has(k)) return;
    const before = ck.checks.get(k);
    const cur = photosOf(before);
    pending.add(k);
    if (photo?.add) pendingPhoto.add(k);
    let local = null;
    // 화면에 먼저 보여 줄 사진 목록 (새 사진은 아직 서버 주소가 없어 임시 주소)
    const listWith = (newPath) => {
      if (!photo) return cur;
      const out = cur.filter((p) => p !== photo.remove);
      if (!newPath) return out;
      const at = photo.replace ? cur.indexOf(photo.replace) : -1;
      if (at >= 0) { out.splice(out.indexOf(photo.replace), 1, newPath); return out; }
      return [...out, newPath];
    };
    if (checked) {
      if (photo?.add) { local = URL.createObjectURL(photo.add); photoUrl.set(`local:${local}`, local); }
      ck.checks.set(k, { ...before, item_id: itemId, floor_id: floor, checked_by_name: me.name, checked_at: new Date().toISOString(),
        note: (note || '').trim() || null, photo_paths: listWith(local && `local:${local}`) });
    } else ck.checks.delete(k);
    renderCheck();
    const date = ck.date; const branch = ck.branch;
    let path = null; let data = null; let error = null;
    if (photo?.add) {
      // 사진 폴더: 지점/날짜/시간대(am·pm, 나누지 않은 지점은 all)
      const shift = ck.items.find((i) => i.id === itemId)?.shift || 'all';
      path = `${branch}/${date}/${shift}/${itemId}-${floor}-${Date.now()}.jpg`;
      ({ error } = await sb.storage.from('photos').upload(path, photo.add, { contentType: 'image/jpeg' }));
    }
    if (!error) {
      ({ data, error } = await sb.rpc('set_check', {
        p_item_id: itemId, p_floor_id: floor, p_checked: checked, p_note: note ?? null,
        p_date: isAdmin() ? date : null, p_photo_paths: photo ? listWith(path) : null,
      }));
      if (error && path) sb.storage.from('photos').remove([path]).catch(() => {});
    }
    pending.delete(k); pendingPhoto.delete(k);
    // 빠진 사진(삭제·다시 찍기·체크 해제)은 서버에서도 지움
    if (!error && data?.old_photos?.length) sb.storage.from('photos').remove(data.old_photos).catch(() => {});
    if (date !== ck.date || branch !== ck.branch) return; // 그 사이 다른 날짜·지점으로 옮김
    if (error) {
      if (before) ck.checks.set(k, before); else ck.checks.delete(k);
      renderCheck();
      uiAlert(`저장하지 못했습니다.\n${errMsg(error)}`);
      return;
    }
    if (checked && data?.row) {
      if (local && path) photoUrl.set(path, local);
      ck.checks.set(k, data.row);
    }
    renderCheck();
  }

  // 카메라: 항목을 정해 두고 파일 선택(휴대폰은 카메라)을 연다
  let photoFor = null;
  function takePhoto(itemId, opts = {}) {
    const k = ckKey(itemId, ck.floor);
    if (pending.has(k)) { uiAlert('사진을 올리는 중입니다. 잠시 후 다시 시도하세요.'); return; }
    if (!opts.replace && photosOf(ck.checks.get(k)).length >= MAX_PHOTOS) { uiAlert(`사진은 항목마다 ${MAX_PHOTOS}장까지 올릴 수 있습니다.`); return; }
    photoFor = { itemId, floor: ck.floor, ...opts };
    $('photo-input').value = '';
    $('photo-input').click();
  }
  $('photo-input').addEventListener('change', async (e) => {
    const f = e.target.files[0];
    const t = photoFor; photoFor = null;
    if (!f || !t || t.floor !== ck.floor) return;
    const item = ck.items.find((i) => i.id === t.itemId);
    let blob;
    try {
      const label = `${branchName(ck.branch)}${ck.shift ? ` ${SHIFT[ck.shift]}` : ''} ${floorName(t.floor)} ·${item?.title || ''} · ${ck.date} ${timeLabel(new Date().toISOString())}`;
      blob = await compressPhoto(f, label);
    } catch (err) { uiAlert(err.message); return; }
    const cur = ck.checks.get(ckKey(t.itemId, t.floor));
    setCheck(t.itemId, true, t.note ?? cur?.note ?? null, { add: blob, replace: t.replace });
  });
  $('photo-input').addEventListener('cancel', () => { photoFor = null; });

  $('ck-floors').addEventListener('click', (e) => {
    const b = e.target.closest('[data-floor]');
    if (!b) return;
    ck.floor = Number(b.dataset.floor);
    renderCheck();
  });

  $('ck-list').addEventListener('click', async (e) => {
    const ph = e.target.closest('[data-photo]');
    if (ph) { e.stopPropagation(); openPhoto(Number(ph.dataset.photo), Number(ph.dataset.n)); return; }
    if (e.target.closest('.thumb')) return;
    if (!canEditDate() || !canFloor(ck.floor)) return;
    const cam = e.target.closest('[data-cam]');
    if (cam) { e.stopPropagation(); takePhoto(Number(cam.dataset.cam)); return; }
    const memo = e.target.closest('[data-memo]');
    if (memo) {
      e.stopPropagation();
      const id = Number(memo.dataset.memo);
      const it = ck.items.find((i) => i.id === id);
      const c = ck.checks.get(ckKey(id, ck.floor));
      const needPhoto = !c && it?.photo_required && !isAdmin();
      const v = await uiPrompt(`메모 · ${it?.title || ''}\n${needPhoto ? '저장하면 사진을 찍습니다.' : '저장하면 이 항목도 체크됩니다.'}`, c?.note || '', '메모 (예: 휴지 재고 부족)');
      if (v === null) return;
      if (needPhoto) takePhoto(id, { note: v.slice(0, 200) });
      else setCheck(id, true, v.slice(0, 200));
      return;
    }
    const row = e.target.closest('.ck-item');
    if (!row) return;
    const id = Number(row.dataset.id);
    const it = ck.items.find((i) => i.id === id);
    const c = ck.checks.get(ckKey(id, ck.floor));
    if (c) {
      const n = photosOf(c).length;
      const lost = [n && `사진 ${n}장`, c.note && '메모'].filter(Boolean).join('과 ');
      if (lost && !(await uiConfirm(`체크를 해제할까요?\n남긴 ${lost}도 지워집니다.`))) return;
      setCheck(id, false, null);
    } else if (it?.photo_required && !isAdmin()) takePhoto(id); // 매니저는 사진 없이 체크 가능 (사진은 카메라 버튼으로)
    else setCheck(id, true, null);
  });
  $('ck-shifts').addEventListener('click', (e) => {
    const b = e.target.closest('[data-shift]');
    if (!b || b.dataset.shift === ck.shift) return;
    ck.shift = b.dataset.shift; ck.floor = null;
    loadCheck();
  });
  $('ck-list').addEventListener('keydown', (e) => {
    if ((e.key === ' ' || e.key === 'Enter') && e.target.classList.contains('ck-item')) { e.preventDefault(); e.target.click(); }
  });

  // 사진 크게 보기: ‹ › 로 넘기고, 편집 가능하면 이 사진 삭제·다시 찍기
  let pv = null;
  function openPhoto(itemId, n = 0) {
    pv = { itemId, n };
    renderPhotoView();
    if (!$('photo-dialog').open) $('photo-dialog').showModal();
  }
  function renderPhotoView() {
    const c = ck.checks.get(ckKey(pv.itemId, ck.floor));
    const ps = photosOf(c);
    if (!ps.length) { $('photo-dialog').close(); return; }
    pv.n = Math.min(pv.n, ps.length - 1);
    const it = ck.items.find((i) => i.id === pv.itemId);
    $('pv-title').textContent = `${it?.title || ''} · ${floorName(ck.floor)}\n${c.checked_by_name || ''} ${timeLabel(c.checked_at)}`;
    $('pv-img').src = photoUrl.get(ps[pv.n]) || '';
    $('pv-count').textContent = ps.length > 1 ? `${pv.n + 1} / ${ps.length}` : '';
    $('pv-prev').hidden = $('pv-next').hidden = ps.length < 2;
    $('pv-prev').disabled = pv.n === 0; $('pv-next').disabled = pv.n === ps.length - 1;
    const edit = canEditDate() && canFloor(ck.floor) && !ps[pv.n].startsWith('local:');
    $('pv-retake').hidden = $('pv-del').hidden = !edit;
  }
  $('pv-prev').addEventListener('click', () => { pv.n--; renderPhotoView(); });
  $('pv-next').addEventListener('click', () => { pv.n++; renderPhotoView(); });
  $('pv-retake').addEventListener('click', () => {
    const path = photosOf(ck.checks.get(ckKey(pv.itemId, ck.floor)))[pv.n];
    $('photo-dialog').close();
    takePhoto(pv.itemId, { replace: path });
  });
  $('pv-del').addEventListener('click', async () => {
    const c = ck.checks.get(ckKey(pv.itemId, ck.floor));
    const it = ck.items.find((i) => i.id === pv.itemId);
    const ps = photosOf(c); const path = ps[pv.n];
    $('photo-dialog').close();
    // 사진 필수 항목의 마지막 사진을 지우면 체크도 해제
    const last = ps.length === 1 && it?.photo_required && !isAdmin();
    if (!(await uiConfirm(last ? '마지막 사진입니다.\n지우면 이 항목의 체크도 해제됩니다.' : '이 사진을 삭제할까요?'))) return;
    if (last) setCheck(pv.itemId, false, null);
    else setCheck(pv.itemId, true, c?.note ?? null, { remove: path });
  });
  $('pv-close').addEventListener('click', () => $('photo-dialog').close());
  $('photo-dialog').addEventListener('click', (e) => { if (e.target === $('photo-dialog')) $('photo-dialog').close(); });

  $('ck-date').addEventListener('change', () => { ck.date = $('ck-date').value || today(); loadCheck(); });
  $('ck-branch-sel').addEventListener('change', () => { ck.branch = Number($('ck-branch-sel').value) || null; ck.floor = null; ck.shift = null; loadCheck(); });
  // 날짜 ‹ › 버튼: 하루씩 이동 (max가 있으면 그 이후로는 못 감)
  document.addEventListener('click', (e) => {
    const b = e.target.closest('[data-nav]');
    if (!b) return;
    const inp = $(b.dataset.nav);
    const next = addDays(inp.value || today(), Number(b.dataset.d));
    if (inp.max && next > inp.max) return;
    inp.value = next;
    inp.dispatchEvent(new Event('change'));
  });

  // 같은 지점 다른 근무자의 체크를 반영: 화면이 보일 때 1분마다, 다시 열 때 새로 불러옴 (사진 찍는 중에는 멈춤)
  const quiet = () => me && currentTab === 'check' && !document.hidden && !document.querySelector('dialog[open]') && !photoFor && !pending.size;
  setInterval(() => { if (quiet()) loadCheck(true); }, 60 * 1000);
  document.addEventListener('visibilitychange', () => { if (quiet()) loadCheck(true); });

  // ---------------------------------------------------------------
  //  현황 (매니저)
  // ---------------------------------------------------------------
  async function loadStatus() {
    if (!$('st-date').value) $('st-date').value = today();
    $('st-list').innerHTML = '<p class="empty">불러오는 중...</p>';
    // 지난주 이전 사진이 서버에 남아 있으면 정리 안내
    sb.from('checklist_checks').select('id', { count: 'exact', head: true }).neq('photo_paths', '{}').lt('work_date', weekStart(today()))
      .then(({ count }) => { $('st-photo-note').hidden = !count; $('st-photo-cnt').textContent = count || 0; });
    const [{ data, error }, det] = await Promise.all([
      sb.rpc('branch_status', { p_date: $('st-date').value }),
      sb.rpc('status_detail', { p_date: $('st-date').value }),
      loadBranches().catch(() => {}), loadFloors().catch(() => {}),
    ]);
    if (error) { $('st-list').innerHTML = `<p class="empty bad">${esc(errMsg(error))}</p>`; return; }
    stDetail = det.data || [];
    stRows = data.map((r) => ({ ...r, st: !r.total ? 'empty' : r.done === r.total ? 'full' : r.done ? 'part' : 'none' }));
    renderStatus();
  }
  // 지점 카드 아래 작은 줄: 시간대·층별 완료 수 (어느 층이 밀렸는지)
  let stDetail = [];
  function statusSub(bId) {
    const rows = stDetail.filter((r) => r.branch_id === bId);
    const fl = floorsOf(bId, true);
    const split = brSplit(bId);
    if (!rows.length || (!split && fl.length < 2)) return '';
    const line = (shift) => {
      const rs = rows.filter((r) => (r.shift || null) === shift);
      const parts = fl.map((f) => rs.find((r) => r.floor_id === f.id)).filter(Boolean)
        .map((r) => `<span class="${r.done === r.total ? 'g' : r.done ? '' : 'r'}">${esc(fl.find((f) => f.id === r.floor_id).name)} ${r.done}/${r.total}</span>`);
      if (!split) return parts.join(' · ');
      const d = rs.reduce((a, r) => a + r.done, 0); const t = rs.reduce((a, r) => a + r.total, 0);
      return `<b>${SHIFT[shift]} ${d}/${t}</b>${fl.length > 1 && parts.length ? ` ${parts.join(' · ')}` : ''}`;
    };
    return `<span class="sub">${(split ? ['am', 'pm'] : [null]).map((s) => `<span class="ln">${line(s)}</span>`).join('')}</span>`;
  }
  // 상태 순서: 미시작 → 진행 중 → 완료 → 항목 없음 (손볼 지점이 위로)
  const ST = { none: ['미시작', 'r'], part: ['진행 중', 'y'], full: ['완료', 'g'], empty: ['항목 없음', ''] };
  let stRows = []; let stFilter = '';
  function renderStatus() {
    const order = Object.keys(ST);
    const cnt = Object.fromEntries(order.map((k) => [k, stRows.filter((r) => r.st === k).length]));
    $('st-chips').innerHTML = `<button class="chip${stFilter ? '' : ' sel'}" data-st="">전체 ${stRows.length}</button>`
      + order.filter((k) => cnt[k] || k !== 'empty').map((k) => `<button class="chip ${ST[k][1]}${stFilter === k ? ' sel' : ''}" data-st="${k}">${ST[k][0]} ${cnt[k]}</button>`).join('');
    const rows = stRows.filter((r) => !stFilter || r.st === stFilter)
      .sort((a, b) => order.indexOf(a.st) - order.indexOf(b.st) || (a.done / (a.total || 1)) - (b.done / (b.total || 1)));
    $('st-list').innerHTML = rows.map((r) => {
      const pct = r.total ? Math.round((r.done / r.total) * 100) : 0;
      return `<button class="st-row ${r.st}" data-b="${r.branch_id}" type="button">
        <span class="top"><span class="nm">${esc(r.branch_name)}</span>
          <span class="cnt">${r.total ? `${r.done}/${r.total} <small>${pct}%</small>` : '<small>항목 없음</small>'}</span></span>
        <span class="bar${r.st === 'full' ? ' full' : ''}"><i style="width:${pct}%"></i></span>
        ${statusSub(r.branch_id)}
        <span class="last">${r.last_at ? `마지막 체크 ${timeLabel(r.last_at)} · ${esc(r.last_by || '')}` : '아직 체크 없음'}</span>
      </button>`;
    }).join('') || `<p class="empty">${stRows.length ? '해당하는 지점이 없습니다.' : '사용 중인 지점이 없습니다.'}</p>`;
  }
  $('st-chips').addEventListener('click', (e) => {
    const c = e.target.closest('[data-st]');
    if (!c) return;
    stFilter = c.dataset.st; renderStatus();
  });
  $('st-date').addEventListener('change', loadStatus);
  $('st-photo-go').addEventListener('click', () => switchTab('photos'));
  $('st-list').addEventListener('click', (e) => {
    const r = e.target.closest('[data-b]');
    if (!r) return;
    ck.branch = Number(r.dataset.b); ck.date = $('st-date').value; ck.floor = null; ck.shift = null;
    switchTab('check');
  });

  // ---------------------------------------------------------------
  //  항목 관리 (매니저)
  // ---------------------------------------------------------------
  let adminItems = []; let itShown = []; let itShift = 'am';
  async function loadItemsAdmin() {
    await Promise.all([loadBranches(), loadFloors()]).catch(() => {});
    fillBranchSelect($('it-branch'), { list: branches });
    const bId = Number($('it-branch').value);
    const split = brSplit(bId);
    // 복사해 올 목록: 다른 지점(나뉜 지점은 오전·오후 따로) + 이 지점의 다른 시간대
    const srcs = [];
    if (split) srcs.push({ v: `${bId}:${itShift === 'am' ? 'pm' : 'am'}`, l: `이 지점 ${SHIFT[itShift === 'am' ? 'pm' : 'am']} 항목` });
    branches.filter((b) => b.id !== bId).sort(byBranch).forEach((b) => {
      const off = b.is_active ? '' : ' (사용 안 함)';
      if (b.split_shift) Object.entries(SHIFT).forEach(([k, v]) => srcs.push({ v: `${b.id}:${k}`, l: `${b.name} ${v}${off}` }));
      else srcs.push({ v: `${b.id}:`, l: b.name + off });
    });
    $('it-copy-from').innerHTML = '<option value="">가져올 목록 선택</option>' + srcs.map((s) => `<option value="${s.v}">${esc(s.l)}</option>`).join('');
    if (!bId) { $('it-list').innerHTML = ''; $('it-shifts').hidden = true; $('it-empty').hidden = false; $('it-empty').textContent = '지점을 먼저 등록하세요.'; return; }
    const { data, error } = await sb.from('checklist_items').select('*').eq('branch_id', bId).order('sort').order('id');
    if (error) { uiAlert(errMsg(error)); return; }
    adminItems = data;
    // 오전·오후 탭
    $('it-shifts').hidden = !split;
    $('it-shifts').innerHTML = Object.entries(SHIFT).map(([k, v]) => `<button type="button" class="seg-btn${itShift === k ? ' sel' : ''}" data-shift="${k}">${v} <small>${data.filter((i) => i.shift === k && i.is_active).length}</small></button>`).join('');
    // 층 필터 (층이 2개 이상일 때)
    const fl = floorsOf(bId);
    const multi = fl.length > 1;
    $('it-floor-wrap').hidden = !multi;
    const prevF = $('it-floor').value;
    $('it-floor').innerHTML = '<option value="">모든 층</option>' + fl.map((f) => `<option value="${f.id}">${esc(f.name)}</option>`).join('');
    if ([...$('it-floor').options].some((o) => o.value === prevF)) $('it-floor').value = prevF;
    const fId = multi ? Number($('it-floor').value) || null : null;
    const dId = Number($('it-day').value) || null;
    itShown = data.filter((i) => (!split || i.shift === itShift) && (!fId || !i.floor_ids || i.floor_ids.includes(fId))
      && (!dId || !i.days || i.days.includes(dId)));
    $('it-empty').hidden = itShown.length > 0;
    $('it-empty').textContent = fId || dId ? '조건에 해당하는 항목이 없습니다.' : '항목이 없습니다. 위에서 추가하거나 다른 목록에서 복사해 오세요.';
    $('it-areas').innerHTML = [...new Set(data.map((i) => i.area).filter(Boolean))].map((a) => `<option value="${esc(a)}">`).join('');
    $('it-title').placeholder = split ? `${SHIFT[itShift]} 점검 항목 (예: 세면대 물기 제거)` : '점검 항목 (예: 세면대 물기 제거)';
    $('it-list').innerHTML = itShown.map((i, n) => `<li class="${i.is_active ? '' : 'off'}" data-id="${i.id}">
      <span class="head">${i.area ? `<span class="ar">${esc(i.area)}</span>` : ''}<span class="ti">${esc(i.title)}</span></span>
      <span class="tags">
        <button class="tag${i.photo_required ? ' on' : ''}" data-op="photo" title="눌러서 바꾸기">${i.photo_required ? '사진 필수' : '사진 선택'}</button>
        ${multi ? `<button class="tag${i.floor_ids ? ' on' : ''}" data-op="floors" title="이 항목을 점검할 층">${i.floor_ids ? esc(floorNames(i.floor_ids) || '층 없음') : '모든 층'}</button>` : ''}
        <button class="tag${i.days ? ' on' : ''}" data-op="days" title="이 항목을 하는 요일">${daysLabel(i.days)}</button>
      </span>
      <span class="ops">
        <button class="btn sm ghost" data-op="up" ${n === 0 ? 'disabled' : ''} title="위로">▲</button>
        <button class="btn sm ghost" data-op="down" ${n === itShown.length - 1 ? 'disabled' : ''} title="아래로">▼</button>
        <button class="btn sm ghost" data-op="edit">수정</button>
        <button class="btn sm ghost" data-op="toggle">${i.is_active ? '사용 안 함' : '다시 사용'}</button>
        <button class="btn sm ghost danger" data-op="del">삭제</button>
      </span></li>`).join('');
  }
  $('it-branch').addEventListener('change', () => { $('it-floor').value = ''; loadItemsAdmin(); });
  $('it-floor').addEventListener('change', loadItemsAdmin);
  $('it-day').addEventListener('change', loadItemsAdmin);
  $('it-shifts').addEventListener('click', (e) => {
    const b = e.target.closest('[data-shift]');
    if (!b) return;
    itShift = b.dataset.shift; loadItemsAdmin();
  });
  $('it-add').addEventListener('submit', async (e) => {
    e.preventDefault();
    const bId = Number($('it-branch').value);
    if (!bId) return;
    const title = $('it-title').value.trim(); const area = $('it-area').value.trim();
    if (!title) return;
    const sort = Math.max(0, ...adminItems.map((i) => i.sort)) + 1;
    const fId = Number($('it-floor').value) || null; // 층을 골라 보고 있으면 그 층 항목으로 추가
    const { error } = await sb.from('checklist_items').insert({ branch_id: bId, area, title, sort, photo_required: $('it-photo').checked,
      shift: brSplit(bId) ? itShift : null, floor_ids: fId ? [fId] : null,
      days: Number($('it-day').value) ? [Number($('it-day').value)] : null }); // 요일을 골라 보고 있으면 그 요일 항목으로 추가
    if (error) { uiAlert(errMsg(error)); return; }
    $('it-title').value = ''; $('it-title').focus();
    loadItemsAdmin();
  });
  $('it-list').addEventListener('click', async (e) => {
    const b = e.target.closest('[data-op]');
    if (!b) return;
    const id = Number(b.closest('li').dataset.id);
    const idx = itShown.findIndex((i) => i.id === id);
    const it = itShown[idx];
    let error = null;
    if (b.dataset.op === 'up' || b.dataset.op === 'down') {
      // 보이는 목록에서 바로 위·아래 항목과 순서를 바꿈 (같은 순서 값이면 전체를 다시 매김)
      const other = itShown[b.dataset.op === 'up' ? idx - 1 : idx + 1];
      let changed;
      if (it.sort !== other.sort) changed = [{ id: it.id, sort: other.sort }, { id: other.id, sort: it.sort }];
      else {
        const arr = adminItems.slice(); const a = arr.indexOf(it); const c = arr.indexOf(other);
        [arr[a], arr[c]] = [arr[c], arr[a]];
        changed = arr.map((x, n) => ({ id: x.id, sort: n + 1 })).filter((x) => adminItems.find((y) => y.id === x.id).sort !== x.sort);
      }
      const res = await Promise.all(changed.map((x) => sb.from('checklist_items').update({ sort: x.sort }).eq('id', x.id)));
      error = res.find((r) => r.error)?.error;
    } else if (b.dataset.op === 'edit') {
      const title = await uiPrompt('항목 이름 수정', it.title, '점검 항목');
      if (title === null || !title.trim()) return;
      const area = await uiPrompt('구역 수정', it.area, '구역 (비워도 됨)');
      if (area === null) return;
      ({ error } = await sb.from('checklist_items').update({ title: title.trim(), area: area.trim() }).eq('id', id));
    } else if (b.dataset.op === 'photo') {
      ({ error } = await sb.from('checklist_items').update({ photo_required: !it.photo_required }).eq('id', id));
    } else if (b.dataset.op === 'floors') {
      const fl = floorsOf(it.branch_id);
      const sel = await pickMany(`'${it.title}' 점검할 층`, fl.map((f) => ({ value: f.id, label: f.name + (f.is_active ? '' : ' (사용 안 함)') })),
        it.floor_ids || fl.map((f) => f.id), '모두 고르면 나중에 추가하는 층에도 자동으로 들어갑니다.');
      if (sel === null) return;
      if (!sel.length) { uiAlert('층을 하나 이상 고르세요.'); return; }
      ({ error } = await sb.from('checklist_items').update({ floor_ids: sel.length === fl.length ? null : sel }).eq('id', id));
    } else if (b.dataset.op === 'days') {
      const sel = await pickMany(`'${it.title}' 하는 요일`, DAYS.map((d, n) => ({ value: n + 1, label: d + '요일' })),
        it.days || [1, 2, 3, 4, 5, 6, 7], '모두 고르면 매일 하는 항목이 됩니다.');
      if (sel === null) return;
      if (!sel.length) { uiAlert('요일을 하나 이상 고르세요.'); return; }
      ({ error } = await sb.from('checklist_items').update({ days: sel.length === 7 ? null : sel.map(Number).sort((a, b) => a - b) }).eq('id', id));
    } else if (b.dataset.op === 'toggle') {
      ({ error } = await sb.from('checklist_items').update({ is_active: !it.is_active }).eq('id', id));
    } else if (b.dataset.op === 'del') {
      if (!(await uiConfirm(`'${it.title}' 항목을 삭제할까요?\n이 항목의 지난 체크 기록도 함께 지워집니다.\n기록을 남기려면 [사용 안 함]을 누르세요.`))) return;
      ({ error } = await sb.from('checklist_items').delete().eq('id', id));
    }
    if (error) uiAlert(errMsg(error));
    loadItemsAdmin();
  });
  $('it-copy-btn').addEventListener('click', async () => {
    const to = Number($('it-branch').value);
    if (!to) return;
    const src = $('it-copy-from').value;
    if (!src) { uiAlert('가져올 목록을 고르세요.'); return; }
    const [from, fromShift] = src.split(':');
    const toShift = brSplit(to) ? itShift : null;
    const fromLabel = $('it-copy-from').selectedOptions[0].textContent;
    const toLabel = branchName(to) + (toShift ? ` ${SHIFT[toShift]}` : '');
    if (!(await uiConfirm(`${fromLabel}을(를)\n${toLabel}에 복사할까요?\n기존 항목 뒤에 붙습니다.`))) return;
    const { data, error } = await sb.rpc('copy_items', { p_from: Number(from), p_to: to, p_from_shift: fromShift || null, p_to_shift: toShift });
    if (error) { uiAlert(errMsg(error)); return; }
    uiAlert(`${data}개 항목을 복사했습니다.`);
    loadItemsAdmin();
  });

  // ---------------------------------------------------------------
  //  지점 (매니저)
  // ---------------------------------------------------------------
  async function loadBranchesAdmin() {
    await Promise.all([loadBranches(), loadFloors()]).catch((e) => uiAlert(errMsg(e)));
    const [ps, its] = await Promise.all([
      sb.from('profiles').select('branch_id').is('deleted_at', null),
      sb.from('checklist_items').select('branch_id').eq('is_active', true),
    ]);
    const count = (rows, id) => (rows.data || []).filter((r) => r.branch_id === id).length;
    $('br-table').tBodies[0].innerHTML = branches.map((b) => `<tr class="${b.is_active ? '' : 'off'}" data-id="${b.id}">
      <td class="main"><b>${esc(b.name)}</b></td>
      <td data-l="층">${esc(floorsOf(b.id, true).map((f) => f.name).join(', ') || '없음')}</td>
      <td data-l="오전·오후"><button class="tag${b.split_shift ? ' on' : ''}" data-op="split" title="눌러서 바꾸기">${b.split_shift ? '나눔' : '안 나눔'}</button></td>
      <td data-l="직원">${count(ps, b.id)}명</td><td data-l="항목">${count(its, b.id)}개</td>
      <td>${b.is_active ? '<span class="ok">사용 중</span>' : '사용 안 함'}</td>
      <td class="act"><button class="btn sm" data-op="floors">층 관리</button>
        <button class="btn sm ghost" data-op="rename">이름 변경</button>
        <button class="btn sm ghost" data-op="toggle">${b.is_active ? '사용 안 함' : '다시 사용'}</button>
        <button class="btn sm ghost danger" data-op="del">삭제</button></td></tr>`).join('')
      || '<tr><td colspan="7" class="muted">등록된 지점이 없습니다.</td></tr>';
  }

  // 층 관리 창 (지점을 만들면 '1층'이 자동으로 생김)
  let flBranch = null;
  function renderFloorDialog() {
    const fl = floorsOf(flBranch);
    $('fl-title').textContent = `${branchName(flBranch)} · 층 관리`;
    $('fl-list').innerHTML = fl.map((f, n) => `<li class="${f.is_active ? '' : 'off'}" data-id="${f.id}"><span class="ti">${esc(f.name)}</span>
      <span class="ops">
        <button class="btn sm ghost" data-op="up" ${n === 0 ? 'disabled' : ''} title="위로">▲</button>
        <button class="btn sm ghost" data-op="down" ${n === fl.length - 1 ? 'disabled' : ''} title="아래로">▼</button>
        <button class="btn sm ghost" data-op="rename">이름</button>
        <button class="btn sm ghost" data-op="toggle">${f.is_active ? '사용 안 함' : '다시 사용'}</button>
        <button class="btn sm ghost danger" data-op="del">삭제</button>
      </span></li>`).join('') || '<li class="muted">층이 없습니다.</li>';
  }
  async function refreshFloors() { await loadFloors().catch((e) => uiAlert(errMsg(e))); renderFloorDialog(); }
  $('fl-add').addEventListener('submit', async (e) => {
    e.preventDefault();
    const name = $('fl-name').value.trim();
    if (!name) return;
    const sort = Math.max(0, ...floorsOf(flBranch).map((f) => f.sort)) + 1;
    const { error } = await sb.from('floors').insert({ branch_id: flBranch, name, sort });
    if (error) { uiAlert(/floors_branch_name/.test(error.message) ? '같은 이름의 층이 이미 있습니다.' : errMsg(error)); return; }
    $('fl-name').value = ''; $('fl-name').focus();
    refreshFloors();
  });
  $('fl-list').addEventListener('click', async (e) => {
    const b = e.target.closest('[data-op]');
    if (!b) return;
    const fl = floorsOf(flBranch);
    const id = Number(b.closest('li').dataset.id);
    const idx = fl.findIndex((f) => f.id === id); const f = fl[idx];
    let error = null;
    if (b.dataset.op === 'up' || b.dataset.op === 'down') {
      const arr = fl.slice(); const j = b.dataset.op === 'up' ? idx - 1 : idx + 1;
      [arr[idx], arr[j]] = [arr[j], arr[idx]];
      const res = await Promise.all(arr.map((x, n) => (x.sort === n + 1 ? null : sb.from('floors').update({ sort: n + 1 }).eq('id', x.id))).filter(Boolean));
      error = res.find((r) => r.error)?.error;
    } else if (b.dataset.op === 'rename') {
      const name = await uiPrompt('층 이름 변경', f.name, '층 이름');
      if (name === null || !name.trim()) return;
      ({ error } = await sb.from('floors').update({ name: name.trim() }).eq('id', id));
    } else if (b.dataset.op === 'toggle') {
      ({ error } = await sb.from('floors').update({ is_active: !f.is_active }).eq('id', id));
    } else if (b.dataset.op === 'del') {
      if (!(await uiConfirm(`'${f.name}'을 삭제할까요?\n이 층의 체크 기록과 담당자 지정이 모두 지워집니다.\n기록을 남기려면 [사용 안 함]을 누르세요.`))) return;
      ({ error } = await sb.from('floors').delete().eq('id', id));
    }
    if (error) uiAlert(errMsg(error));
    refreshFloors();
  });
  $('fl-close').addEventListener('click', () => { $('floor-dialog').close(); loadBranchesAdmin(); });
  $('br-add').addEventListener('submit', async (e) => {
    e.preventDefault();
    const name = $('br-name').value.trim();
    if (!name) return;
    const { error } = await sb.from('branches').insert({ name });
    if (error) { uiAlert(errMsg(error)); return; }
    $('br-name').value = '';
    loadBranchesAdmin();
  });
  $('br-table').addEventListener('click', async (e) => {
    const b = e.target.closest('[data-op]');
    if (!b) return;
    const id = Number(b.closest('tr').dataset.id);
    const br = branches.find((x) => x.id === id);
    let error = null;
    if (b.dataset.op === 'floors') {
      flBranch = id; renderFloorDialog(); $('floor-dialog').showModal(); $('fl-name').focus();
      return;
    }
    if (b.dataset.op === 'split') {
      const on = !br.split_shift;
      const msg = on
        ? `'${br.name}'을 오전·오후로 나눌까요?\n\n· 지금 항목은 오전 항목이 되고, 같은 항목이 오후에도 복사됩니다. (항목 탭에서 다듬기)\n· 오전 근무자는 오후 기록·사진을, 오후 근무자는 오전 기록·사진을 볼 수 없습니다.\n· 직원 탭에서 근무자마다 오전·오후를 지정해야 체크할 수 있습니다.`
        : `'${br.name}'의 오전·오후 나누기를 끌까요?\n\n· 오전 항목은 공통 항목으로 돌아가고, 오후 항목은 '사용 안 함'이 됩니다. (지난 기록은 남음)\n· 모든 근무자가 서로의 기록을 볼 수 있게 됩니다.`;
      if (!(await uiConfirm(msg))) return;
      showBusy();
      const res = await sb.rpc('set_branch_split', { p_branch: id, p_on: on });
      hideBusy();
      if (res.error) { uiAlert(errMsg(res.error)); return; }
      await loadBranchesAdmin();
      if (on) {
        const { data: ws } = await sb.from('profiles').select('id').eq('branch_id', id).eq('is_admin', false).is('deleted_at', null).is('shift', null);
        uiAlert(`오전·오후로 나눴습니다.${ws?.length ? `\n\n시간대가 지정되지 않은 근무자 ${ws.length}명은 지금 체크할 수 없습니다.\n직원 탭에서 오전·오후를 지정하세요.` : ''}`);
      }
      return;
    }
    if (b.dataset.op === 'rename') {
      const name = await uiPrompt('지점 이름 변경', br.name, '지점 이름');
      if (name === null || !name.trim()) return;
      ({ error } = await sb.from('branches').update({ name: name.trim() }).eq('id', id));
    } else if (b.dataset.op === 'toggle') {
      ({ error } = await sb.from('branches').update({ is_active: !br.is_active }).eq('id', id));
    } else if (b.dataset.op === 'del') {
      if (!(await uiConfirm(`'${br.name}' 지점을 삭제할까요?\n점검 항목과 체크 기록이 모두 지워지고 되돌릴 수 없습니다.\n기록을 남기려면 [사용 안 함]을 누르세요.`))) return;
      ({ error } = await sb.from('branches').delete().eq('id', id));
    }
    if (error) uiAlert(errMsg(error));
    loadBranchesAdmin();
  });

  // ---------------------------------------------------------------
  //  직원 (매니저)
  // ---------------------------------------------------------------
  let staff = []; let lastLogin = new Map(); let workerFloors = [];
  const myFloorIds = (p) => workerFloors.filter((w) => w.user_id === p.id).map((w) => w.floor_id).filter((id) => floorsOf(p.branch_id).some((f) => f.id === id));
  function floorCell(p) {
    if (p.is_admin) return '<td class="c-floor"></td>';
    if (!p.branch_id || floorsOf(p.branch_id, true).length < 2) return '<td class="c-floor muted small" data-l="담당 층">전체</td>';
    const ids = myFloorIds(p);
    return `<td class="c-floor" data-l="담당 층"><button class="tag${ids.length ? ' on' : ''}" data-op="floors">${ids.length ? esc(floorNames(ids)) : '전체 층'}</button></td>`;
  }
  function shiftCell(p) {
    if (p.is_admin) return '<td class="c-shift"></td>';
    if (!brSplit(p.branch_id)) return '<td class="c-shift muted small" data-l="시간대">구분 없음</td>';
    return `<td class="c-shift sel" data-l="시간대"><select data-f="shift" aria-label="근무 시간대" class="${p.shift ? '' : 'warn'}">
      <option value="">미지정</option>${Object.entries(SHIFT).map(([k, v]) => `<option value="${k}"${p.shift === k ? ' selected' : ''}>${v}</option>`).join('')}</select></td>`;
  }
  const ROLE = { worker: '근무자', admin: '매니저' };
  const roleOf = (p) => (p.is_admin ? 'admin' : 'worker');

  async function loadStaff() {
    await Promise.all([loadBranches(), loadFloors()]).catch(() => {});
    fillBranchSelect($('sf-branch'), { placeholder: '소속 지점 선택' });
    fillBranchSelect($('sf-filter'), { all: true, list: branches });
    regForm();
    const [pr, wf] = await Promise.all([sb.from('profiles').select('*').order('name'), sb.from('worker_floors').select('*')]);
    if (pr.error || wf.error) { uiAlert(errMsg(pr.error || wf.error)); return; }
    staff = pr.data;
    workerFloors = wf.data;
    renderStaff();
    callStaff({ action: 'list' }).then((r) => { lastLogin = new Map(r.users.map((u) => [u.id, u.last_sign_in_at])); renderStaff(); }).catch(() => {});
  }
  function renderStaff() {
    const retired = $('sf-retired').checked;
    const bf = Number($('sf-filter').value) || null;
    const q = $('sf-q').value.trim().toLowerCase();
    const list = staff.filter((p) => (retired ? p.deleted_at : !p.deleted_at)
      && (!bf || p.branch_id === bf) && (!q || p.name.toLowerCase().includes(q) || loginId(p.email).includes(q)));
    $('sf-count').textContent = `${list.length}명`;
    // 사용 안 하는 지점에 남아 있는 직원도 현재 지점이 보이도록 그 지점은 목록에 포함
    const opts = (sel) => '<option value="">소속 지점 없음</option>' + branches.filter((b) => b.is_active || b.id === sel)
      .map((b) => `<option value="${b.id}"${b.id === sel ? ' selected' : ''}>${esc(b.name)}${b.is_active ? '' : ' (사용 안 함)'}</option>`).join('');
    const nameCell = (p) => `<td class="main"><b>${esc(p.name)}</b><span class="sub-id">${esc(loginId(p.email))}</span></td>`;
    $('sf-table').tBodies[0].innerHTML = list.map((p) => retired
      ? `<tr class="off">${nameCell(p)}<td class="c-branch">${esc(branchName(p.branch_id))}</td><td class="c-shift"></td><td class="c-floor"></td><td class="c-role">퇴사</td><td class="c-login" data-l="퇴사일">${esc(p.retired_on || '-')}</td><td class="act"></td></tr>`
      : `<tr data-id="${p.id}">${nameCell(p)}
        <td class="c-branch sel" data-l="지점">${p.is_admin ? '<span class="muted">전체 지점</span>' : `<select data-f="branch" aria-label="소속 지점">${opts(p.branch_id)}</select>`}</td>
        ${shiftCell(p)}
        ${floorCell(p)}
        <td class="c-role sel" data-l="권한"><select data-f="role" aria-label="권한">${Object.entries(ROLE).map(([k, v]) => `<option value="${k}"${roleOf(p) === k ? ' selected' : ''}>${v}</option>`).join('')}</select></td>
        <td class="c-login muted small" data-l="최근 로그인">${lastLogin.has(p.id) ? (lastLogin.get(p.id) ? dtLabel(lastLogin.get(p.id)) : '접속 전') : '-'}</td>
        <td class="act"><button class="btn sm ghost" data-op="pw">비밀번호 초기화</button>
          ${p.id === me.id ? '' : '<button class="btn sm ghost danger" data-op="retire">퇴사 처리</button>'}</td></tr>`).join('')
      || '<tr><td colspan="7" class="muted">직원이 없습니다.</td></tr>';
  }
  $('sf-retired').addEventListener('change', renderStaff);
  $('sf-filter').addEventListener('change', renderStaff);
  $('sf-q').addEventListener('input', renderStaff);

  $('sf-table').addEventListener('change', async (e) => {
    const sel = e.target.closest('select[data-f]');
    if (!sel) return;
    const id = sel.closest('tr').dataset.id;
    const p = staff.find((x) => x.id === id);
    let patch;
    if (sel.dataset.f === 'branch') patch = { branch_id: Number(sel.value) || null };
    else if (sel.dataset.f === 'shift') patch = { shift: sel.value || null };
    else {
      if (id === me.id && sel.value !== 'admin') { uiAlert('본인의 매니저 권한은 해제할 수 없습니다.'); sel.value = roleOf(p); return; }
      patch = { is_admin: sel.value === 'admin' };
    }
    const next = { ...p, ...patch };
    if (!next.is_admin && !next.branch_id) {
      if (!(await uiConfirm(`${p.name}님의 소속 지점이 없으면\n체크리스트를 쓸 수 없습니다. 계속할까요?`))) { renderStaff(); return; }
    }
    const { error } = await sb.from('profiles').update(patch).eq('id', id);
    if (error) { uiAlert(errMsg(error)); renderStaff(); return; }
    // 지점을 옮기면 이전 지점의 담당 층 지정은 지움
    if ('branch_id' in patch && workerFloors.some((w) => w.user_id === id)) {
      await sb.from('worker_floors').delete().eq('user_id', id);
      workerFloors = workerFloors.filter((w) => w.user_id !== id);
    }
    Object.assign(p, patch);
    renderStaff(); // 매니저 ↔ 근무자, 지점 변경 시 칸 모양이 바뀜
    if ('branch_id' in patch && !next.is_admin && brSplit(next.branch_id) && !next.shift) uiAlert(`${branchName(next.branch_id)}은 오전·오후로 나뉜 지점입니다.\n${p.name}님의 근무 시간대를 지정하세요.`);
  });
  $('sf-table').addEventListener('click', async (e) => {
    const b = e.target.closest('[data-op]');
    if (!b) return;
    const p = staff.find((x) => x.id === b.closest('tr').dataset.id);
    if (b.dataset.op === 'floors') {
      const fl = floorsOf(p.branch_id, true);
      const cur = myFloorIds(p);
      const sel = await pickMany(`${p.name}님 담당 층`, fl.map((f) => ({ value: f.id, label: f.name })), cur, FLOOR_HINT);
      if (sel === null) return;
      const add = sel.filter((x) => !cur.includes(x)); const del = cur.filter((x) => !sel.includes(x));
      const res = await Promise.all([
        add.length ? sb.from('worker_floors').insert(add.map((floor_id) => ({ user_id: p.id, floor_id }))) : { error: null },
        del.length ? sb.from('worker_floors').delete().eq('user_id', p.id).in('floor_id', del) : { error: null },
      ]);
      const err = res.find((r) => r.error)?.error;
      if (err) uiAlert(errMsg(err));
      const { data } = await sb.from('worker_floors').select('*');
      workerFloors = data || workerFloors;
      renderStaff();
      return;
    }
    if (b.dataset.op === 'pw') {
      const pw = await uiPrompt(`${p.name}님 비밀번호 초기화\n새 비밀번호를 입력하세요.`, '', '새 비밀번호 (8자 이상)');
      if (pw === null) return;
      if (pw.length < 8) { uiAlert('비밀번호는 8자 이상이어야 합니다.'); return; }
      showBusy();
      try { await callStaff({ action: 'reset_password', user_id: p.id, password: pw }); uiAlert('비밀번호를 바꿨습니다.'); }
      catch (err) { uiAlert(errMsg(err)); } finally { hideBusy(); }
    } else if (b.dataset.op === 'retire') {
      const d = await uiPrompt(`${p.name}님 퇴사 처리\n로그인이 막히고 체크 기록·이름은 남습니다.`, today(), '퇴사일');
      if (d === null) return;
      showBusy();
      try { await callStaff({ action: 'retire', user_id: p.id, retire_date: d }); await loadStaff(); }
      catch (err) { uiAlert(errMsg(err)); } finally { hideBusy(); }
    }
  });
  const FLOOR_HINT = '고른 층만 체크할 수 있고, 다른 층은 보기만 합니다. 하나도 고르지 않으면 모든 층을 체크할 수 있습니다.';

  // ---- 1명 등록: 지점에 따라 시간대·담당 층 칸이 나타남 ----
  let regFloors = [];
  function regForm() {
    const admin = $('sf-role').value === 'admin';
    const bId = Number($('sf-branch').value) || null;
    $('sf-branch').disabled = admin;
    $('sf-shift').hidden = admin || !brSplit(bId);
    const fl = bId ? floorsOf(bId, true) : [];
    regFloors = regFloors.filter((id) => fl.some((f) => f.id === id));
    $('sf-floors').hidden = admin || fl.length < 2;
    $('sf-floors').textContent = `담당 층: ${regFloors.length ? floorNames(regFloors) : '전체'}`;
  }
  $('sf-role').addEventListener('change', regForm);
  $('sf-branch').addEventListener('change', () => { regFloors = []; regForm(); });
  $('sf-floors').addEventListener('click', async () => {
    const bId = Number($('sf-branch').value);
    const sel = await pickMany(`${$('sf-name').value.trim() || '새 직원'} 담당 층`, floorsOf(bId, true).map((f) => ({ value: f.id, label: f.name })), regFloors, FLOOR_HINT);
    if (sel === null) return;
    regFloors = sel; regForm();
  });
  $('sf-add').addEventListener('submit', async (e) => {
    e.preventDefault();
    const role = $('sf-role').value;
    const body = {
      action: 'create', name: $('sf-name').value.trim(), login_id: $('sf-id').value.trim().toLowerCase(),
      password: $('sf-pw').value, branch_id: Number($('sf-branch').value) || null,
      is_admin: role === 'admin', shift: $('sf-shift').hidden ? null : ($('sf-shift').value || null),
      floor_ids: $('sf-floors').hidden ? [] : regFloors,
    };
    if (!body.is_admin && !body.branch_id) { uiAlert('소속 지점을 고르세요.'); return; }
    if (!$('sf-shift').hidden && !body.shift) { uiAlert(`${branchName(body.branch_id)}은 오전·오후로 나뉜 지점입니다.\n근무 시간대를 고르세요.`); return; }
    showBusy('등록 중입니다...');
    try {
      await callStaff(body);
      $('sf-add').reset(); regFloors = []; regForm();
      await loadStaff();
      uiAlert(`${body.name}님을 등록했습니다.\n아이디: ${body.login_id}`);
    } catch (err) { uiAlert(errMsg(err)); } finally { hideBusy(); }
  });

  // ---- 엑셀 일괄 등록 ----
  const BULK_HEAD = ['이름', '아이디', '지점', '권한', '초기 비밀번호', '근무 시간대', '담당 층'];
  const BULK_ALIAS = { 지점: ['점포'], '초기 비밀번호': ['비밀번호'], '근무 시간대': ['시간대'], '담당 층': ['층'] };
  let bulkRows = [];
  $('bk-tpl').addEventListener('click', () => {
    const b0 = activeBranches()[0];
    downloadXlsx('클린노트_직원_일괄등록_양식.xlsx', [
      { name: '직원 명단', lines: [BULK_HEAD, ['홍길동', 'hong01', b0?.name || '강남점', '근무자', 'abcd1234', b0?.split_shift ? '오전' : '', floorsOf(b0?.id, true)[0]?.name || '']], textCols: [1, 4] },
      { name: '지점 목록', lines: [['지점', '오전·오후', '층'], ...activeBranches().map((b) => [b.name, b.split_shift ? '나눔' : '', floorsOf(b.id, true).map((f) => f.name).join(', ')])] },
      { name: '작성 안내', lines: [['항목', '설명'], ['아이디', '영문 소문자·숫자·._- 2~30자'], ['권한', '근무자 / 매니저 (비우면 근무자)'], ['초기 비밀번호', '8자 이상 (필수)'],
        ['지점', "'지점 목록' 시트의 이름 그대로 (매니저는 비워도 됨)"], ['근무 시간대', '오전 / 오후 — 오전·오후로 나뉜 지점의 근무자는 필수, 아니면 비움'],
        ['담당 층', "쉼표로 여러 개 (예: B1, 1층). 비우면 모든 층 체크"]] },
    ]);
  });
  $('bk-file').addEventListener('change', async (e) => {
    const f = e.target.files[0]; e.target.value = '';
    if (!f) return;
    try { await loadXlsx(); } catch (err) { uiAlert(err.message); return; }
    const X = window.XLSX;
    const wb = X.read(await f.arrayBuffer(), { type: 'array' });
    const rows = X.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]], { header: 1, raw: false, defval: '' });
    const head = (rows[0] || []).map((h) => String(h).trim());
    const col = (n) => head.findIndex((h) => h === n || (BULK_ALIAS[n] || []).includes(h));
    const ci = BULK_HEAD.map(col);
    if (ci[0] < 0 || ci[1] < 0) { uiAlert("첫 줄에 '이름', '아이디' 칸이 있어야 합니다.\n양식을 내려받아 작성해 주세요."); return; }
    const roleMap = { '': 'worker', 근무자: 'worker', 매니저: 'admin' };
    const shiftMap = { '': null, 오전: 'am', 오후: 'pm' };
    const seen = new Set(staff.map((p) => loginId(p.email)));
    bulkRows = rows.slice(1).filter((r) => r.some((v) => String(v).trim())).slice(0, 2000).map((r) => {
      const g = (i) => (ci[i] >= 0 ? String(r[ci[i]] ?? '').trim() : '');
      const row = { name: g(0), login_id: g(1).toLowerCase(), branch: g(2), roleText: g(3), password: g(4), shiftText: g(5), floorText: g(6) };
      const br = activeBranches().find((b) => b.name === row.branch);
      row.role = roleMap[row.roleText];
      row.branch_id = br?.id ?? null;
      row.shift = shiftMap[row.shiftText];
      const fl = br ? floorsOf(br.id, true) : [];
      const fNames = row.floorText.split(/[,·/]+/).map((s) => s.trim()).filter(Boolean);
      row.floor_ids = fNames.map((n) => fl.find((x) => x.name === n)?.id);
      const worker = row.role === 'worker';
      row.err = !row.name ? '이름 없음'
        : !/^[a-z0-9._-]{2,30}$/.test(row.login_id) ? '아이디 형식'
          : seen.has(row.login_id) ? '아이디 중복'
            : !row.role ? '권한 이름'
              : row.branch && !br ? '없는 지점'
                : worker && !br ? '지점 필요'
                  : row.shift === undefined ? '시간대는 오전/오후'
                    : worker && br.split_shift && !row.shift ? '시간대 필요'
                      : row.floor_ids.includes(undefined) ? '없는 층'
                        : row.password.length < 8 ? '비밀번호 8자 이상' : '';
      if (!worker || !br?.split_shift) row.shift = null;
      if (!worker) row.floor_ids = [];
      seen.add(row.login_id);
      return row;
    });
    renderBulk();
  });
  function renderBulk() {
    $('bk-box').hidden = !bulkRows.length;
    $('bk-table').tBodies[0].innerHTML = bulkRows.map((r) => `<tr><td>${esc(r.name)}</td><td>${esc(r.login_id)}</td><td>${esc(r.branch)}</td>
      <td>${esc(ROLE[r.role] || r.roleText)}</td><td>${esc(SHIFT[r.shift] || r.shiftText)}</td><td>${esc(r.floorText)}</td>
      <td>${r.result ? r.result : r.err ? `<span class="bad">${esc(r.err)}</span>` : '<span class="ok">등록 가능</span>'}</td></tr>`).join('');
    const ok = bulkRows.filter((r) => !r.err && !r.result).length;
    $('bk-run').textContent = `${ok}명 등록`; $('bk-run').disabled = !ok;
  }
  $('bk-cancel').addEventListener('click', () => { bulkRows = []; renderBulk(); });
  $('bk-run').addEventListener('click', async () => {
    const todo = bulkRows.filter((r) => !r.err && !r.result);
    if (!todo.length || !(await uiConfirm(`${todo.length}명을 등록할까요?`))) return;
    for (let i = 0; i < todo.length; i += 50) {
      const chunk = todo.slice(i, i + 50);
      showBusy(`등록 중입니다... (${i}/${todo.length})`);
      try {
        const r = await callStaff({ action: 'bulk_create', rows: chunk.map((x) => ({ name: x.name, login_id: x.login_id, password: x.password, branch_id: x.branch_id, is_admin: x.role === 'admin', shift: x.shift, floor_ids: x.floor_ids })) });
        r.results.forEach((res, k) => { chunk[k].result = res.error ? `<span class="bad">${esc(res.error)}</span>` : '<span class="ok">완료</span>'; });
      } catch (err) { chunk.forEach((x) => { x.result = `<span class="bad">${esc(errMsg(err))}</span>`; }); }
    }
    hideBusy();
    renderBulk();
    $('bk-run').disabled = true;
    loadStaff();
  });

  // ---------------------------------------------------------------
  //  사진 보관 (매니저): 주 단위로 엑셀(사진 포함) 내려받기 → 서버에서 삭제
  // ---------------------------------------------------------------
  const weekStart = (ymd) => { const [y, m, d] = ymd.split('-').map(Number); const wd = (new Date(Date.UTC(y, m - 1, d)).getUTCDay() + 6) % 7; return addDays(ymd, -wd); };
  const shortDate = (ymd) => { const [, m, d] = ymd.split('-').map(Number); return `${m}/${d}`; };
  const EST_KB = 220; // 사진 1장 대략 크기 (긴 변 1280px, 300KB 이하로 줄여 올림)
  const mbText = (n) => { const mb = (n * EST_KB) / 1024; return mb >= 1024 ? `약 ${(mb / 1024).toFixed(1)}GB` : `약 ${Math.max(1, Math.round(mb))}MB`; };
  let phRows = []; let phWeek = null; let phSaved = null;

  async function loadPhotos() {
    $('ph-detail').hidden = true; phWeek = null; phSaved = null;
    $('ph-weeks').innerHTML = '<p class="empty">불러오는 중...</p>';
    try {
      const checks = await fetchAll(() => sb.from('checklist_checks').select('id, item_id, floor_id, branch_id, work_date, photo_paths, checked_by_name, checked_at')
        .neq('photo_paths', '{}').order('work_date').order('id'));
      // 사진 1장 = 1줄 (체크 1건에 최대 3장)
      phRows = checks.flatMap((c) => c.photo_paths.map((p, n) => ({ ...c, photo_path: p, no: n + 1, of: c.photo_paths.length })));
    } catch (e) { $('ph-weeks').innerHTML = `<p class="empty bad">${esc(errMsg(e))}</p>`; return; }
    $('ph-total').textContent = phRows.length ? `서버에 ${phRows.length}장 · ${mbText(phRows.length)} / 1GB` : '';
    const weeks = new Map();
    phRows.forEach((r) => { const w = weekStart(r.work_date); weeks.set(w, (weeks.get(w) || 0) + 1); });
    const thisWeek = weekStart(today());
    $('ph-weeks').innerHTML = [...weeks.entries()].map(([w, n]) => `<button type="button" class="week-row${w < thisWeek ? ' old' : ''}" data-w="${w}">
        <span class="nm">${shortDate(w)}(월) ~ ${shortDate(addDays(w, 6))}(일)${w === thisWeek ? ' <small class="muted">이번 주</small>' : ''}</span>
        <span class="cnt">${n}장 <small>${mbText(n)}</small></span></button>`).join('')
      || '<p class="empty">서버에 남은 사진이 없습니다.</p>';
  }
  $('ph-weeks').addEventListener('click', (e) => {
    const r = e.target.closest('[data-w]');
    if (!r) return;
    phWeek = r.dataset.w; phSaved = null;
    $('ph-weeks').querySelectorAll('.week-row').forEach((x) => x.classList.toggle('sel', x === r));
    const ids = new Set(phWeekRows(true).map((x) => x.branch_id));
    fillBranchSelect($('ph-branch'), { all: true, list: branches.filter((b) => ids.has(b.id)) });
    $('ph-branch').value = '';
    renderPhotoDetail();
    $('ph-detail').hidden = false;
    $('ph-detail').scrollIntoView({ behavior: 'smooth', block: 'start' });
  });
  function phWeekRows(allBranches = false) {
    const end = addDays(phWeek, 6); const bId = Number($('ph-branch').value) || null;
    return phRows.filter((r) => r.work_date >= phWeek && r.work_date <= end && (allBranches || !bId || r.branch_id === bId));
  }
  function renderPhotoDetail() {
    const rows = phWeekRows();
    $('ph-title').textContent = `${shortDate(phWeek)}(월) ~ ${shortDate(addDays(phWeek, 6))}(일) 사진`;
    const cur = phWeek === weekStart(today());
    $('ph-info').textContent = `${rows.length}장 (${mbText(rows.length)})`
      + (phSaved ? ` · PC 저장 완료 ${phSaved.paths.length}장 — 파일이 잘 열리는지 확인한 뒤 서버에서 삭제하세요.` : ' · 먼저 PC로 내려받아야 서버에서 지울 수 있습니다.')
      + (cur ? '\n이번 주는 아직 사진이 더 올라올 수 있습니다. 지난주까지만 정리하는 것을 권합니다.' : '');
    $('ph-download').disabled = !rows.length;
    $('ph-delete').disabled = !phSaved;
  }
  $('ph-branch').addEventListener('change', () => { phSaved = null; renderPhotoDetail(); });

  // 사진 보관 엑셀 (ExcelJS: 사진을 칸 안에 넣을 수 있는 도구, 필요할 때만 불러옴)
  //  지점마다 시트 1장 · 날짜가 바뀌는 곳에 노란 구분 줄 · 체크 1건 = 1줄, 사진은 최대 3칸
  let excelLoading = null;
  function loadExcelJS() {
    if (window.ExcelJS) return Promise.resolve();
    if (excelLoading) return excelLoading;
    excelLoading = new Promise((resolve, reject) => {
      const s = document.createElement('script');
      s.src = 'https://cdn.jsdelivr.net/npm/exceljs@4.4.0/dist/exceljs.min.js';
      s.onload = () => resolve();
      s.onerror = () => { excelLoading = null; reject(new Error('엑셀 도구를 불러오지 못했습니다. 인터넷 연결을 확인하세요.')); };
      document.head.appendChild(s);
    });
    return excelLoading;
  }
  const safeName = (s) => String(s || '').replace(/[\\/:*?"<>|\s]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 40);
  // 엑셀에 넣을 사진: 긴 변 640px, JPEG 화질 0.7 (1장 약 40~70KB)
  const XL_SIDE = 640; const XL_Q = 0.7;
  async function shrinkForExcel(blob) {
    const url = URL.createObjectURL(blob);
    try {
      const img = await new Promise((res, rej) => { const im = new Image(); im.onload = () => res(im); im.onerror = rej; im.src = url; });
      const s = Math.min(1, XL_SIDE / Math.max(img.naturalWidth, img.naturalHeight));
      const w = Math.round(img.naturalWidth * s); const h = Math.round(img.naturalHeight * s);
      const cv = document.createElement('canvas'); cv.width = w; cv.height = h;
      const g = cv.getContext('2d'); g.fillStyle = '#fff'; g.fillRect(0, 0, w, h); g.drawImage(img, 0, 0, w, h);
      return { base64: cv.toDataURL('image/jpeg', XL_Q), w, h };
    } finally { URL.revokeObjectURL(url); }
  }

  $('ph-download').addEventListener('click', async () => {
    const rows = phWeekRows();
    if (!rows.length) return;
    showBusy('사진을 내려받는 중입니다... (0%)');
    try {
      await Promise.all([loadExcelJS(), loadFloors(), loadBranches()]);
      const itemIds = [...new Set(rows.map((r) => r.item_id))];
      const items = new Map();
      for (let i = 0; i < itemIds.length; i += 200) {
        const { data, error } = await sb.from('checklist_items').select('id, area, title, sort, shift').in('id', itemIds.slice(i, i + 200));
        if (error) throw error;
        data.forEach((x) => items.set(x.id, x));
      }
      // 사진 받아서 엑셀용으로 줄이기 (6장씩 동시에)
      const pics = new Map(); const failIds = new Set(); let n = 0;
      const queue = rows.slice();
      const worker = async () => {
        while (queue.length) {
          const r = queue.shift();
          const { data, error } = await sb.storage.from('photos').download(r.photo_path);
          let pic = null;
          if (!error && data) pic = await shrinkForExcel(data).catch(() => null);
          if (pic) pics.set(r.photo_path, pic); else failIds.add(r.id);
          n++;
          showBusy(`사진을 내려받는 중입니다... (${Math.round((n / rows.length) * 100)}%)`);
        }
      };
      await Promise.all(Array.from({ length: 6 }, worker));
      if (!pics.size) { uiAlert('사진을 내려받지 못했습니다.'); return; }
      showBusy('엑셀 파일을 만드는 중입니다...');

      // 체크 1건 = 1줄로 묶기
      const checks = new Map();
      rows.forEach((r) => { if (!checks.has(r.id)) checks.set(r.id, { ...r, paths: [] }); checks.get(r.id).paths[r.no - 1] = r.photo_path; });
      const fSort = (id) => allFloors.find((f) => f.id === id)?.sort ?? 0;
      const fName = (id) => allFloors.find((f) => f.id === id)?.name || '';
      const byBranchId = new Map();
      [...checks.values()].forEach((c) => { if (!byBranchId.has(c.branch_id)) byBranchId.set(c.branch_id, []); byBranchId.get(c.branch_id).push(c); });

      const X = window.ExcelJS;
      const wb = new X.Workbook();
      wb.creator = '올영 클린노트';
      const end = addDays(phWeek, 6);
      const thin = { style: 'thin', color: { argb: 'FFDDDDDD' } };
      const border = { top: thin, left: thin, bottom: thin, right: thin };
      const PW = 160; const PH = 120; // 사진 칸 안에 보이는 크기(px)
      const usedNames = new Set();
      const bIds = [...byBranchId.keys()].sort((a, b) => branchName(a).localeCompare(branchName(b), 'ko'));
      for (const bId of bIds) {
        const list = byBranchId.get(bId);
        const split = list.some((c) => items.get(c.item_id)?.shift);
        const cols = [...(split ? [['시간대', 8]] : []), ['층', 8], ['구역', 12], ['항목', 26], ['체크한 사람', 12], ['시각', 8], ['메모', 24], ['사진1', 24], ['사진2', 24], ['사진3', 24]];
        let sheet = safeName(branchName(bId)).replace(/[[\]]/g, '').slice(0, 28) || '지점';
        while (usedNames.has(sheet)) sheet += '_';
        usedNames.add(sheet);
        const ws = wb.addWorksheet(sheet, { views: [{ state: 'frozen', ySplit: 2 }], pageSetup: { orientation: 'landscape', fitToPage: true, fitToWidth: 1, fitToHeight: 0 } });
        ws.columns = cols.map(([, w]) => ({ width: w }));
        const last = cols.length;
        // 1줄: 제목
        ws.mergeCells(1, 1, 1, last);
        const t = ws.getCell(1, 1);
        t.value = `${branchName(bId)} · ${shortDate(phWeek)}(월) ~ ${shortDate(end)}(일) 완료 사진`;
        t.font = { bold: true, size: 14 }; t.alignment = { vertical: 'middle' };
        ws.getRow(1).height = 30;
        // 2줄: 머리글
        const hr = ws.getRow(2);
        cols.forEach(([h], i) => { const c = hr.getCell(i + 1); c.value = h; c.font = { bold: true }; c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFE3F2C1' } }; c.border = border; c.alignment = { vertical: 'middle', horizontal: 'center' }; });
        hr.height = 22;

        list.sort((a, b) => (a.work_date < b.work_date ? -1 : a.work_date > b.work_date ? 1 : 0)
          || String(items.get(a.item_id)?.shift || '').localeCompare(String(items.get(b.item_id)?.shift || ''))
          || fSort(a.floor_id) - fSort(b.floor_id) || (items.get(a.item_id)?.sort ?? 0) - (items.get(b.item_id)?.sort ?? 0) || (a.checked_at < b.checked_at ? -1 : 1));
        let r = 3; let curDate = null;
        for (const c of list) {
          if (c.work_date !== curDate) {
            curDate = c.work_date;
            const cnt = list.filter((x) => x.work_date === curDate).length;
            ws.mergeCells(r, 1, r, last);
            const d = ws.getCell(r, 1);
            d.value = `${dateLabel(curDate).replace(' · 오늘', '')} · ${cnt}건`;
            d.font = { bold: true }; d.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFFF1C2' } };
            d.alignment = { vertical: 'middle', indent: 1 };
            ws.getRow(r).height = 22;
            r++;
          }
          const it = items.get(c.item_id) || {};
          const vals = [...(split ? [SHIFT[it.shift] || ''] : []), fName(c.floor_id), it.area || '', it.title || '', c.checked_by_name || '', timeLabel(c.checked_at), c.note || ''];
          const row = ws.getRow(r);
          vals.forEach((v, i) => { const cell = row.getCell(i + 1); cell.value = v; cell.border = border; cell.alignment = { vertical: 'middle', wrapText: true }; });
          for (let k = 0; k < 3; k++) {
            const cell = row.getCell(vals.length + k + 1); cell.border = border;
            const p = c.paths[k]; if (!p) continue;
            const pic = pics.get(p);
            if (!pic) { cell.value = '불러오기 실패'; cell.font = { color: { argb: 'FFD9452F' } }; cell.alignment = { vertical: 'middle', horizontal: 'center' }; continue; }
            const s = Math.min(PW / pic.w, PH / pic.h);
            const id = wb.addImage({ base64: pic.base64, extension: 'jpeg' });
            ws.addImage(id, { tl: { col: vals.length + k + 0.04, row: r - 1 + 0.06 }, ext: { width: Math.round(pic.w * s), height: Math.round(pic.h * s) }, editAs: 'oneCell' });
          }
          row.height = 98; // 사진 높이 120px ≈ 90pt + 여백
          r++;
        }
      }
      const buf = await wb.xlsx.writeBuffer();
      const bId = Number($('ph-branch').value) || null;
      const a = document.createElement('a');
      a.href = URL.createObjectURL(new Blob([buf], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }));
      a.download = `클린노트_사진_${phWeek}_${end}_${bId ? safeName(branchName(bId)) : '전체'}.xlsx`;
      document.body.appendChild(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(a.href), 60000);
      // 체크 1건의 사진이 모두 엑셀에 들어간 것만 서버에서 지울 대상
      const okRows = rows.filter((x) => !failIds.has(x.id));
      phSaved = { ids: [...new Set(okRows.map((x) => x.id))], paths: okRows.map((x) => x.photo_path) };
      renderPhotoDetail();
      const fail = rows.length - pics.size;
      if (fail) uiAlert(`${fail}장은 내려받지 못해 엑셀에 '불러오기 실패'로 표시했습니다.\n그 항목의 사진은 서버에서 지우지 않습니다.`);
    } catch (e) { uiAlert(errMsg(e)); } finally { hideBusy(); }
  });

  $('ph-delete').addEventListener('click', async () => {
    if (!phSaved) return;
    if (!(await uiConfirm(`PC에 저장한 사진 ${phSaved.paths.length}장을 서버에서 삭제할까요?\n되돌릴 수 없습니다. 엑셀 파일이 잘 열리는지 먼저 확인하세요.\n(체크 기록은 그대로 남습니다.)`))) return;
    showBusy('서버에서 삭제하는 중입니다...');
    try {
      for (let i = 0; i < phSaved.paths.length; i += 100) {
        const { error } = await sb.storage.from('photos').remove(phSaved.paths.slice(i, i + 100));
        if (error) throw error;
      }
      for (let i = 0; i < phSaved.ids.length; i += 500) {
        const { error } = await sb.rpc('mark_photos_archived', { p_ids: phSaved.ids.slice(i, i + 500) });
        if (error) throw error;
      }
      const n = phSaved.paths.length;
      await loadPhotos();
      uiAlert(`${n}장을 서버에서 삭제했습니다.`);
    } catch (e) { uiAlert(errMsg(e)); } finally { hideBusy(); }
  });

  // ---------------------------------------------------------------
  //  시작
  // ---------------------------------------------------------------
  (async () => {
    const { data } = await sb.auth.getSession();
    if (data.session?.user) await enterApp(data.session.user);
    else showView('login');
  })();
  sb.auth.onAuthStateChange((ev) => { if (ev === 'SIGNED_OUT') { me = null; showView('login'); } });
})();

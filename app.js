(() => {
  'use strict';

  const STORAGE_KEY = 'pantry_par_state_v1';

  // ---------- State Management ----------
  function makeDefaultState() {
    const seed = JSON.parse(JSON.stringify(window.DEFAULT_SEED_DATA));
    return {
      areas: seed.areas,
      stores: seed.stores,
      items: seed.items,
      session: {
        lastUpdated: null,
        counts: {},        // itemId -> integer (absent = Uncounted)
        overrides: {},     // itemId -> integer (manual shopping list qty override)
        checked: {},       // itemId or oneOffId -> true
        skipped: {},       // itemId or oneOffId -> true
        oneOffs: [],       // [{ id, name, qty, storeId, aisleId }]
      },
      ui: {
        tab: 'inventory',           // 'inventory' | 'shopping' | 'manage'
        manageSubtab: 'items',      // 'items' | 'areas' | 'stores' | 'settings'
        selectedStoreId: 'all',     // 'all' or store.id
        showZeroPar: false,
        collapsedAreas: {},         // areaId -> true
        collapsedDone: true,
        manageSearch: '',
        manageFilter: 'all',        // 'all' | 'active' | 'inactive'
        theme: 'system',            // 'system' | 'light' | 'dark'
        wakeLockEnabled: false,
      }
    };
  }

  function loadState() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return makeDefaultState();
      const parsed = JSON.parse(raw);
      const def = makeDefaultState();
      return {
        areas: Array.isArray(parsed.areas) && parsed.areas.length ? parsed.areas : def.areas,
        stores: Array.isArray(parsed.stores) && parsed.stores.length ? parsed.stores : def.stores,
        items: Array.isArray(parsed.items) ? parsed.items : def.items,
        session: { ...def.session, ...(parsed.session || {}) },
        ui: { ...def.ui, ...(parsed.ui || {}) },
      };
    } catch (e) {
      console.error('Failed to load state:', e);
      return makeDefaultState();
    }
  }

  let state = loadState();
  let wakeLockSentinel = null;
  let toastTimer = null;

  function saveState() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
    } catch (e) {
      showToast('Storage full — export a JSON backup');
    }
  }

  function uid(prefix) {
    return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
  }

  function esc(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function showToast(msg) {
    const el = document.getElementById('toast');
    el.textContent = msg;
    el.classList.remove('hidden');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.add('hidden'), 2400);
  }

  // ---------- Theme & Wake Lock ----------
  function applyTheme() {
    const pref = state.ui.theme || 'system';
    const isDark = pref === 'dark' || (pref === 'system' && window.matchMedia('(prefers-color-scheme: dark)').matches);
    document.documentElement.setAttribute('data-theme', isDark ? 'dark' : 'light');
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute('content', isDark ? '#0b1120' : '#0f766e');
  }

  window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => {
    if (state.ui.theme === 'system') applyTheme();
  });

  async function syncWakeLock() {
    const want = state.ui.wakeLockEnabled && state.ui.tab === 'shopping';
    if (!('wakeLock' in navigator)) return;
    if (want && !wakeLockSentinel) {
      try {
        wakeLockSentinel = await navigator.wakeLock.request('screen');
        wakeLockSentinel.addEventListener('release', () => { wakeLockSentinel = null; });
      } catch (e) {
        // Ignore permission/visibility errors
      }
    } else if (!want && wakeLockSentinel) {
      try {
        await wakeLockSentinel.release();
      } catch (e) {}
      wakeLockSentinel = null;
    }
  }

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') syncWakeLock();
  });

  // ---------- Helpers ----------
  function getArea(areaId) {
    return state.areas.find(a => a.id === areaId) || state.areas[0];
  }

  function getStore(storeId) {
    return state.stores.find(s => s.id === storeId) || state.stores[0];
  }

  function getAisle(storeId, aisleId) {
    const store = getStore(storeId);
    if (!store) return { id: '', name: 'General' };
    return store.aisles.find(a => a.id === aisleId) || store.aisles[0] || { id: '', name: 'General' };
  }

  function formatTimestamp(ts) {
    if (!ts) return 'No counts yet';
    const d = new Date(ts);
    return 'Updated ' + d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' }) +
      ' at ' + d.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
  }

  // Compute all shopping entries (counted items with Need > 0, plus one-offs)
  function getShoppingEntries() {
    const entries = [];
    for (const item of state.items) {
      const hasCount = Object.prototype.hasOwnProperty.call(state.session.counts, item.id);
      const hasOverride = Object.prototype.hasOwnProperty.call(state.session.overrides, item.id);
      if (!hasCount && !hasOverride) continue;
      const count = hasCount ? state.session.counts[item.id] : 0;
      const calcNeed = Math.max(0, item.par - count);
      const qty = hasOverride ? state.session.overrides[item.id] : calcNeed;
      if (qty <= 0 && !hasOverride) continue;
      if (qty <= 0 && hasOverride) continue;
      entries.push({
        id: item.id,
        name: item.name,
        qty,
        calcNeed,
        isOverridden: hasOverride && state.session.overrides[item.id] !== calcNeed,
        par: item.par,
        count,
        storeId: item.storeId,
        aisleId: item.aisleId,
        isOneOff: false,
        checked: !!state.session.checked[item.id],
        skipped: !!state.session.skipped[item.id],
      });
    }
    for (const o of state.session.oneOffs) {
      if (o.qty <= 0) continue;
      entries.push({
        id: o.id,
        name: o.name,
        qty: o.qty,
        calcNeed: o.qty,
        isOverridden: false,
        storeId: o.storeId,
        aisleId: o.aisleId,
        isOneOff: true,
        checked: !!state.session.checked[o.id],
        skipped: !!state.session.skipped[o.id],
      });
    }
    return entries;
  }

  function setCount(itemId, val) {
    const clean = Math.max(0, parseInt(val, 10) || 0);
    state.session.counts[itemId] = clean;
    delete state.session.overrides[itemId];
    state.session.lastUpdated = Date.now();
    saveState();
    render();
  }

  function stepCount(itemId, delta) {
    const hasCount = Object.prototype.hasOwnProperty.call(state.session.counts, itemId);
    const cur = hasCount ? state.session.counts[itemId] : 0;
    const next = hasCount ? Math.max(0, cur + delta) : (delta > 0 ? 1 : 0);
    setCount(itemId, next);
  }

  function startNewInventory() {
    state.session = {
      lastUpdated: null,
      counts: {},
      overrides: {},
      checked: {},
      skipped: {},
      oneOffs: [],
    };
    state.ui.collapsedAreas = {};
    saveState();
    closeModal();
    render();
    showToast('Started fresh inventory');
  }

  // ---------- Modals ----------
  function openModal(html) {
    const backdrop = document.getElementById('modal-backdrop');
    const sheet = document.getElementById('modal-sheet');
    sheet.innerHTML = html;
    backdrop.classList.remove('hidden');
  }

  function closeModal() {
    document.getElementById('modal-backdrop').classList.add('hidden');
    document.getElementById('modal-sheet').innerHTML = '';
  }

  document.getElementById('modal-backdrop').addEventListener('click', (e) => {
    if (e.target.id === 'modal-backdrop') closeModal();
  });

  function openConfirmResetModal() {
    openModal(`
      <div class="modal-header">
        <h2>Start New Inventory?</h2>
        <button class="btn-icon" data-close-modal type="button">✕</button>
      </div>
      <p style="margin:0 0 8px; color: var(--text-muted);">
        This resets all items to <strong>Uncounted</strong>, clears checked/skipped flags, clears manual quantity overrides, and removes one-off items.
      </p>
      <p style="margin:0; font-size:13px; color: var(--text-muted);">
        Your catalog, pars, areas, and store aisles are never touched.
      </p>
      <div class="modal-footer">
        <button class="btn" data-close-modal type="button">Cancel</button>
        <button class="btn btn-primary" id="confirm-reset-btn" type="button">Start Fresh</button>
      </div>
    `);
    document.getElementById('confirm-reset-btn').addEventListener('click', startNewInventory);
  }

  function openDirectCountModal(itemId) {
    const item = state.items.find(i => i.id === itemId);
    if (!item) return;
    const hasCount = Object.prototype.hasOwnProperty.call(state.session.counts, item.id);
    const cur = hasCount ? state.session.counts[item.id] : '';
    openModal(`
      <div class="modal-header">
        <h2>${esc(item.name)}</h2>
        <button class="btn-icon" data-close-modal type="button">✕</button>
      </div>
      <div class="form-group">
        <label for="direct-count-input">Current Count (Par: ${item.par})</label>
        <input id="direct-count-input" class="text-input" type="number" inputmode="numeric" min="0" value="${cur}" placeholder="0" style="font-size:20px; font-weight:700; text-align:center;" />
      </div>
      <div class="modal-footer">
        ${hasCount ? `<button class="btn" id="clear-count-btn" type="button">Uncount</button>` : ''}
        <button class="btn" data-close-modal type="button">Cancel</button>
        <button class="btn btn-primary" id="save-direct-count-btn" type="button">Save</button>
      </div>
    `);
    const inp = document.getElementById('direct-count-input');
    setTimeout(() => { inp.focus(); inp.select(); }, 30);
    document.getElementById('save-direct-count-btn').addEventListener('click', () => {
      setCount(item.id, inp.value === '' ? 0 : inp.value);
      closeModal();
    });
    inp.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        setCount(item.id, inp.value === '' ? 0 : inp.value);
        closeModal();
      }
    });
    const clearBtn = document.getElementById('clear-count-btn');
    if (clearBtn) {
      clearBtn.addEventListener('click', () => {
        delete state.session.counts[item.id];
        delete state.session.overrides[item.id];
        saveState();
        closeModal();
        render();
      });
    }
  }

  function buildStoreAisleSelects(storeId, aisleId) {
    const storeOptions = state.stores.map(s =>
      `<option value="${esc(s.id)}" ${s.id === storeId ? 'selected' : ''}>${esc(s.name)}</option>`
    ).join('');
    const store = getStore(storeId);
    const aisleOptions = (store ? store.aisles : []).map(a =>
      `<option value="${esc(a.id)}" ${a.id === aisleId ? 'selected' : ''}>${esc(a.name)}</option>`
    ).join('');
    return { storeOptions, aisleOptions };
  }

  function wireStoreAislePair(storeSelectEl, aisleSelectEl) {
    storeSelectEl.addEventListener('change', () => {
      const s = getStore(storeSelectEl.value);
      aisleSelectEl.innerHTML = (s ? s.aisles : []).map(a =>
        `<option value="${esc(a.id)}">${esc(a.name)}</option>`
      ).join('');
    });
  }

  function openOneOffModal() {
    const defaultStoreId = state.ui.selectedStoreId !== 'all' ? state.ui.selectedStoreId : state.stores[0].id;
    const defaultStore = getStore(defaultStoreId);
    const defaultAisleId = defaultStore.aisles[0]?.id || '';
    const { storeOptions, aisleOptions } = buildStoreAisleSelects(defaultStoreId, defaultAisleId);

    openModal(`
      <div class="modal-header">
        <h2>Add One-Off Item</h2>
        <button class="btn-icon" data-close-modal type="button">✕</button>
      </div>
      <div class="form-group">
        <label for="oo-name">Item Name</label>
        <input id="oo-name" class="text-input" type="text" placeholder="e.g., Birthday Candles" />
      </div>
      <div class="form-row">
        <div class="form-group">
          <label for="oo-qty">Quantity</label>
          <input id="oo-qty" class="text-input" type="number" inputmode="numeric" min="1" value="1" />
        </div>
        <div class="form-group">
          <label for="oo-store">Store</label>
          <select id="oo-store" class="select-input">${storeOptions}</select>
        </div>
      </div>
      <div class="form-group">
        <label for="oo-aisle">Aisle</label>
        <select id="oo-aisle" class="select-input">${aisleOptions}</select>
      </div>
      <div class="modal-footer">
        <button class="btn" data-close-modal type="button">Cancel</button>
        <button class="btn btn-primary" id="save-oo-btn" type="button">Add to List</button>
      </div>
    `);
    const nameEl = document.getElementById('oo-name');
    const storeEl = document.getElementById('oo-store');
    const aisleEl = document.getElementById('oo-aisle');
    wireStoreAislePair(storeEl, aisleEl);
    setTimeout(() => nameEl.focus(), 30);

    document.getElementById('save-oo-btn').addEventListener('click', () => {
      const name = nameEl.value.trim();
      if (!name) { nameEl.focus(); return; }
      const qty = Math.max(1, parseInt(document.getElementById('oo-qty').value, 10) || 1);
      state.session.oneOffs.push({
        id: uid('oneoff'),
        name,
        qty,
        storeId: storeEl.value,
        aisleId: aisleEl.value,
      });
      saveState();
      closeModal();
      render();
      showToast(`Added "${name}"`);
    });
  }

  function openItemModal(itemId) {
    const existing = itemId ? state.items.find(i => i.id === itemId) : null;
    const storeId = existing ? existing.storeId : state.stores[0].id;
    const aisleId = existing ? existing.aisleId : (state.stores[0].aisles[0]?.id || '');
    const areaId = existing ? existing.areaId : state.areas[0].id;
    const { storeOptions, aisleOptions } = buildStoreAisleSelects(storeId, aisleId);
    const areaOptions = state.areas.map(a =>
      `<option value="${esc(a.id)}" ${a.id === areaId ? 'selected' : ''}>${esc(a.name)}</option>`
    ).join('');

    openModal(`
      <div class="modal-header">
        <h2>${existing ? 'Edit Item' : 'New Catalog Item'}</h2>
        <button class="btn-icon" data-close-modal type="button">✕</button>
      </div>
      <div class="form-group">
        <label for="it-name">Item Name</label>
        <input id="it-name" class="text-input" type="text" value="${esc(existing ? existing.name : '')}" placeholder="e.g., Almond Milk" />
      </div>
      <div class="form-row">
        <div class="form-group">
          <label for="it-par">Par (0 = hidden)</label>
          <input id="it-par" class="text-input" type="number" inputmode="numeric" min="0" value="${existing ? existing.par : 1}" />
        </div>
        <div class="form-group">
          <label for="it-area">Household Area</label>
          <select id="it-area" class="select-input">${areaOptions}</select>
        </div>
      </div>
      <div class="form-row">
        <div class="form-group">
          <label for="it-store">Store</label>
          <select id="it-store" class="select-input">${storeOptions}</select>
        </div>
        <div class="form-group">
          <label for="it-aisle">Aisle</label>
          <select id="it-aisle" class="select-input">${aisleOptions}</select>
        </div>
      </div>
      <div class="modal-footer">
        ${existing ? `<button class="btn btn-danger" id="delete-item-btn" type="button" style="margin-right:auto;">Delete</button>` : ''}
        <button class="btn" data-close-modal type="button">Cancel</button>
        <button class="btn btn-primary" id="save-item-btn" type="button">Save</button>
      </div>
    `);

    const storeEl = document.getElementById('it-store');
    const aisleEl = document.getElementById('it-aisle');
    wireStoreAislePair(storeEl, aisleEl);

    document.getElementById('save-item-btn').addEventListener('click', () => {
      const name = document.getElementById('it-name').value.trim();
      if (!name) return;
      const par = Math.max(0, parseInt(document.getElementById('it-par').value, 10) || 0);
      const payload = {
        name,
        par,
        areaId: document.getElementById('it-area').value,
        storeId: storeEl.value,
        aisleId: aisleEl.value,
      };
      if (existing) {
        Object.assign(existing, payload);
      } else {
        state.items.push({ id: uid('item'), ...payload });
      }
      saveState();
      closeModal();
      render();
      showToast(existing ? 'Item updated' : 'Item added');
    });

    const delBtn = document.getElementById('delete-item-btn');
    if (delBtn) {
      delBtn.addEventListener('click', () => {
        if (!confirm(`Delete "${existing.name}"?`)) return;
        state.items = state.items.filter(i => i.id !== existing.id);
        delete state.session.counts[existing.id];
        delete state.session.overrides[existing.id];
        delete state.session.checked[existing.id];
        delete state.session.skipped[existing.id];
        saveState();
        closeModal();
        render();
        showToast('Item deleted');
      });
    }
  }

  // ---------- Render: Inventory Tab ----------
  function renderInventory() {
    const activeItems = state.items.filter(i => i.par > 0);
    const countedActive = activeItems.filter(i => Object.prototype.hasOwnProperty.call(state.session.counts, i.id)).length;
    const pct = activeItems.length ? Math.round((countedActive / activeItems.length) * 100) : 0;

    document.getElementById('header-title').textContent = 'Inventory';
    document.getElementById('header-subtitle').textContent = formatTimestamp(state.session.lastUpdated);

    document.getElementById('header-actions').innerHTML = `
      <button class="btn btn-sm ${state.ui.showZeroPar ? 'btn-soft' : ''}" id="toggle-zero-par" type="button">
        ${state.ui.showZeroPar ? 'Showing Par 0' : 'Hide Par 0'}
      </button>
      <button class="btn btn-sm btn-primary" id="new-inv-btn" type="button">New</button>
    `;

    document.getElementById('header-extra').innerHTML = `
      <div class="progress-wrap">
        <div class="progress-track"><div class="progress-fill" style="width:${pct}%"></div></div>
        <div class="progress-label">${countedActive} / ${activeItems.length} counted</div>
      </div>
    `;

    const visibleItems = state.ui.showZeroPar ? state.items : activeItems;
    let html = '';

    for (const area of state.areas) {
      const areaItems = visibleItems
        .filter(i => i.areaId === area.id)
        .sort((a, b) => a.name.localeCompare(b.name));
      if (!areaItems.length) continue;

      const areaCounted = areaItems.filter(i => Object.prototype.hasOwnProperty.call(state.session.counts, i.id)).length;
      const isCollapsed = !!state.ui.collapsedAreas[area.id];

      html += `
        <section class="group-card ${isCollapsed ? 'collapsed' : ''}">
          <button class="group-header" data-toggle-area="${esc(area.id)}" type="button">
            <span class="group-title">${esc(area.name)}</span>
            <span class="group-meta">
              <span>${areaCounted}/${areaItems.length}</span>
              <span class="chevron">▼</span>
            </span>
          </button>
          ${isCollapsed ? '' : areaItems.map(item => {
            const hasCount = Object.prototype.hasOwnProperty.call(state.session.counts, item.id);
            const count = hasCount ? state.session.counts[item.id] : null;
            const need = hasCount ? Math.max(0, item.par - count) : 0;
            const store = getStore(item.storeId);
            const aisle = getAisle(item.storeId, item.aisleId);
            let statusBadge = `<span class="badge badge-muted">Par ${item.par}</span>`;
            if (hasCount) {
              statusBadge += need > 0
                ? `<span class="badge badge-need">Buy ${need}</span>`
                : `<span class="badge badge-ok">Stocked</span>`;
            }
            return `
              <div class="inv-row ${hasCount ? 'counted' : 'uncounted'}">
                <div class="inv-row-top">
                  <div>
                    <div class="item-name">${esc(item.name)}</div>
                    <div class="item-sub">${esc(store?.name || '')}${aisle && aisle.name !== 'General' ? ' · ' + esc(aisle.name) : ''}</div>
                  </div>
                  <div class="badges">${statusBadge}</div>
                </div>
                <div class="stepper-bar">
                  <button class="step-btn quick-zero ${hasCount && count === 0 ? 'is-active' : ''}" data-set-zero="${esc(item.id)}" type="button" aria-label="Set 0">0</button>
                  <button class="step-btn" data-step-dec="${esc(item.id)}" type="button" aria-label="Decrease">−</button>
                  <button class="count-readout ${hasCount ? 'is-counted' : 'is-uncounted'}" data-direct-count="${esc(item.id)}" type="button">
                    ${hasCount ? count : 'Uncounted'}
                  </button>
                  <button class="step-btn" data-step-inc="${esc(item.id)}" type="button" aria-label="Increase">+</button>
                  <button class="step-btn quick-par ${hasCount && count === item.par ? 'is-active' : ''}" data-set-par="${esc(item.id)}" type="button" aria-label="Set to Par">Par</button>
                </div>
              </div>
            `;
          }).join('')}
        </section>
      `;
    }

    if (!html) {
      html = `<div class="empty-state"><h3>No items to count</h3><p>Add items or set a Par above 0 in the Manage tab.</p></div>`;
    }

    document.getElementById('main-content').innerHTML = html;

    document.getElementById('toggle-zero-par').addEventListener('click', () => {
      state.ui.showZeroPar = !state.ui.showZeroPar;
      saveState();
      render();
    });
    document.getElementById('new-inv-btn').addEventListener('click', openConfirmResetModal);
  }

  // ---------- Render: Shopping Tab ----------
  function renderShopping() {
    const allEntries = getShoppingEntries();
    const remainingAll = allEntries.filter(e => !e.checked && !e.skipped);

    document.getElementById('header-title').textContent = 'Shopping List';
    document.getElementById('header-subtitle').textContent =
      `${remainingAll.length} item${remainingAll.length === 1 ? '' : 's'} left to buy`;

    const wakeSupported = 'wakeLock' in navigator;
    document.getElementById('header-actions').innerHTML = `
      ${wakeSupported ? `
        <button class="btn btn-sm ${state.ui.wakeLockEnabled ? 'btn-soft' : ''}" id="toggle-wake-btn" type="button" title="Keep screen awake">
          ${state.ui.wakeLockEnabled ? '☀ Awake On' : '☀ Awake'}
        </button>
      ` : ''}
      <button class="btn btn-sm btn-primary" id="add-oneoff-btn" type="button">+ One-Off</button>
    `;

    // Store filter pills
    const pills = [
      { id: 'all', name: 'All Stores', count: remainingAll.length },
      ...state.stores.map(s => ({
        id: s.id,
        name: s.name,
        count: remainingAll.filter(e => e.storeId === s.id).length
      }))
    ];

    if (state.ui.selectedStoreId !== 'all' && !state.stores.some(s => s.id === state.ui.selectedStoreId)) {
      state.ui.selectedStoreId = 'all';
    }

    document.getElementById('header-extra').innerHTML = `
      <div class="pill-bar">
        ${pills.map(p => `
          <button class="pill ${state.ui.selectedStoreId === p.id ? 'active' : ''}" data-select-store="${esc(p.id)}" type="button">
            <span>${esc(p.name)}</span>
            <span class="pill-count">${p.count}</span>
          </button>
        `).join('')}
      </div>
    `;

    const filtered = state.ui.selectedStoreId === 'all'
      ? allEntries
      : allEntries.filter(e => e.storeId === state.ui.selectedStoreId);

    const activeList = filtered.filter(e => !e.checked && !e.skipped);
    const doneList = filtered.filter(e => e.checked || e.skipped);

    let html = '';

    // Group activeList by Store order -> Aisle order
    const storesToShow = state.ui.selectedStoreId === 'all'
      ? state.stores
      : state.stores.filter(s => s.id === state.ui.selectedStoreId);

    for (const store of storesToShow) {
      const storeItems = activeList.filter(e => e.storeId === store.id);
      if (!storeItems.length) continue;

      for (const aisle of store.aisles) {
        const aisleItems = storeItems
          .filter(e => e.aisleId === aisle.id)
          .sort((a, b) => a.name.localeCompare(b.name));
        if (!aisleItems.length) continue;

        const heading = state.ui.selectedStoreId === 'all'
          ? (aisle.name === 'General' ? store.name : `${store.name} · ${aisle.name}`)
          : aisle.name;

        html += `
          <section class="group-card">
            <div class="group-header">
              <span class="group-title">${esc(heading)}</span>
              <span class="group-meta">${aisleItems.length}</span>
            </div>
            ${aisleItems.map(entry => renderShopRow(entry, false)).join('')}
          </section>
        `;
      }

      // Catch any items whose aisle was removed/orphaned
      const validAisleIds = new Set(store.aisles.map(a => a.id));
      const orphanItems = storeItems.filter(e => !validAisleIds.has(e.aisleId));
      if (orphanItems.length) {
        html += `
          <section class="group-card">
            <div class="group-header">
              <span class="group-title">${esc(store.name)} · Other</span>
              <span class="group-meta">${orphanItems.length}</span>
            </div>
            ${orphanItems.map(entry => renderShopRow(entry, false)).join('')}
          </section>
        `;
      }
    }

    if (!activeList.length && !doneList.length) {
      html = `
        <div class="empty-state">
          <h3>Nothing to buy${state.ui.selectedStoreId === 'all' ? '' : ' here'}</h3>
          <p>Count items in the Inventory tab or tap <strong>+ One-Off</strong> to add something.</p>
        </div>
      `;
    } else if (!activeList.length && doneList.length) {
      html = `
        <div class="empty-state" style="padding: 20px;">
          <h3>All done!</h3>
          <p>Every item in this view is in your cart or skipped.</p>
        </div>
      `;
    }

    // Collapsible In Cart / Skipped section at bottom
    if (doneList.length) {
      const isCollapsed = !!state.ui.collapsedDone;
      html += `
        <section class="group-card ${isCollapsed ? 'collapsed' : ''}">
          <button class="group-header" id="toggle-done-section" type="button">
            <span class="group-title">In Cart / Skipped (${doneList.length})</span>
            <span class="group-meta"><span class="chevron">▼</span></span>
          </button>
          ${isCollapsed ? '' : doneList.map(entry => renderShopRow(entry, true)).join('')}
        </section>
      `;
    }

    document.getElementById('main-content').innerHTML = html;

    document.getElementById('add-oneoff-btn').addEventListener('click', openOneOffModal);
    const wakeBtn = document.getElementById('toggle-wake-btn');
    if (wakeBtn) {
      wakeBtn.addEventListener('click', () => {
        state.ui.wakeLockEnabled = !state.ui.wakeLockEnabled;
        saveState();
        syncWakeLock();
        render();
        showToast(state.ui.wakeLockEnabled ? 'Screen will stay awake' : 'Auto-sleep restored');
      });
    }
    const doneToggle = document.getElementById('toggle-done-section');
    if (doneToggle) {
      doneToggle.addEventListener('click', () => {
        state.ui.collapsedDone = !state.ui.collapsedDone;
        saveState();
        render();
      });
    }
  }

  function renderShopRow(entry, isDone) {
    const metaParts = [];
    if (entry.isOneOff) metaParts.push('One-off');
    else metaParts.push(`Have ${entry.count} / Par ${entry.par}`);
    if (entry.isOverridden) metaParts.push('Edited');
    if (entry.skipped) metaParts.push('Skipped');

    return `
      <div class="shop-row ${isDone ? 'done' : ''}">
        <button class="check-btn ${entry.checked ? 'checked' : ''}" data-shop-check="${esc(entry.id)}" type="button" aria-label="Toggle purchased">
          ${entry.checked ? '✓' : ''}
        </button>
        <div class="shop-info">
          <div class="item-name">${esc(entry.name)}</div>
          <div class="item-sub">${esc(metaParts.join(' · '))}</div>
        </div>
        ${isDone ? `
          <button class="skip-btn" data-shop-undo="${esc(entry.id)}" type="button">Undo</button>
        ` : `
          <div class="shop-qty-controls">
            <button class="mini-step" data-shop-qty-dec="${esc(entry.id)}" data-oneoff="${entry.isOneOff ? '1' : '0'}" type="button">−</button>
            <span class="shop-qty-val">${entry.qty}</span>
            <button class="mini-step" data-shop-qty-inc="${esc(entry.id)}" data-oneoff="${entry.isOneOff ? '1' : '0'}" type="button">+</button>
          </div>
          <button class="skip-btn" data-shop-skip="${esc(entry.id)}" type="button">Skip</button>
        `}
      </div>
    `;
  }

  // ---------- Render: Manage Tab ----------
  function renderManage() {
    document.getElementById('header-title').textContent = 'Manage';
    document.getElementById('header-subtitle').textContent = `${state.items.length} items · ${state.stores.length} stores · ${state.areas.length} areas`;

    const sub = state.ui.manageSubtab;
    document.getElementById('header-actions').innerHTML = sub === 'items'
      ? `<button class="btn btn-sm btn-primary" id="add-item-btn" type="button">+ Item</button>`
      : '';

    document.getElementById('header-extra').innerHTML = `
      <div class="subtabs">
        <button class="subtab-btn ${sub === 'items' ? 'active' : ''}" data-subtab="items" type="button">Items</button>
        <button class="subtab-btn ${sub === 'areas' ? 'active' : ''}" data-subtab="areas" type="button">Areas</button>
        <button class="subtab-btn ${sub === 'stores' ? 'active' : ''}" data-subtab="stores" type="button">Stores</button>
        <button class="subtab-btn ${sub === 'settings' ? 'active' : ''}" data-subtab="settings" type="button">Backup</button>
      </div>
    `;

    const main = document.getElementById('main-content');
    if (sub === 'items') renderManageItems(main);
    else if (sub === 'areas') renderManageAreas(main);
    else if (sub === 'stores') renderManageStores(main);
    else renderManageSettings(main);

    const addItemBtn = document.getElementById('add-item-btn');
    if (addItemBtn) addItemBtn.addEventListener('click', () => openItemModal(null));
  }

  function renderManageItems(container) {
    const q = (state.ui.manageSearch || '').toLowerCase();
    const f = state.ui.manageFilter;
    const filtered = state.items
      .filter(i => {
        if (f === 'active' && i.par <= 0) return false;
        if (f === 'inactive' && i.par > 0) return false;
        if (q && !i.name.toLowerCase().includes(q)) return false;
        return true;
      })
      .sort((a, b) => a.name.localeCompare(b.name));

    container.innerHTML = `
      <div style="display:flex; gap:8px; margin-bottom:10px;">
        <input id="manage-search" class="search-input" type="search" placeholder="Search items..." value="${esc(state.ui.manageSearch)}" />
      </div>
      <div class="pill-bar" style="margin-bottom:10px;">
        <button class="pill ${f === 'all' ? 'active' : ''}" data-mfilter="all" type="button">All <span class="pill-count">${state.items.length}</span></button>
        <button class="pill ${f === 'active' ? 'active' : ''}" data-mfilter="active" type="button">Active <span class="pill-count">${state.items.filter(i => i.par > 0).length}</span></button>
        <button class="pill ${f === 'inactive' ? 'active' : ''}" data-mfilter="inactive" type="button">Par 0 <span class="pill-count">${state.items.filter(i => i.par === 0).length}</span></button>
      </div>
      <section class="group-card">
        ${filtered.length ? filtered.map(item => {
          const area = getArea(item.areaId);
          const store = getStore(item.storeId);
          const aisle = getAisle(item.storeId, item.aisleId);
          return `
            <div class="manage-row">
              <div>
                <div class="item-name">${esc(item.name)}</div>
                <div class="item-sub">Par ${item.par} · ${esc(area?.name || '')} · ${esc(store?.name || '')}${aisle && aisle.name !== 'General' ? ' (' + esc(aisle.name) + ')' : ''}</div>
              </div>
              <div class="manage-actions">
                <button class="btn btn-sm" data-edit-item="${esc(item.id)}" type="button">Edit</button>
              </div>
            </div>
          `;
        }).join('') : `<div class="empty-state"><p>No matching items.</p></div>`}
      </section>
    `;

    const searchEl = document.getElementById('manage-search');
    searchEl.addEventListener('input', (e) => {
      state.ui.manageSearch = e.target.value;
      renderManageItems(container);
      const nextEl = document.getElementById('manage-search');
      nextEl.focus();
      nextEl.setSelectionRange(nextEl.value.length, nextEl.value.length);
    });
  }

  function renderManageAreas(container) {
    container.innerHTML = `
      <div style="display:flex; gap:8px; margin-bottom:12px;">
        <input id="new-area-name" class="text-input" type="text" placeholder="New area name (e.g., Garage)" />
        <button class="btn btn-primary" id="add-area-btn" type="button">Add</button>
      </div>
      <section class="group-card">
        ${state.areas.map((area, idx) => {
          const count = state.items.filter(i => i.areaId === area.id).length;
          return `
            <div class="manage-row">
              <div>
                <div class="item-name">${esc(area.name)}</div>
                <div class="item-sub">${count} item${count === 1 ? '' : 's'}</div>
              </div>
              <div class="manage-actions">
                <button class="btn-icon" data-move-area-up="${idx}" ${idx === 0 ? 'disabled style="opacity:.35"' : ''} type="button">▲</button>
                <button class="btn-icon" data-move-area-down="${idx}" ${idx === state.areas.length - 1 ? 'disabled style="opacity:.35"' : ''} type="button">▼</button>
                <button class="btn btn-sm" data-rename-area="${esc(area.id)}" type="button">Rename</button>
                ${state.areas.length > 1 ? `<button class="btn btn-sm" data-delete-area="${esc(area.id)}" type="button" style="color:var(--danger)">✕</button>` : ''}
              </div>
            </div>
          `;
        }).join('')}
      </section>
    `;

    document.getElementById('add-area-btn').addEventListener('click', () => {
      const inp = document.getElementById('new-area-name');
      const name = inp.value.trim();
      if (!name) return;
      state.areas.push({ id: uid('area'), name });
      saveState();
      render();
      showToast('Area added');
    });
  }

  function renderManageStores(container) {
    container.innerHTML = `
      <div style="display:flex; gap:8px; margin-bottom:12px;">
        <input id="new-store-name" class="text-input" type="text" placeholder="New store name (e.g., Rouses)" />
        <button class="btn btn-primary" id="add-store-btn" type="button">Add</button>
      </div>
      ${state.stores.map((store, sIdx) => `
        <section class="group-card">
          <div class="group-header">
            <span class="group-title">${esc(store.name)}</span>
            <div class="manage-actions">
              <button class="btn-icon" data-move-store-up="${sIdx}" ${sIdx === 0 ? 'disabled style="opacity:.35"' : ''} type="button">▲</button>
              <button class="btn-icon" data-move-store-down="${sIdx}" ${sIdx === state.stores.length - 1 ? 'disabled style="opacity:.35"' : ''} type="button">▼</button>
              <button class="btn btn-sm" data-rename-store="${esc(store.id)}" type="button">Rename</button>
              ${state.stores.length > 1 ? `<button class="btn btn-sm" data-delete-store="${esc(store.id)}" type="button" style="color:var(--danger)">✕</button>` : ''}
            </div>
          </div>
          ${store.aisles.map((aisle, aIdx) => `
            <div class="manage-row">
              <div class="item-name" style="font-size:14px;">${esc(aisle.name)}</div>
              <div class="manage-actions">
                <button class="btn-icon" data-move-aisle-up="${esc(store.id)}|${aIdx}" ${aIdx === 0 ? 'disabled style="opacity:.35"' : ''} type="button">▲</button>
                <button class="btn-icon" data-move-aisle-down="${esc(store.id)}|${aIdx}" ${aIdx === store.aisles.length - 1 ? 'disabled style="opacity:.35"' : ''} type="button">▼</button>
                <button class="btn btn-sm" data-rename-aisle="${esc(store.id)}|${esc(aisle.id)}" type="button">Edit</button>
                ${store.aisles.length > 1 ? `<button class="btn btn-sm" data-delete-aisle="${esc(store.id)}|${esc(aisle.id)}" type="button" style="color:var(--danger)">✕</button>` : ''}
              </div>
            </div>
          `).join('')}
          <div style="padding:10px 12px; display:flex; gap:8px; background:var(--surface-2);">
            <input class="text-input" data-new-aisle-input="${esc(store.id)}" type="text" placeholder="Add aisle to ${esc(store.name)}..." style="min-height:36px;" />
            <button class="btn btn-sm btn-soft" data-add-aisle="${esc(store.id)}" type="button">+ Aisle</button>
          </div>
        </section>
      `).join('')}
    `;

    document.getElementById('add-store-btn').addEventListener('click', () => {
      const inp = document.getElementById('new-store-name');
      const name = inp.value.trim();
      if (!name) return;
      state.stores.push({
        id: uid('store'),
        name,
        aisles: [{ id: uid('aisle'), name: 'General' }]
      });
      saveState();
      render();
      showToast('Store added');
    });
  }

  function renderManageSettings(container) {
    const t = state.ui.theme;
    container.innerHTML = `
      <div class="setting-card">
        <h3>Appearance</h3>
        <div class="theme-grid">
          <button class="btn ${t === 'system' ? 'btn-primary' : ''}" data-set-theme="system" type="button">System</button>
          <button class="btn ${t === 'light' ? 'btn-primary' : ''}" data-set-theme="light" type="button">Light</button>
          <button class="btn ${t === 'dark' ? 'btn-primary' : ''}" data-set-theme="dark" type="button">Dark</button>
        </div>
      </div>

      <div class="setting-card">
        <h3>Full Backup (JSON)</h3>
        <p style="margin:0 0 10px; font-size:13px; color:var(--text-muted);">
          Saves everything: areas, stores, aisle order, items, pars, and current session.
        </p>
        <div class="setting-btn-grid">
          <button class="btn btn-soft" id="export-json-btn" type="button">Export JSON</button>
          <button class="btn" id="import-json-btn" type="button">Import JSON</button>
        </div>
      </div>

      <div class="setting-card">
        <h3>Bulk Edit Catalog (CSV)</h3>
        <p style="margin:0 0 10px; font-size:13px; color:var(--text-muted);">
          Export your items to edit pars, areas, or aisles in Google Sheets / Excel, then re-import.
        </p>
        <div class="setting-btn-grid">
          <button class="btn btn-soft" id="export-csv-btn" type="button">Export CSV</button>
          <button class="btn" id="import-csv-btn" type="button">Import CSV</button>
        </div>
      </div>

      <div class="setting-card">
        <h3>Factory Reset</h3>
        <p style="margin:0 0 10px; font-size:13px; color:var(--text-muted);">
          Restore the original 74-item catalog, areas, and stores from your initial spreadsheet.
        </p>
        <button class="btn btn-danger" id="factory-reset-btn" type="button" style="width:100%;">Reset to Default Catalog</button>
      </div>
    `;

    document.getElementById('export-json-btn').addEventListener('click', exportJSON);
    document.getElementById('import-json-btn').addEventListener('click', () => document.getElementById('import-json-input').click());
    document.getElementById('export-csv-btn').addEventListener('click', exportCSV);
    document.getElementById('import-csv-btn').addEventListener('click', () => document.getElementById('import-csv-input').click());
    document.getElementById('factory-reset-btn').addEventListener('click', () => {
      if (!confirm('Reset all items, areas, stores, and counts back to the original 74-item spreadsheet?')) return;
      state = makeDefaultState();
      saveState();
      applyTheme();
      render();
      showToast('Restored default catalog');
    });
  }

  // ---------- Import / Export ----------
  function downloadFile(filename, content, mime) {
    const blob = new Blob([content], { type: mime });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  }

  function exportJSON() {
    const stamp = new Date().toISOString().slice(0, 10);
    downloadFile(`pantry-par-backup-${stamp}.json`, JSON.stringify(state, null, 2), 'application/json');
    showToast('Exported JSON backup');
  }

  function csvCell(val) {
    const s = String(val ?? '');
    return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  }

  function exportCSV() {
    const header = ['ItemName', 'Par', 'Area', 'Store', 'Aisle'];
    const rows = [header.join(',')];
    for (const item of state.items) {
      const area = getArea(item.areaId)?.name || '';
      const store = getStore(item.storeId)?.name || '';
      const aisle = getAisle(item.storeId, item.aisleId)?.name || '';
      rows.push([item.name, item.par, area, store, aisle].map(csvCell).join(','));
    }
    const stamp = new Date().toISOString().slice(0, 10);
    downloadFile(`pantry-par-catalog-${stamp}.csv`, rows.join('\n'), 'text/csv');
    showToast('Exported CSV catalog');
  }

  function parseCSV(text) {
    const rows = [];
    let row = [], cell = '', inQuotes = false;
    for (let i = 0; i < text.length; i++) {
      const ch = text[i];
      if (inQuotes) {
        if (ch === '"' && text[i + 1] === '"') { cell += '"'; i++; }
        else if (ch === '"') inQuotes = false;
        else cell += ch;
      } else {
        if (ch === '"') inQuotes = true;
        else if (ch === ',') { row.push(cell); cell = ''; }
        else if (ch === '\n' || ch === '\r') {
          if (ch === '\r' && text[i + 1] === '\n') i++;
          row.push(cell);
          if (row.some(c => c.trim() !== '')) rows.push(row);
          row = []; cell = '';
        } else cell += ch;
      }
    }
    if (cell.length || row.length) {
      row.push(cell);
      if (row.some(c => c.trim() !== '')) rows.push(row);
    }
    return rows;
  }

  document.getElementById('import-json-input').addEventListener('change', (e) => {
    const file = e.target.files[0];
    e.target.value = '';
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const parsed = JSON.parse(reader.result);
        if (!Array.isArray(parsed.items) || !Array.isArray(parsed.stores) || !Array.isArray(parsed.areas)) {
          throw new Error('Invalid backup format');
        }
        const def = makeDefaultState();
        state = {
          areas: parsed.areas,
          stores: parsed.stores,
          items: parsed.items,
          session: { ...def.session, ...(parsed.session || {}) },
          ui: { ...state.ui, ...(parsed.ui || {}) },
        };
        saveState();
        applyTheme();
        render();
        showToast(`Imported ${state.items.length} items`);
      } catch (err) {
        alert('Could not import JSON: ' + err.message);
      }
    };
    reader.readAsText(file);
  });

  document.getElementById('import-csv-input').addEventListener('change', (e) => {
    const file = e.target.files[0];
    e.target.value = '';
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const rows = parseCSV(reader.result);
        if (rows.length < 2) throw new Error('CSV has no data rows');
        const header = rows[0].map(h => h.trim().toLowerCase());
        const iName = header.indexOf('itemname');
        const iPar = header.indexOf('par');
        const iArea = header.indexOf('area');
        const iStore = header.indexOf('store');
        const iAisle = header.indexOf('aisle');
        if (iName === -1 || iPar === -1) {
          throw new Error('CSV must include ItemName and Par columns');
        }

        const newItems = [];
        for (let r = 1; r < rows.length; r++) {
          const cols = rows[r];
          const name = (cols[iName] || '').trim();
          if (!name) continue;
          const par = Math.max(0, parseInt(cols[iPar], 10) || 0);
          const areaName = (iArea >= 0 ? cols[iArea] : '').trim() || state.areas[0].name;
          const storeName = (iStore >= 0 ? cols[iStore] : '').trim() || state.stores[0].name;
          const aisleName = (iAisle >= 0 ? cols[iAisle] : '').trim() || 'General';

          let area = state.areas.find(a => a.name.toLowerCase() === areaName.toLowerCase());
          if (!area) {
            area = { id: uid('area'), name: areaName };
            state.areas.push(area);
          }

          let store = state.stores.find(s => s.name.toLowerCase() === storeName.toLowerCase());
          if (!store) {
            store = { id: uid('store'), name: storeName, aisles: [] };
            state.stores.push(store);
          }

          let aisle = store.aisles.find(a => a.name.toLowerCase() === aisleName.toLowerCase());
          if (!aisle) {
            aisle = { id: uid('aisle'), name: aisleName };
            store.aisles.push(aisle);
          }

          const existing = state.items.find(it => it.name.toLowerCase() === name.toLowerCase());
          newItems.push({
            id: existing ? existing.id : uid('item'),
            name,
            par,
            areaId: area.id,
            storeId: store.id,
            aisleId: aisle.id,
          });
        }

        if (!newItems.length) throw new Error('No valid items found in CSV');
        state.items = newItems;
        saveState();
        render();
        showToast(`Imported ${newItems.length} items from CSV`);
      } catch (err) {
        alert('Could not import CSV: ' + err.message);
      }
    };
    reader.readAsText(file);
  });

  // ---------- Global Delegated Event Handlers ----------
  document.addEventListener('click', (e) => {
    const target = e.target.closest('[data-tab],[data-subtab],[data-close-modal],[data-toggle-area],[data-set-zero],[data-set-par],[data-step-dec],[data-step-inc],[data-direct-count],[data-select-store],[data-shop-check],[data-shop-skip],[data-shop-undo],[data-shop-qty-dec],[data-shop-qty-inc],[data-mfilter],[data-edit-item],[data-move-area-up],[data-move-area-down],[data-rename-area],[data-delete-area],[data-move-store-up],[data-move-store-down],[data-rename-store],[data-delete-store],[data-move-aisle-up],[data-move-aisle-down],[data-rename-aisle],[data-delete-aisle],[data-add-aisle],[data-set-theme]');
    if (!target) return;

    if (target.hasAttribute('data-close-modal')) {
      closeModal();
      return;
    }

    if (target.hasAttribute('data-tab')) {
      state.ui.tab = target.getAttribute('data-tab');
      saveState();
      syncWakeLock();
      render();
      window.scrollTo(0, 0);
      return;
    }

    if (target.hasAttribute('data-subtab')) {
      state.ui.manageSubtab = target.getAttribute('data-subtab');
      saveState();
      render();
      return;
    }

    if (target.hasAttribute('data-toggle-area')) {
      const id = target.getAttribute('data-toggle-area');
      state.ui.collapsedAreas[id] = !state.ui.collapsedAreas[id];
      saveState();
      render();
      return;
    }

    if (target.hasAttribute('data-set-zero')) {
      setCount(target.getAttribute('data-set-zero'), 0);
      return;
    }

    if (target.hasAttribute('data-set-par')) {
      const id = target.getAttribute('data-set-par');
      const item = state.items.find(i => i.id === id);
      if (item) setCount(id, item.par);
      return;
    }

    if (target.hasAttribute('data-step-dec')) {
      stepCount(target.getAttribute('data-step-dec'), -1);
      return;
    }

    if (target.hasAttribute('data-step-inc')) {
      stepCount(target.getAttribute('data-step-inc'), 1);
      return;
    }

    if (target.hasAttribute('data-direct-count')) {
      openDirectCountModal(target.getAttribute('data-direct-count'));
      return;
    }

    if (target.hasAttribute('data-select-store')) {
      state.ui.selectedStoreId = target.getAttribute('data-select-store');
      saveState();
      render();
      return;
    }

    if (target.hasAttribute('data-shop-check')) {
      const id = target.getAttribute('data-shop-check');
      const wasChecked = !!state.session.checked[id];
      if (wasChecked) delete state.session.checked[id];
      else {
        state.session.checked[id] = true;
        delete state.session.skipped[id];
      }
      saveState();
      render();
      return;
    }

    if (target.hasAttribute('data-shop-skip')) {
      const id = target.getAttribute('data-shop-skip');
      state.session.skipped[id] = true;
      delete state.session.checked[id];
      saveState();
      render();
      return;
    }

    if (target.hasAttribute('data-shop-undo')) {
      const id = target.getAttribute('data-shop-undo');
      delete state.session.checked[id];
      delete state.session.skipped[id];
      saveState();
      render();
      return;
    }

    if (target.hasAttribute('data-shop-qty-dec') || target.hasAttribute('data-shop-qty-inc')) {
      const isInc = target.hasAttribute('data-shop-qty-inc');
      const id = target.getAttribute(isInc ? 'data-shop-qty-inc' : 'data-shop-qty-dec');
      const isOneOff = target.getAttribute('data-oneoff') === '1';
      const delta = isInc ? 1 : -1;
      if (isOneOff) {
        const o = state.session.oneOffs.find(x => x.id === id);
        if (o) {
          o.qty = Math.max(0, o.qty + delta);
          if (o.qty === 0) state.session.oneOffs = state.session.oneOffs.filter(x => x.id !== id);
        }
      } else {
        const entry = getShoppingEntries().find(x => x.id === id);
        if (entry) {
          const next = Math.max(0, entry.qty + delta);
          state.session.overrides[id] = next;
        }
      }
      saveState();
      render();
      return;
    }

    if (target.hasAttribute('data-mfilter')) {
      state.ui.manageFilter = target.getAttribute('data-mfilter');
      saveState();
      render();
      return;
    }

    if (target.hasAttribute('data-edit-item')) {
      openItemModal(target.getAttribute('data-edit-item'));
      return;
    }

    // Areas CRUD
    if (target.hasAttribute('data-move-area-up') || target.hasAttribute('data-move-area-down')) {
      const isUp = target.hasAttribute('data-move-area-up');
      const idx = parseInt(target.getAttribute(isUp ? 'data-move-area-up' : 'data-move-area-down'), 10);
      const swap = isUp ? idx - 1 : idx + 1;
      if (swap >= 0 && swap < state.areas.length) {
        [state.areas[idx], state.areas[swap]] = [state.areas[swap], state.areas[idx]];
        saveState();
        render();
      }
      return;
    }

    if (target.hasAttribute('data-rename-area')) {
      const area = state.areas.find(a => a.id === target.getAttribute('data-rename-area'));
      if (!area) return;
      const next = prompt('Rename area:', area.name);
      if (next && next.trim()) {
        area.name = next.trim();
        saveState();
        render();
      }
      return;
    }

    if (target.hasAttribute('data-delete-area')) {
      const id = target.getAttribute('data-delete-area');
      const area = state.areas.find(a => a.id === id);
      if (!area || state.areas.length <= 1) return;
      if (!confirm(`Delete area "${area.name}"? Its items will move to the first remaining area.`)) return;
      state.areas = state.areas.filter(a => a.id !== id);
      const fallbackId = state.areas[0].id;
      state.items.forEach(i => { if (i.areaId === id) i.areaId = fallbackId; });
      saveState();
      render();
      return;
    }

    // Stores & Aisles CRUD
    if (target.hasAttribute('data-move-store-up') || target.hasAttribute('data-move-store-down')) {
      const isUp = target.hasAttribute('data-move-store-up');
      const idx = parseInt(target.getAttribute(isUp ? 'data-move-store-up' : 'data-move-store-down'), 10);
      const swap = isUp ? idx - 1 : idx + 1;
      if (swap >= 0 && swap < state.stores.length) {
        [state.stores[idx], state.stores[swap]] = [state.stores[swap], state.stores[idx]];
        saveState();
        render();
      }
      return;
    }

    if (target.hasAttribute('data-rename-store')) {
      const store = state.stores.find(s => s.id === target.getAttribute('data-rename-store'));
      if (!store) return;
      const next = prompt('Rename store:', store.name);
      if (next && next.trim()) {
        store.name = next.trim();
        saveState();
        render();
      }
      return;
    }

    if (target.hasAttribute('data-delete-store')) {
      const id = target.getAttribute('data-delete-store');
      const store = state.stores.find(s => s.id === id);
      if (!store || state.stores.length <= 1) return;
      if (!confirm(`Delete store "${store.name}"? Its items will move to the first remaining store.`)) return;
      state.stores = state.stores.filter(s => s.id !== id);
      const fbStore = state.stores[0];
      const fbAisle = fbStore.aisles[0].id;
      state.items.forEach(i => {
        if (i.storeId === id) { i.storeId = fbStore.id; i.aisleId = fbAisle; }
      });
      saveState();
      render();
      return;
    }

    if (target.hasAttribute('data-add-aisle')) {
      const storeId = target.getAttribute('data-add-aisle');
      const store = state.stores.find(s => s.id === storeId);
      const inp = document.querySelector(`[data-new-aisle-input="${storeId}"]`);
      const name = inp ? inp.value.trim() : '';
      if (!store || !name) return;
      store.aisles.push({ id: uid('aisle'), name });
      saveState();
      render();
      showToast('Aisle added');
      return;
    }

    if (target.hasAttribute('data-move-aisle-up') || target.hasAttribute('data-move-aisle-down')) {
      const isUp = target.hasAttribute('data-move-aisle-up');
      const [storeId, idxStr] = target.getAttribute(isUp ? 'data-move-aisle-up' : 'data-move-aisle-down').split('|');
      const store = state.stores.find(s => s.id === storeId);
      const idx = parseInt(idxStr, 10);
      const swap = isUp ? idx - 1 : idx + 1;
      if (store && swap >= 0 && swap < store.aisles.length) {
        [store.aisles[idx], store.aisles[swap]] = [store.aisles[swap], store.aisles[idx]];
        saveState();
        render();
      }
      return;
    }

    if (target.hasAttribute('data-rename-aisle')) {
      const [storeId, aisleId] = target.getAttribute('data-rename-aisle').split('|');
      const store = state.stores.find(s => s.id === storeId);
      const aisle = store?.aisles.find(a => a.id === aisleId);
      if (!aisle) return;
      const next = prompt('Rename aisle:', aisle.name);
      if (next && next.trim()) {
        aisle.name = next.trim();
        saveState();
        render();
      }
      return;
    }

    if (target.hasAttribute('data-delete-aisle')) {
      const [storeId, aisleId] = target.getAttribute('data-delete-aisle').split('|');
      const store = state.stores.find(s => s.id === storeId);
      if (!store || store.aisles.length <= 1) return;
      const aisle = store.aisles.find(a => a.id === aisleId);
      if (!aisle || !confirm(`Delete aisle "${aisle.name}"?`)) return;
      store.aisles = store.aisles.filter(a => a.id !== aisleId);
      const fbAisle = store.aisles[0].id;
      state.items.forEach(i => { if (i.storeId === storeId && i.aisleId === aisleId) i.aisleId = fbAisle; });
      saveState();
      render();
      return;
    }

    if (target.hasAttribute('data-set-theme')) {
      state.ui.theme = target.getAttribute('data-set-theme');
      saveState();
      applyTheme();
      render();
      return;
    }
  });

  // ---------- Main Render ----------
  function render() {
    // Update bottom nav active state & shopping badge
    document.querySelectorAll('.nav-btn').forEach(btn => {
      btn.classList.toggle('active', btn.getAttribute('data-tab') === state.ui.tab);
    });
    const remainingCount = getShoppingEntries().filter(e => !e.checked && !e.skipped).length;
    const badge = document.getElementById('nav-shop-badge');
    badge.textContent = remainingCount;
    badge.classList.toggle('hidden', remainingCount === 0);

    if (state.ui.tab === 'inventory') renderInventory();
    else if (state.ui.tab === 'shopping') renderShopping();
    else renderManage();
  }

  // ---------- Init ----------
  applyTheme();
  render();
  syncWakeLock();

  if ('serviceWorker' in navigator) {
    window.addEventListener('load', () => {
      navigator.serviceWorker.register('./sw.js').catch(() => {});
    });
  }
})();

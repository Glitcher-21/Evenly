
const SUPABASE_URL = 'https://moddducowznbmbsztekm.supabase.co';
const SUPABASE_ANON_KEY = 'sb_publishable_6Kyc5VZaYoQUZveLRYhGzQ_reZqK7SW';

const $ = id => document.getElementById(id);

const el = (tag, text, cls) => {
  const n = document.createElement(tag);
  if (text != null) n.textContent = text;
  if (cls) n.className = cls;
  return n;
};

const money = c => 'NPR ' + (c / 100).toLocaleString('en-IN', {
  minimumFractionDigits: 2,
  maximumFractionDigits: 2
});

const shortMoney = c => 'NPR ' + Math.round(c / 100).toLocaleString('en-IN');
const today = () => new Date().toLocaleDateString('en-CA');
const ok = ({ data, error }) => {
  if (error) throw error;
  return data;
};

let toastTimer;

const msg = text => {
  if ($('expDlg').open) {
    $('experr').textContent = text || '';
    return;
  }

  $('msg').textContent = text || '';
  clearTimeout(toastTimer);

  if (text) {
    toastTimer = setTimeout(() => {
      $('msg').textContent = '';
    }, 3500);
  }
};

const hash = new URLSearchParams(location.hash.slice(1));

if (hash.get('type') === 'recovery') {
  sessionStorage.setItem('recovery', '1');
}

let recovering = !!sessionStorage.getItem('recovery');

let db, me, gid, editing, requestId;
let splitMode = 'equal';
let activeFilter = '';
let groups = [];
let members = [];
let items = [];
let loadSeq = 0;

// Profile picture cache
let profileByUser = {};

let lastScrollY = window.scrollY;

window.addEventListener('scroll', () => {
  const fab = $('fab');
  if (!fab || fab.hidden) return;

  if (window.scrollY > lastScrollY && window.scrollY > 80) {
    fab.classList.replace('expanded', 'collapsed');
  } else {
    fab.classList.replace('collapsed', 'expanded');
  }

  lastScrollY = window.scrollY;
}, { passive: true });

async function run(btn, fn) {
  if (btn?.disabled) return;

  if (btn) btn.disabled = true;

  msg('');
  $('loading').hidden = false;

  try {
    await fn();
  } catch (e) {
    msg(e.message || 'Network error. Try again.');
  } finally {
    if (btn) btn.disabled = false;
    $('loading').hidden = true;
  }
}

// ----------------------------------------
// PROFILE PICTURES
// ----------------------------------------

// Convert HEIC / HEIF images to JPEG before uploading
async function prepareAvatarImage(file) {
  if (!file) throw Error('Please select an image.');

  const isHeic =
    /image\/hei[cf]/i.test(file.type) ||
    /\.(heic|heif)$/i.test(file.name);

  let output = file;

  if (isHeic) {
    if (typeof window.heic2any !== 'function') {
      throw Error(
        'Image converter failed to load. Please refresh and try again.'
      );
    }

    const converted = await window.heic2any({
      blob: file,
      toType: 'image/jpeg',
      quality: 0.88
    });

    const blob = Array.isArray(converted)
      ? converted[0]
      : converted;

    output = new File(
      [blob],
      file.name.replace(/\.(heic|heif)$/i, '.jpg'),
      {
        type: 'image/jpeg',
        lastModified: Date.now()
      }
    );
  }

  if (!['image/jpeg', 'image/png', 'image/webp'].includes(output.type)) {
    throw Error('Please select a JPEG, PNG, WebP or HEIC image.');
  }

  if (output.size > 5 * 1024 * 1024) {
    throw Error('Image must be smaller than 5 MB.');
  }

  return output;
}

// Display the current user's avatar in the header
function updateHeaderAvatar(url) {
  const avatar = $('userDot');
  if (!avatar) return;

  avatar.replaceChildren();

  if (url) {
    const img = document.createElement('img');
    img.src = url;
    img.alt = 'Profile picture';

    img.onerror = () => {
      img.remove();
      avatar.textContent = (me || 'U').charAt(0).toUpperCase();
    };

    avatar.append(img);
  } else {
    avatar.textContent = 'U';
  }
}

// Create a group member avatar
function createMemberAvatar(userId, displayName) {
  const profile = profileByUser[userId];
  const url = profile?.avatar_url;
  const initial = (displayName || 'M').charAt(0).toUpperCase();

  const avatar = el('div', url ? null : initial, 'avatar');

  if (url) {
    const img = document.createElement('img');

    img.src = url;
    img.alt = `${displayName} profile picture`;
    img.loading = 'lazy';

    img.onerror = () => {
      img.remove();
      avatar.textContent = initial;
    };

    avatar.append(img);
  }

  return avatar;
}

// Load current user's profile
async function loadMyProfile() {
  const profile = ok(
    await db.from('profiles')
      .select('avatar_url')
      .eq('user_id', me)
      .maybeSingle()
  );

  profileByUser[me] = profile || {};
  updateHeaderAvatar(profile?.avatar_url);
}

// Upload or replace profile picture
async function uploadAvatar(file) {
  const image = await prepareAvatarImage(file);

  const extension = {
    'image/jpeg': 'jpg',
    'image/png': 'png',
    'image/webp': 'webp'
  }[image.type];

  const path = `${me}/profile.${extension}`;

  // Upload to Supabase Storage
  ok(await db.storage
    .from('avatars')
    .upload(path, image, {
      upsert: true,
      contentType: image.type,
      cacheControl: '3600'
    })
  );

  // Generate public URL
  const { data } = db.storage
    .from('avatars')
    .getPublicUrl(path);

  const avatarUrl = data.publicUrl + '?v=' + Date.now();

  // Save URL in profiles table
  ok(await db.from('profiles').upsert({
    user_id: me,
    avatar_url: avatarUrl,
    updated_at: new Date().toISOString()
  }));

  // Update local cache
  profileByUser[me] = {
    avatar_url: avatarUrl
  };

  // Update header immediately
  updateHeaderAvatar(avatarUrl);

  // Refresh group member avatars
  if (gid) {
    await loadGroup();
  }

  msg('Profile picture updated successfully!');
}

// ----------------------------------------
// GENERAL APP FUNCTIONS
// ----------------------------------------

const onSubmit = (id, fn) => $(id).onsubmit = e => {
  e.preventDefault();

  run(
    e.target.querySelector('button:not([type="button"])'),
    fn
  );
};

const show = view => {
  ['auth', 'reset', 'app'].forEach(v => {
    $(v).hidden = v !== view;
  });

  $('logoutBtn').hidden = view === 'auth';
  $('userDot').hidden = view !== 'app';

  const activeGroup = view === 'app' && !!gid;

  $('topGroupPill').hidden = !activeGroup;
  $('bottomNav').hidden = !activeGroup;
  $('fab').hidden = !activeGroup;
  $('codeFab').hidden = !activeGroup;

  $('loading').hidden = true;
};

const checkPassword = p => {
  if (p.length < 8 || !/[a-z]/i.test(p) || !/\d/.test(p)) {
    throw Error('Use 8+ characters with a letter and a number.');
  }
};

const redirect = location.origin + location.pathname;

const name = id =>
  members.find(m => m.user_id === id)?.name || 'Member';

const shortName = id => id === me ? 'You' : name(id);

// ----------------------------------------
// AUTHENTICATION
// ----------------------------------------

function route(session) {
  if (recovering && session) {
    return show('reset');
  }

  if (!session) {
    me = gid = null;

    groups = [];
    members = [];
    items = [];
    profileByUser = {};

    updateHeaderAvatar(null);

    [
      'log',
      'groupsGrid',
      'groupChips',
      'memberStrip',
      'suggest'
    ].forEach(i => $(i).replaceChildren());

    ['expDlg', 'codeDlg', 'logoutDlg'].forEach(d => {
      $(d).close();
    });

    return show('auth');
  }

  if (me === session.user.id) return;

  me = session.user.id;
  profileByUser = {};

  updateHeaderAvatar(null);
  show('app');

  run(null, async () => {
    await loadMyProfile();
    await loadGroups();
  });
}

// ----------------------------------------
// GROUPS
// ----------------------------------------

async function loadGroups(pick) {
  groups = ok(
    await db.from('groups')
      .select('*')
      .order('created_at')
  );

  gid = pick || localStorage.getItem('group');

  if (gid && !groups.some(g => g.id === gid)) {
    gid = null;
  }

  if (!gid) {
    renderGroupsHub();
  } else {
    await loadGroup();
  }
}

function renderGroupsHub() {
  gid = null;

  localStorage.removeItem('group');

  show('app');

  $('topGroupPill').hidden = true;
  $('bottomNav').hidden = true;
  $('fab').hidden = true;
  $('codeFab').hidden = true;

  $('viewGroupsHub').hidden = false;
  $('viewActiveGroup').hidden = true;

  $('groupsListEmpty').hidden = groups.length > 0;

  $('groupsGrid').replaceChildren(
    ...groups.map(g => {
      const card = el('div', null, 'group-card');
      const top = el('div');

      top.append(
        el('h3', g.name),
        el('p', `Invite code: ${g.code}`, 'mute')
      );

      card.append(
        top,
        el('span', 'Open group →', 'group-card-badge')
      );

      card.onclick = () => {
        gid = g.id;
        run(null, loadGroup);
      };

      return card;
    })
  );
}

async function loadGroup() {
  const seq = ++loadSeq;
  const group = gid;

  if (!group) {
    return renderGroupsHub();
  }

  localStorage.setItem('group', group);

  const curGroup = groups.find(g => g.id === group);

  if (curGroup) {
    $('activeGroupName').textContent = curGroup.name;
    $('codeFabText').textContent = curGroup.code;
    $('codeModalValue').textContent = curGroup.code;
  }

  $('groupChips').replaceChildren(
    ...groups.map(g => {
      const btn = el(
        'button',
        g.name.charAt(0).toUpperCase(),
        'g-tile' + (g.id === group ? ' active' : '')
      );

      btn.type = 'button';
      btn.title = g.name;

      btn.onclick = () => {
        if (g.id !== gid) {
          gid = g.id;
          run(null, loadGroup);
        }
      };

      return btn;
    })
  );

  // Load group members
  const people = ok(
    await db.from('members')
      .select('user_id,name')
      .eq('group_id', group)
      .order('created_at')
  );

  // Load profile pictures for group members
  const userIds = people.map(p => p.user_id);

  if (userIds.length) {
    const profiles = ok(
      await db.from('profiles')
        .select('user_id,avatar_url')
        .in('user_id', userIds)
    );

    profiles.forEach(profile => {
      profileByUser[profile.user_id] = profile;
    });
  }

  // Load expenses
  const rows = [];

  for (let i = 0; ; i += 1000) {
    const page = ok(
      await db.from('expenses')
        .select('*')
        .eq('group_id', group)
        .is('deleted_at', null)
        .order('spent_on', { ascending: false })
        .order('created_at', { ascending: false })
        .order('id')
        .range(i, i + 999)
    );

    rows.push(...page);

    if (page.length < 1000) break;
  }

  if (seq !== loadSeq || group !== gid) return;

  members = people;
  items = rows;

  $('viewGroupsHub').hidden = true;
  $('viewActiveGroup').hidden = false;

  $('topGroupPill').hidden = false;
  $('bottomNav').hidden = false;
  $('fab').hidden = false;
  $('codeFab').hidden = false;

  render();
}

// ----------------------------------------
// BALANCES AND SETTLEMENTS
// ----------------------------------------

function balances() {
  const b = Object.fromEntries(
    members.map(m => [m.user_id, 0])
  );

  for (const x of items) {
    b[x.paid_by] += x.amount;

    for (const [u, c] of Object.entries(x.shares)) {
      b[u] -= c;
    }
  }

  return b;
}

const status = c =>
  c > 0
    ? 'Gets back ' + money(c)
    : c < 0
      ? 'You owe ' + money(-c)
      : 'Current total · Settled';

function buildPlan(b) {
  const owe = [];
  const due = [];
  const plan = [];

  for (const [u, c] of Object.entries(b)) {
    if (c < 0) owe.push([u, -c]);
    if (c > 0) due.push([u, c]);
  }

  while (owe.length && due.length) {
    const from = owe[0];
    const to = due[0];
    const amount = Math.min(from[1], to[1]);

    plan.push({
      from: from[0],
      to: to[0],
      amount
    });

    from[1] -= amount;
    to[1] -= amount;

    if (!from[1]) owe.shift();
    if (!to[1]) due.shift();
  }

  return plan;
}

// ----------------------------------------
// RENDER GROUP
// ----------------------------------------

function render() {
  const b = balances();

  const totalExp = items
    .filter(x => x.kind === 'expense')
    .reduce((s, x) => s + x.amount, 0);

  $('total').textContent = money(totalExp);

  const myBal = b[me] || 0;

  $('mine').textContent = status(myBal);
  $('mine').className = 'hero-sub';

  // Render members with their profile pictures
  $('memberStrip').replaceChildren(
    ...members.map(m => {
      const bal = b[m.user_id] || 0;
      const chip = el('div', null, 'member-chip');

      chip.append(
        createMemberAvatar(m.user_id, m.name),
        el('span', shortName(m.user_id), 'm-name'),
        el(
          'span',
          (bal >= 0 ? '+' : '-') +
            shortMoney(Math.abs(bal)).replace('NPR ', ''),
          'm-bal'
        )
      );

      return chip;
    })
  );

  const plan = buildPlan(b);

  $('quickSettleWrap').hidden = !plan.length;

  $('suggest').replaceChildren(
    ...plan.map(p => {
      const li = el('li');

      const btn = el('button', 'Settle', 'mini-settle');
      btn.type = 'button';

      btn.onclick = () => {
        openEntry(null, {
          kind: 'settlement',
          paid_by: p.from,
          amount: p.amount,
          shares: { [p.to]: p.amount }
        });
      };

      li.append(
        el(
          'span',
          `${shortName(p.from)} → ${shortName(p.to)} ${shortMoney(p.amount)}`
        ),
        btn
      );

      return li;
    })
  );

  $('qaSettle').onclick = () => {
    const myPlan = plan.find(p => p.from === me) || plan[0];

    if (myPlan) {
      openEntry(null, {
        kind: 'settlement',
        paid_by: myPlan.from,
        amount: myPlan.amount,
        shares: { [myPlan.to]: myPlan.amount }
      });
    } else {
      msg('Everyone is already settled up.');
    }
  };

  renderLog();
}

// ----------------------------------------
// CLEARED TRANSACTIONS
// ----------------------------------------

const stateKey = () => `evenly_clear_state_${gid}`;

function loadClearState() {
  try {
    const raw = JSON.parse(
      localStorage.getItem(stateKey()) || '{}'
    );

    return {
      checked: new Set(raw.checked || []),
      unchecked: new Set(raw.unchecked || [])
    };
  } catch {
    return {
      checked: new Set(),
      unchecked: new Set()
    };
  }
}

function saveClearState(st) {
  localStorage.setItem(
    stateKey(),
    JSON.stringify({
      checked: [...st.checked],
      unchecked: [...st.unchecked]
    })
  );
}

function getAutoClearedIds(list) {
  const settlements = list.filter(x => x.kind === 'settlement');

  if (!settlements.length) return new Set();

  const latestSettleTime = Math.max(
    ...settlements.map(s => new Date(s.created_at).getTime())
  );

  const auto = new Set();

  for (const x of list) {
    if (
      x.kind !== 'settlement' &&
      new Date(x.created_at).getTime() <= latestSettleTime
    ) {
      auto.add(x.id);
    }
  }

  return auto;
}

// ----------------------------------------
// TRANSACTION HISTORY
// ----------------------------------------

function renderLog() {
  const q = $('search').value.trim().toLowerCase();
  const st = loadClearState();
  const autoIds = getAutoClearedIds(items);

  const list = items.filter(x =>
    (!activeFilter || x.kind === activeFilter) &&
    [
      name(x.paid_by),
      x.description,
      x.spent_on,
      ...Object.keys(x.shares).map(name)
    ].join(' ').toLowerCase().includes(q)
  );

  $('log').replaceChildren(
    ...list.map(x => {
      const isAuto = autoIds.has(x.id);

      const isCleared = st.unchecked.has(x.id)
        ? false
        : (st.checked.has(x.id) || isAuto);

      const li = el(
        'li',
        null,
        'tx-item' +
          (isCleared ? ' cleared' : '') +
          (isAuto ? ' auto-cleared' : '')
      );

      const head = el('div', null, 'tx-head');

      const check = el('input');
      check.type = 'checkbox';
      check.className = 'tx-check';
      check.checked = isCleared;

      check.title = isAuto
        ? 'Auto-cancelled by settlement (click to toggle)'
        : 'Mark as cleared';

      check.onclick = e => {
        e.stopPropagation();

        if (check.checked) {
          st.checked.add(x.id);
          st.unchecked.delete(x.id);
        } else {
          st.checked.delete(x.id);
          st.unchecked.add(x.id);
        }

        saveClearState(st);
        li.classList.toggle('cleared', check.checked);
      };

      const shareIds = Object.keys(x.shares);

      const badge = el(
        'div',
        x.kind === 'settlement'
          ? '⇄'
          : name(x.paid_by).charAt(0).toUpperCase(),
        'tx-badge'
      );

      const title = x.kind === 'settlement'
        ? `${shortName(x.paid_by)} paid ${shortName(shareIds[0])}`
        : (
            x.description ||
            (shareIds.length === 1
              ? `For ${name(shareIds[0])}`
              : 'Group expense')
          );

      const sub = x.kind === 'settlement'
        ? 'Settlement'
        : `Paid by ${shortName(x.paid_by)} · ${
            shareIds.length === 1
              ? 'Only ' + shortName(shareIds[0])
              : 'Split ' + shareIds.length
          }`;

      const info = el('div');

      info.append(
        el('div', title, 'tx-title'),
        el(
          'div',
          sub + (isAuto ? ' · Settled' : ''),
          'tx-sub'
        )
      );

      const leftWrap = el('div', null, 'tx-left-wrap');
      leftWrap.append(check, badge, info);

      const right = el('div', null, 'tx-right');

      right.append(
        el(
          'div',
          shortMoney(x.amount),
          'tx-amt' + (x.kind === 'settlement' ? ' is-settle' : '')
        ),
        el(
          'div',
          x.spent_on === today() ? 'Today' : x.spent_on,
          'tx-date'
        )
      );

      head.append(leftWrap, right);

      const details = el('div', null, 'tx-details');
      details.hidden = true;

      details.append(
        el('div', `Exact amount: ${money(x.amount)}`),
        el(
          'div',
          `Shares: ${Object.entries(x.shares)
            .map(([u, c]) => `${name(u)} (${money(c)})`)
            .join(', ')}`
        )
      );

      const actions = el('div', null, 'tx-actions');

      const edit = el('button', 'Edit');
      edit.type = 'button';

      edit.onclick = e => {
        e.stopPropagation();
        openEntry(x);
      };

      const del = el('button', 'Delete', 'del');
      del.type = 'button';

      del.onclick = e => {
        e.stopPropagation();

        if (confirm('Delete this entry?')) {
          run(del, async () => {
            ok(await db.rpc('delete_expense', {
              p_id: x.id,
              p_version: x.version
            }));

            await loadGroup();
          });
        }
      };

      actions.append(edit, del);
      details.append(actions);

      head.onclick = () => {
        details.hidden = !details.hidden;
      };

      li.append(head, details);

      return li;
    })
  );

  if (!list.length) {
    $('log').append(
      el(
        'li',
        items.length
          ? 'No matching entries.'
          : 'No transactions yet. Tap Add to start.',
        'mute'
      )
    );
  }
}

// ----------------------------------------
// EXPENSE FORM
// ----------------------------------------

function setSplitMode(mode, preselected) {
  splitMode = mode;

  const settle = $('kind').value === 'settlement';

  $('splitModeWrap').hidden = settle;

  $('modeEqual').classList.toggle('active', mode === 'equal');
  $('modeSingle').classList.toggle('active', mode === 'single');

  drawParts(preselected);
}

function drawParts(selected) {
  const settle = $('kind').value === 'settlement';
  const isSingle = settle || splitMode === 'single';

  $('partsLabel').textContent = settle
    ? 'Paid to'
    : (isSingle
        ? 'Who was this expense for?'
        : 'Split equally between');

  const sel = selected || (
    isSingle
      ? []
      : members.map(m => m.user_id)
  );

  $('parts').replaceChildren(
    ...members.map(m => {
      const label = el('label');
      const input = el('input');

      input.type = isSingle ? 'radio' : 'checkbox';
      input.name = 'part';
      input.value = m.user_id;
      input.checked = sel.includes(m.user_id);

      label.append(
        input,
        m.name + (m.user_id === me ? ' (You)' : '')
      );

      return label;
    })
  );
}

function openEntry(entry, preset) {
  editing = entry;
  requestId = crypto.randomUUID();

  const x = entry || preset || {};

  $('expTitle').textContent = entry ? 'Edit entry' : 'Add expense';
  $('kind').value = x.kind || 'expense';

  $('amount').value = x.amount
    ? (x.amount / 100).toFixed(2)
    : '';

  $('desc').value = x.description || '';

  $('payer').replaceChildren(
    ...members.map(m =>
      new Option(
        m.name + (m.user_id === me ? ' (You)' : ''),
        m.user_id
      )
    )
  );

  $('payer').value = x.paid_by || me;
  $('date').value = x.spent_on || today();

  const shareKeys = x.shares
    ? Object.keys(x.shares)
    : null;

  const detectedMode = (
    shareKeys &&
    shareKeys.length === 1 &&
    $('kind').value === 'expense'
  )
    ? 'single'
    : 'equal';

  setSplitMode(
    detectedMode,
    shareKeys || members.map(m => m.user_id)
  );

  $('experr').textContent = '';
  $('expDlg').showModal();
}

async function saveEntry() {
  const raw = $('amount').value.trim();

  const amount = /^\d{1,9}(\.\d{1,2})?$/.test(raw)
    ? Math.round(Number(raw) * 100)
    : 0;

  if (!amount) {
    throw Error('Enter an amount above 0 with at most 2 decimals.');
  }

  const ids = [
    ...document.querySelectorAll('#parts input:checked')
  ].map(i => i.value).sort();

  if (!ids.length) {
    throw Error('Select at least one person.');
  }

  if (
    $('kind').value === 'settlement' &&
    ids[0] === $('payer').value
  ) {
    throw Error('Payer and recipient must differ.');
  }

  const base = Math.floor(amount / ids.length);
  const extra = amount % ids.length;

  ok(await db.rpc('save_expense', {
    p_group: gid,
    p_id: editing?.id ?? null,
    p_version: editing?.version ?? null,
    p_request: requestId,
    p_kind: $('kind').value,
    p_description: $('desc').value.trim(),
    p_amount: amount,
    p_paid_by: $('payer').value,
    p_shares: Object.fromEntries(
      ids.map((id, i) => [
        id,
        base + (i < extra ? 1 : 0)
      ])
    ),
    p_date: $('date').value
  }));

  $('expDlg').close();
  await loadGroup();
}

// ----------------------------------------
// INVITATION CODE
// ----------------------------------------

function openCodeModal() {
  const curGroup = groups.find(g => g.id === gid);
  if (!curGroup) return;

  $('codeModalValue').textContent = curGroup.code;
  $('codeDlg').showModal();
}

async function copyCode() {
  const curGroup = groups.find(g => g.id === gid);
  if (!curGroup) return;

  await navigator.clipboard.writeText(curGroup.code);

  msg('Invite code copied: ' + curGroup.code);
}

// ----------------------------------------
// INITIALIZATION
// ----------------------------------------

function init() {
  $('themeToggle').onclick = () => {
    const next =
      document.documentElement.dataset.theme === 'dark'
        ? 'light'
        : 'dark';

    document.documentElement.dataset.theme = next;
    localStorage.setItem('theme', next);
  };

  if (
    !window.supabase ||
    SUPABASE_URL.startsWith('YOUR_')
  ) {
    $('loading').hidden = true;
    return msg('Could not load Supabase. Check your connection.');
  }

  db = window.supabase.createClient(
    SUPABASE_URL,
    SUPABASE_ANON_KEY,
    {
      auth: {
        persistSession: true,
        autoRefreshToken: true,
        detectSessionInUrl: true,
        storage: window.localStorage,
        storageKey: 'badfad-auth-session'
      }
    }
  );

  // Profile picture controls
  $('userDot').onclick = () => {
    $('avatarInput').click();
  };

  $('avatarInput').onchange = async event => {
    const file = event.target.files?.[0];

    if (!file) return;

    await run($('userDot'), async () => {
      await uploadAvatar(file);
    });

    event.target.value = '';
  };

  if (hash.get('error_description')) {
    msg(hash.get('error_description'));
  }

  // Authentication
  onSubmit('auth', async () => {
    ok(await db.auth.signInWithPassword({
      email: $('email').value.trim(),
      password: $('password').value
    }));

    $('password').value = '';
  });

  $('signup').onclick = e => run(e.target, async () => {
    if (!$('email').reportValidity()) return;

    checkPassword($('password').value);

    const data = ok(await db.auth.signUp({
      email: $('email').value.trim(),
      password: $('password').value,
      options: {
        emailRedirectTo: redirect
      }
    }));

    if (!data.session) {
      msg('Check your email to confirm your account.');
    }
  });

  $('forgot').onclick = e => run(e.target, async () => {
    if (!$('email').reportValidity()) return;

    ok(await db.auth.resetPasswordForEmail(
      $('email').value.trim(),
      { redirectTo: redirect }
    ));

    msg('If that account exists, a reset link has been emailed.');
  });

  onSubmit('reset', async () => {
    const p = $('newpass').value;

    checkPassword(p);

    if (p !== $('newpass2').value) {
      throw Error('Passwords do not match.');
    }

    ok(await db.auth.updateUser({ password: p }));

    recovering = false;
    sessionStorage.removeItem('recovery');

    $('reset').reset();

    route(ok(await db.auth.getSession()).session);

    msg('Password updated.');
  });

  // Logout confirmation modal
  $('logoutBtn').onclick = () => $('logoutDlg').showModal();
  $('closeLogoutDlg').onclick = () => $('logoutDlg').close();
  $('cancelLogout').onclick = () => $('logoutDlg').close();

  $('confirmLogout').onclick = e => run(e.target, async () => {
    $('logoutDlg').close();

    recovering = false;
    sessionStorage.removeItem('recovery');

    ok(await db.auth.signOut());
  });

  // Code modal
  $('codeFab').onclick = openCodeModal;
  $('qaCopy').onclick = openCodeModal;

  $('closeCodeDlg').onclick = () => $('codeDlg').close();
  $('modalDoneBtn').onclick = () => $('codeDlg').close();

  $('modalCopyBtn').onclick = e => run(e.target, async () => {
    await copyCode();
    $('codeDlg').close();
  });

  // Group creation and joining
  $('hubOpenCreate').onclick = () => {
    $('groupActionsPanel').hidden = false;
    $('gname').focus();
  };

  $('hubOpenJoin').onclick = () => {
    $('groupActionsPanel').hidden = false;
    $('code').focus();
  };

  document.querySelectorAll('.cancel-panel').forEach(btn => {
    btn.onclick = () => {
      $('groupActionsPanel').hidden = true;
    };
  });

  onSubmit('createForm', async () => {
    const id = ok(await db.rpc('create_group', {
      p_name: $('gname').value.trim(),
      p_display: $('dname').value.trim()
    }));

    $('createForm').reset();
    $('groupActionsPanel').hidden = true;

    await loadGroups(id);
  });

  onSubmit('joinForm', async () => {
    const id = ok(await db.rpc('join_group', {
      p_code: $('code').value.trim(),
      p_display: $('jname').value.trim()
    }));

    $('joinForm').reset();
    $('groupActionsPanel').hidden = true;

    await loadGroups(id);
  });

  onSubmit('expForm', saveEntry);

  // Navigation
  $('brandHome').onclick = () => {
    if (me) renderGroupsHub();
  };

  $('backToGroups').onclick = renderGroupsHub;

  $('toggleSearch').onclick = () => {
    $('searchWrap').hidden = !$('searchWrap').hidden;

    if (!$('searchWrap').hidden) {
      $('search').focus();
    }
  };

  $('qaMembers').onclick = () => {
    $('membersSection').scrollIntoView({ behavior: 'smooth' });
  };

  $('qaAdd').onclick = () => openEntry();
  $('fab').onclick = () => openEntry();

  $('cancel').onclick = () => $('expDlg').close();

  // Expense form controls
  $('kind').onchange = () => {
    setSplitMode(
      $('kind').value === 'expense'
        ? 'equal'
        : 'single'
    );
  };

  $('modeEqual').onclick = () => {
    setSplitMode(
      'equal',
      members.map(m => m.user_id)
    );
  };

  $('modeSingle').onclick = () => {
    const other = members.find(
      m => m.user_id !== $('payer').value
    )?.user_id;

    setSplitMode(
      'single',
      other ? [other] : []
    );
  };

  $('search').oninput = renderLog;

  document.querySelectorAll('.chip').forEach(btn => {
    btn.onclick = () => {
      document.querySelectorAll('.chip').forEach(c => {
        c.classList.remove('active');
      });

      btn.classList.add('active');
      activeFilter = btn.dataset.filter;

      renderLog();
    };
  });

  document.querySelectorAll('.nav-btn').forEach(btn => {
    btn.onclick = () => {
      const target = btn.dataset.nav;

      if (target === 'groups') {
        return renderGroupsHub();
      }

      if (target === 'members') {
        $('membersSection').scrollIntoView({ behavior: 'smooth' });
      }

      if (target === 'settle') {
        $('qaSettle').click();
      }

      if (target === 'home') {
        window.scrollTo({ top: 0, behavior: 'smooth' });
      }

      document.querySelectorAll('.nav-btn').forEach(b => {
        b.classList.toggle('active', b === btn);
      });
    };
  });

  // Refresh group when returning to the app
  window.addEventListener('focus', () => {
    if (
      me &&
      gid &&
      !['expDlg', 'codeDlg', 'logoutDlg'].some(d => $(d).open)
    ) {
      run(null, loadGroup);
    }
  });

  // Supabase authentication state
  db.auth.onAuthStateChange((event, session) => {
    if (event === 'PASSWORD_RECOVERY') {
      recovering = true;
      sessionStorage.setItem('recovery', '1');
    }

    setTimeout(() => route(session));
  });
}

init();

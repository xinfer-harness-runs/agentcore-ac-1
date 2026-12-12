(function () {
  'use strict';

  const tableId = window.location.pathname.split('/').pop();
  const provider = window.__EMAIL_PROVIDER__ === true;
  const siteKey = window.__TURNSTILE_SITE_KEY__ || '';
  let turnstileToken = '';
  let widgetId = null;
  let current = null;
  let myUserId = '';
  try { myUserId = localStorage.getItem('guandan.user') || ''; } catch (_) { /* ignore */ }

  function token() {
    try {
      return localStorage.getItem('guandan.token') || '';
    } catch (_) {
      return '';
    }
  }

  function authHeaders() {
    return { authorization: `Bearer ${token()}`, 'content-type': 'application/json' };
  }

  function showError(text) {
    const element = document.querySelector('.form-error');
    if (!element) return;
    element.textContent = text;
    element.hidden = !text;
  }

  function seatToken() {
    try {
      return localStorage.getItem(`guandan.seat.${tableId}`) || (current && current.seatToken) || '';
    } catch (_) {
      return (current && current.seatToken) || '';
    }
  }

  function rememberSeat(tokenValue) {
    if (!tokenValue) return;
    try { localStorage.setItem(`guandan.seat.${tableId}`, tokenValue); } catch (_) { /* ignore */ }
  }

  function goToTable(tokenValue) {
    const seat = tokenValue || seatToken();
    if (seat) window.location.href = `/play/${tableId}?token=${encodeURIComponent(seat)}`;
  }

  function seatName(seat) {
    if (seat.kind === 'open') return { en: 'empty', zh: '空位' };
    if (seat.kind === 'bot') return { en: 'bot', zh: '机器人' };
    if (seat.kind === 'model') return { en: 'AI player', zh: 'AI 玩家' };
    return null;
  }

  function render() {
    if (!current) return;
    const items = document.querySelectorAll('.seats li');
    current.seats.forEach((seat, index) => {
      const element = items[index] && items[index].querySelector('.seat-name');
      if (!element) return;
      const translated = seatName(seat);
      element.textContent = '';
      if (translated) {
        const en = document.createElement('span');
        en.className = 'en';
        en.textContent = translated.en;
        const zh = document.createElement('span');
        zh.className = 'zh';
        zh.textContent = translated.zh;
        element.append(en, zh);
      } else {
        element.textContent = seat.name;
      }
    });
    if (current.seatToken) rememberSeat(current.seatToken);
    const waiting = current.status === 'waiting';
    const creator = waiting && current.creatorId === myUserId;
    const controls = document.getElementById('creator-controls');
    const joinArea = document.getElementById('join-area');
    if (controls) controls.hidden = !creator;
    if (joinArea) joinArea.hidden = !(waiting && current.seat === null && !creator);
    if (current.status !== 'waiting' && current.seatToken) goToTable(current.seatToken);
  }

  async function refresh() {
    try {
      const response = await fetch(`/api/tables/${tableId}`, { headers: authHeaders() });
      if (response.status === 401) {
        window.location.href = '/signin';
        return;
      }
      if (!response.ok) {
        showError(response.status === 403 ? 'You are not invited to this table.' : 'This table is not available.');
        return;
      }
      current = await response.json();
      if (!myUserId) {
        const me = await fetch('/api/me', { headers: authHeaders() });
        if (me.ok) myUserId = (await me.json()).userId;
        try { localStorage.setItem('guandan.user', myUserId); } catch (_) { /* ignore */ }
      }
      render();
    } catch (_) {
      // The next poll retries.
    }
  }

  async function post(path, body) {
    try {
      const response = await fetch(path, {
        method: 'POST',
        headers: authHeaders(),
        body: JSON.stringify(body || {}),
      });
      let data = {};
      try { data = await response.json(); } catch (_) { /* no body */ }
      return { status: response.status, data };
    } catch (_) {
      return { status: 0, data: {} };
    }
  }

  function errorText(status) {
    const t = (en, zh) => (document.documentElement.lang === 'zh-CN' ? zh : en);
    if (status === 403) return t('Only the creator can do that.', '只有创建者可以操作。');
    if (status === 404) return t('No account has that email.', '该邮箱没有对应账号。');
    if (status === 409) return t('That seat is already taken.', '该座位已有人。');
    if (status === 429) return t('You have sent too many invitations. Try again later.', '邀请发送过多，请稍后再试。');
    return t('Something went wrong. Please try again.', '出错了，请重试。');
  }

  if (provider && siteKey) {
    const box = document.querySelector('[data-invite-turnstile]');
    if (box) box.hidden = false;
    window.__guandanInviteTurnstile = function () {
      if (!box || !window.turnstile) return;
      widgetId = window.turnstile.render(box, {
        sitekey: siteKey,
        callback: (value) => { turnstileToken = value; },
        'expired-callback': () => { turnstileToken = ''; },
      });
    };
    const script = document.createElement('script');
    script.src = 'https://challenges.cloudflare.com/turnstile/v0/api.js?onload=__guandanInviteTurnstile&render=explicit';
    script.async = true;
    script.defer = true;
    document.head.appendChild(script);
  }

  document.getElementById('join')?.addEventListener('click', async () => {
    const result = await post(`/api/tables/${tableId}/join`);
    if (result.status !== 200) {
      showError(errorText(result.status));
      return;
    }
    rememberSeat(result.data.seatToken);
    await refresh();
  });

  document.getElementById('invite')?.addEventListener('click', async () => {
    const input = document.getElementById('invite-email');
    const email = input && 'value' in input ? String(input.value).trim() : '';
    const body = { email };
    if (provider && siteKey) body.turnstileToken = turnstileToken;
    const result = await post(`/api/tables/${tableId}/invite`, body);
    if (result.status !== 200) {
      showError(errorText(result.status));
      return;
    }
    if (input) input.value = '';
    showError('');
    if (window.turnstile && widgetId !== null) {
      window.turnstile.reset(widgetId);
      turnstileToken = '';
    }
  });

  async function fillSeat(kind) {
    if (!current) return;
    const seat = current.seats.findIndex((entry) => entry.kind === 'open');
    if (seat < 0) {
      showError('The table is full.');
      return;
    }
    const result = await post(`/api/tables/${tableId}/seats/${seat}/ai`, { kind });
    if (result.status !== 200) {
      showError(errorText(result.status));
      return;
    }
    await refresh();
  }

  document.getElementById('add-bot')?.addEventListener('click', () => { void fillSeat('bot'); });
  document.getElementById('add-ai')?.addEventListener('click', () => { void fillSeat('model'); });

  document.getElementById('start-match')?.addEventListener('click', async () => {
    const result = await post(`/api/tables/${tableId}/start`);
    if (result.status !== 200) {
      showError(result.status === 409 ? 'All four seats must be filled.' : errorText(result.status));
      return;
    }
    goToTable(seatToken());
  });

  window.addEventListener('guandan:language', () => render());
  void refresh();
  window.setInterval(() => { void refresh(); }, 2000);
})();
(function () {
  'use strict';

  function token() {
    try { return localStorage.getItem('guandan.token') || ''; } catch (_) { return ''; }
  }

  function authHeaders() {
    const value = token();
    return value ? { authorization: `Bearer ${value}` } : {};
  }

  function setBuildLabel() {
    const label = window.__BUILD_LABEL__ || '';
    document.querySelectorAll('[data-build-label]').forEach((element) => {
      element.textContent = label;
    });
  }
  document.addEventListener('DOMContentLoaded', setBuildLabel);

  const guestStart = document.getElementById('start-table');
  if (guestStart) {
    guestStart.addEventListener('click', async () => {
      const input = document.getElementById('display-name');
      const displayName = input && 'value' in input ? String(input.value) : '';
      guestStart.disabled = true;
      try {
        const response = await fetch('/api/quick-table', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ displayName }),
        });
        if (!response.ok) throw new Error('could not start');
        const body = await response.json();
        window.location.href = `/play/${body.tableId}?token=${encodeURIComponent(body.seatToken)}`;
      } catch (_) {
        guestStart.disabled = false;
      }
    });
  }

  const userStart = document.getElementById('start-table-user');
  if (userStart) {
    userStart.addEventListener('click', async () => {
      userStart.disabled = true;
      try {
        const response = await fetch('/api/quick-table', {
          method: 'POST',
          headers: { 'content-type': 'application/json', ...authHeaders() },
          body: JSON.stringify({}),
        });
        if (!response.ok) throw new Error('could not start');
        const body = await response.json();
        window.location.href = `/play/${body.tableId}?token=${encodeURIComponent(body.seatToken)}`;
      } catch (_) {
        userStart.disabled = false;
      }
    });
  }

  const createPrivate = document.getElementById('create-private');
  if (createPrivate) {
    createPrivate.addEventListener('click', async () => {
      createPrivate.disabled = true;
      try {
        const response = await fetch('/api/tables', {
          method: 'POST',
          headers: { 'content-type': 'application/json', ...authHeaders() },
          body: JSON.stringify({ private: true }),
        });
        if (response.status === 401) {
          window.location.href = '/signin';
          return;
        }
        if (!response.ok) throw new Error('could not create');
        const body = await response.json();
        try { localStorage.setItem(`guandan.seat.${body.tableId}`, body.seatToken); } catch (_) { /* ignore */ }
        window.location.href = `/tables/${body.tableId}`;
      } catch (_) {
        createPrivate.disabled = false;
      }
    });
  }

  const signOut = document.getElementById('sign-out');
  if (signOut) {
    signOut.addEventListener('click', () => {
      try {
        localStorage.removeItem('guandan.token');
        localStorage.removeItem('guandan.user');
      } catch (_) { /* ignore */ }
      window.location.reload();
    });
  }

  async function refreshInvitations() {
    const section = document.getElementById('invitations-section');
    const list = document.getElementById('invitations');
    const empty = document.getElementById('no-invitations');
    if (!section || !list || !empty) return;
    try {
      const response = await fetch('/api/invitations', { headers: authHeaders() });
      if (response.status === 401) return;
      if (!response.ok) return;
      const invitations = await response.json();
      list.textContent = '';
      empty.hidden = invitations.length > 0;
      for (const invitation of invitations) {
        const item = document.createElement('li');
        const link = document.createElement('a');
        link.href = `/tables/${invitation.tableId}`;
        link.textContent = invitation.creatorName;
        item.appendChild(link);
        list.appendChild(item);
      }
    } catch (_) { /* retry on the next poll */ }
  }

  async function refreshAccount() {
    const guest = document.getElementById('guest-controls');
    const user = document.getElementById('user-controls');
    const section = document.getElementById('invitations-section');
    if (!guest || !user) return;
    let me = null;
    if (token()) {
      try {
        const response = await fetch('/api/me', { headers: authHeaders() });
        if (response.ok) me = await response.json();
        else if (response.status === 401) {
          localStorage.removeItem('guandan.token');
          localStorage.removeItem('guandan.user');
        }
      } catch (_) { /* signed out */ }
    }
    if (me) {
      guest.hidden = true;
      user.hidden = false;
      const welcome = document.getElementById('welcome');
      if (welcome) welcome.textContent = me.displayName;
      if (section) {
        section.hidden = false;
        await refreshInvitations();
        window.setInterval(() => { void refreshInvitations(); }, 5000);
      }
    } else {
      guest.hidden = false;
      user.hidden = true;
      if (section) section.hidden = true;
    }
  }

  window.addEventListener('guandan:language', () => {
    const welcome = document.getElementById('welcome');
    if (welcome && welcome.textContent) void refreshAccount();
  });
  void refreshAccount();
})();
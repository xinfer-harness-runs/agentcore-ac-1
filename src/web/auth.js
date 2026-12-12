(function () {
  'use strict';

  const page = document.body.getAttribute('data-auth-page');
  const provider = window.__EMAIL_PROVIDER__ === true;
  const siteKey = window.__TURNSTILE_SITE_KEY__ || '';
  let turnstileToken = '';
  let widgetId = null;

  function error(text) {
    const element = document.querySelector('.form-error');
    if (!element) return;
    element.textContent = text;
    element.hidden = !text;
  }

  function step(name) {
    document.querySelectorAll('[data-step]').forEach((element) => {
      element.hidden = element.getAttribute('data-step') !== name;
    });
    error('');
  }

  function field(id) {
    const element = document.getElementById(id);
    return element && 'value' in element ? String(element.value).trim() : '';
  }

  async function call(path, body) {
    const response = await fetch(path, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    let data = {};
    try { data = await response.json(); } catch (_) { /* no body */ }
    return { status: response.status, data };
  }

  function messageFor(status, data) {
    const t = (en, zh) => (document.documentElement.lang === 'zh-CN' ? zh : en);
    if (status === 401) return t('Email or password is wrong.', '邮箱或密码错误。');
    if (status === 403 && data && data.error === 'account is not confirmed') return t('Please confirm your email first.', '请先确认邮箱。');
    if (status === 403) return t('The human check did not pass.', '人机验证未通过。');
    if (status === 409) return t('That email is already registered.', '该邮箱已注册。');
    if (status === 400 && data && data.error && /password/.test(data.error)) return t('Use at least 8 characters for the password.', '密码至少需要8个字符。');
    if (status === 400) return t('The code is wrong or has expired.', '验证码错误或已过期。');
    if (status === 429) return t('Too many invitations. Try again later.', '邀请过多，请稍后再试。');
    return t('Something went wrong. Please try again.', '出错了，请重试。');
  }

  function withTurnstile(body) {
    if (siteKey) body.turnstileToken = turnstileToken;
    return body;
  }

  // Cloudflare Turnstile, only when both keys are configured (R38).
  if (siteKey) {
    document.querySelectorAll('[data-turnstile]').forEach((element) => {
      element.classList.add('turnstile-box');
    });
    window.__guandanTurnstile = function () {
      const element = document.querySelector('[data-turnstile]');
      if (!element || !window.turnstile) return;
      widgetId = window.turnstile.render(element, {
        sitekey: siteKey,
        callback: (token) => { turnstileToken = token; },
        'expired-callback': () => { turnstileToken = ''; },
      });
    };
    const script = document.createElement('script');
    script.src = 'https://challenges.cloudflare.com/turnstile/v0/api.js?onload=__guandanTurnstile&render=explicit';
    script.async = true;
    script.defer = true;
    document.head.appendChild(script);
  }

  const form = document.getElementById('auth-form');
  if (!form) return;

  if (page === 'signup') {
    form.addEventListener('submit', async (event) => {
      event.preventDefault();
      error('');
      const email = field('email');
      const password = field('password');
      const displayName = field('display-name');
      const result = await call('/api/signup', withTurnstile({ email, password, displayName }));
      if (result.status !== 201) {
        error(messageFor(result.status, result.data));
        if (window.turnstile && widgetId !== null) window.turnstile.reset(widgetId);
        return;
      }
      if (provider) {
        step('code');
        document.getElementById('code')?.focus();
      } else {
        window.location.href = '/signin';
      }
    });
    document.getElementById('confirm')?.addEventListener('click', async () => {
      error('');
      const result = await call('/api/signup/confirm', { email: field('email'), code: field('code') });
      if (result.status !== 200) {
        error(messageFor(result.status, result.data));
        return;
      }
      window.location.href = '/signin';
    });
    return;
  }

  if (page === 'signin') {
    if (provider) {
      const forgot = document.getElementById('forgot-link');
      if (forgot) forgot.hidden = false;
    }
    form.addEventListener('submit', async (event) => {
      event.preventDefault();
      error('');
      const result = await call('/api/signin', withTurnstile({ email: field('email'), password: field('password') }));
      if (result.status !== 200) {
        error(messageFor(result.status, result.data));
        if (window.turnstile && widgetId !== null) window.turnstile.reset(widgetId);
        return;
      }
      try {
        localStorage.setItem('guandan.token', result.data.token);
        localStorage.setItem('guandan.user', result.data.userId);
      } catch (_) { /* private mode */ }
      window.location.href = '/';
    });
    return;
  }

  if (page === 'forgot') {
    if (!provider) {
      form.hidden = true;
      const note = document.getElementById('no-email');
      if (note) note.hidden = false;
      return;
    }
    form.addEventListener('submit', async (event) => {
      event.preventDefault();
      error('');
      const result = await call('/api/password/forgot', withTurnstile({ email: field('email') }));
      if (result.status !== 200) {
        error(messageFor(result.status, result.data));
        return;
      }
      step('reset');
      document.getElementById('code')?.focus();
    });
    document.getElementById('reset')?.addEventListener('click', async () => {
      error('');
      const result = await call('/api/password/reset', {
        email: field('email'),
        code: field('code'),
        password: field('new-password'),
      });
      if (result.status !== 200) {
        error(messageFor(result.status, result.data));
        return;
      }
      window.location.href = '/signin';
    });
  }
})();
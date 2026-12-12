(function () {
  const KEY = 'guandan.lang';
  function get() {
    try {
      const stored = localStorage.getItem(KEY);
      if (stored === 'zh' || stored === 'zh-CN') return 'zh-CN';
    } catch (_) { /* ignore */ }
    return 'en';
  }
  function apply(lang) {
    document.documentElement.lang = lang;
    try { localStorage.setItem(KEY, lang); } catch (_) { /* ignore */ }
    window.dispatchEvent(new CustomEvent('guandan:language', { detail: lang }));
  }
  window.GuandanLang = {
    get,
    set: apply,
    toggle() { apply(get() === 'en' ? 'zh-CN' : 'en'); },
  };
  document.addEventListener('DOMContentLoaded', () => {
    apply(get());
    document.querySelectorAll('[data-language-button]').forEach((button) => {
      button.addEventListener('click', () => window.GuandanLang.toggle());
    });
  });
})();
(function () {
  function setBuildLabel() {
    const label = window.__BUILD_LABEL__ || '';
    document.querySelectorAll('[data-build-label]').forEach((element) => {
      element.textContent = label;
    });
  }
  document.addEventListener('DOMContentLoaded', setBuildLabel);

  const start = document.getElementById('start-table');
  if (start) {
    start.addEventListener('click', async () => {
      const input = document.getElementById('display-name');
      const displayName = input && 'value' in input ? String(input.value) : '';
      start.disabled = true;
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
        start.disabled = false;
      }
    });
  }
})();
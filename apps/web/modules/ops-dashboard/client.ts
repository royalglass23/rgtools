// Static, nonce-authorised script. Operational capabilities remain in POST bodies.
export const OPS_CLIENT_SCRIPT = String.raw`(function start(openLossHistory = false) {
  const body = document.body;
  const status = document.querySelector('[data-ops-status]');
  const expiresAt = Number(body.dataset.sessionExpiresAt) * 1000;
  let expired = false;
  let checking = false;
  let requesting = false;
  let submitting = false;
  let disposed = false;
  let interval;
  let cleanupPreviews = () => {};
  const quoteLinkView = body.dataset.opsView === 'get-quote-link';
  function announce(message) { if (status) status.textContent = message; }
  function expire() {
    if (disposed) return;
    expired = true;
    cleanupPreviews();
    announce(quoteLinkView ? 'Your session expired. Reopen Get quote link from ServiceM8.' : 'Your access session expired. Your draft stays on this page. Copy any unsaved text, then reopen RGTools from ServiceM8 before continuing.');
    document.querySelectorAll('button').forEach(button => { button.disabled = true; });
  }
  if (!Number.isFinite(expiresAt) || expiresAt <= Date.now()) { expire(); return; }
  const expiryTimer = setTimeout(expire, Math.min(expiresAt - Date.now(), 2147483647));
  const bootstrap = document.querySelector('[data-ops-bootstrap]');
  if (bootstrap && new URL(bootstrap.action).origin !== location.origin) { bootstrap.submit(); return; }
  const copy = body.querySelector('[data-copy-quote-link]');
  const link = body.querySelector('#tracked-link');
  if (copy && link) copy.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(link.value);
      announce('Quote link copied.');
    } catch {
      link.focus();
      link.select();
      announce('Select Copy from your browser or press Ctrl+C to copy the link.');
    }
  });
  document.querySelector(openLossHistory ? '#loss-decision-history' : '[data-inline-loss-editor]')?.focus();
  document.querySelectorAll('[data-correction-form]').forEach(form => {
    const outcome = form.elements.namedItem('outcome');
    const nextCheck = form.elements.namedItem('nextCheck');
    const groups = form.querySelectorAll('[data-review-outcomes]');
    function updateFields() {
      groups.forEach(group => {
        const relevant = group.dataset.reviewOutcomes.split('|').includes(outcome.value);
        group.hidden = !relevant;
        group.disabled = !relevant;
      });
      nextCheck.required = ['No response', 'On hold'].includes(outcome.value);
    }
    outcome.addEventListener('change', updateFields);
    updateFields();
  });
  function setupPreviews() {
    let active = null, closeTimer, skipFocus = false;
    const remove = [];
    const listen = (target, name, handler, options) => {
      target.addEventListener(name, handler, options);
      remove.push(() => target.removeEventListener(name, handler, options));
    };
    function cancelClose() { clearTimeout(closeTimer); }
    function close() {
      cancelClose();
      if (!active) return;
      const { trigger, panel } = active;
      active = null;
      panel.hidden = true;
      trigger.setAttribute('aria-expanded', 'false');
      if (panel.contains(document.activeElement)) { skipFocus = true; trigger.focus(); }
    }
    function scheduleClose() {
      cancelClose();
      closeTimer = setTimeout(() => {
        if (active && document.activeElement !== active.trigger && !active.panel.contains(document.activeElement)) close();
      }, 200);
    }
    body.querySelectorAll('[data-preview-trigger]').forEach(trigger => {
      const panel = document.getElementById(trigger.getAttribute('aria-controls'));
      if (!panel) return;
      body.appendChild(panel);
      function open(focusPanel = false) {
        if (expired || disposed) return;
        if (active?.trigger !== trigger) close();
        cancelClose();
        active = { trigger, panel };
        panel.hidden = false;
        trigger.setAttribute('aria-expanded', 'true');
        const target = trigger.getBoundingClientRect(), bounds = panel.getBoundingClientRect();
        const left = Math.max(12, Math.min(target.left, window.innerWidth - bounds.width - 12));
        const below = target.bottom + 8;
        const top = below + bounds.height <= window.innerHeight - 12 ? below : Math.max(12, target.top - bounds.height - 8);
        panel.style.left = left + 'px'; panel.style.top = top + 'px';
        if (focusPanel) panel.focus();
      }
      listen(trigger, 'pointerenter', event => { if (event.pointerType !== 'touch') open(); });
      listen(trigger, 'pointerleave', scheduleClose);
      listen(trigger, 'focus', () => { if (skipFocus) skipFocus = false; else open(); });
      listen(trigger, 'click', event => open(event.detail === 0));
      listen(panel, 'pointerenter', cancelClose);
      listen(panel, 'pointerleave', scheduleClose);
      const closeButton = panel.querySelector('[data-preview-close]');
      if (closeButton) listen(closeButton, 'click', close);
    });
    function outside(event) {
      if (active && event.target instanceof Node && !active.trigger.contains(event.target) && !active.panel.contains(event.target)) close();
    }
    listen(document, 'pointerdown', outside);
    listen(document, 'focusin', outside);
    listen(document, 'keydown', event => { if (active && event.key === 'Escape') { event.preventDefault(); close(); } });
    listen(window, 'scroll', event => { if (active && (!(event.target instanceof Node) || !active.panel.contains(event.target))) close(); }, true);
    listen(window, 'resize', close);
    body.querySelectorAll('.engagement-details').forEach(details => {
      let hovered = false;
      listen(details, 'pointerenter', event => { if (event.pointerType !== 'touch') { hovered = !details.open; details.open = true; } });
      listen(details, 'pointerleave', () => { if (hovered && !details.contains(document.activeElement)) details.open = false; hovered = false; });
    });
    return () => { close(); remove.forEach(dispose => dispose()); };
  }
  cleanupPreviews = setupPreviews();
  async function request(form) {
    // Review forms also have an input named action. Read the URL attribute explicitly.
    const target = new URL(form.getAttribute('action'));
    if (target.origin !== location.origin || target.pathname !== '/api/ops-dashboard/view' || target.search || target.hash) throw new Error('Unapproved dashboard endpoint');
    const response = await fetch(target.toString(), {
      method: 'POST', credentials: 'omit', mode: 'same-origin', redirect: 'error',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams(new FormData(form)), signal: AbortSignal.timeout(quoteLinkView ? 45000 : 15000)
    });
    if (response.status === 403) { if (!disposed) expire(); throw new Error('Dashboard session unavailable'); }
    return response;
  }
  async function post(form) {
    const response = await request(form);
    if (!response.ok) throw new Error('Dashboard request unavailable');
    return response.json();
  }
  async function navigate(form) {
    if (expired || submitting || requesting) return;
    submitting = true;
    const buttons = Array.from(form.querySelectorAll('button')).filter(button => !button.disabled);
    buttons.forEach(button => { button.disabled = true; });
    try {
      const response = await request(form);
      if (disposed || expired) return;
      const expectedError = [400, 409].includes(response.status) || (quoteLinkView && response.status === 503);
      if ((!response.ok && !expectedError) || !response.headers.get('content-type')?.includes('text/html')) throw new Error('Dashboard could not complete');
      const page = new DOMParser().parseFromString(await response.text(), 'text/html');
      if (!page.body.dataset.opsView || disposed || expired) throw new Error('Dashboard response unavailable');
      page.querySelectorAll('script').forEach(script => script.remove());
      clearTimeout(expiryTimer);
      clearInterval(interval);
      document.removeEventListener('visibilitychange', check);
      cleanupPreviews();
      disposed = true;
      document.title = page.title;
      body.replaceWith(document.importNode(page.body, true));
      start(form.hasAttribute('data-open-loss-history'));
    } catch {
      if (!expired && !disposed) announce(quoteLinkView ? 'Could not confirm the result. Try again to retrieve the tracked link.' : 'The request could not complete. Your draft is retained; check the saved review before retrying.');
    } finally {
      submitting = false;
      if (!disposed && !expired) buttons.forEach(button => { button.disabled = false; });
    }
  }
  const version = document.querySelector('[data-ops-version]');
  const reload = document.querySelector('[data-ops-reload]');
  const baseline = body.dataset.sourceVersion || null;
  async function check() {
    if (expired || disposed || checking || submitting || requesting || document.visibilityState !== 'visible' || !version) return;
    if (Date.now() >= expiresAt) { expire(); return; }
    checking = true;
    try {
      const result = await post(version);
      if (expired || disposed || submitting || requesting || document.visibilityState !== 'visible' || !Object.prototype.hasOwnProperty.call(result, 'version') || !(result.version === null || typeof result.version === 'string')) return;
      if (result.version !== baseline) {
        if (body.dataset.opsView === 'loss-detail' || document.querySelector('.review-form')) announce('Updated Kanban Board 6 data is available. Your review draft is retained; save or cancel it before the view updates.');
        else if (reload) await navigate(reload);
      }
    } catch { /* Keep the current data and drafts; the next visible check may succeed. */ }
    finally { checking = false; }
  }
  if (version) {
    interval = setInterval(check, 30000);
    document.addEventListener('visibilitychange', check);
  }
  body.addEventListener('submit', event => {
    const form = event.target;
    if (!(form instanceof HTMLFormElement)) return;
    if (expired || disposed) { event.preventDefault(); return; }
    if (form.hasAttribute('data-ops-refresh')) return;
    event.preventDefault();
    void navigate(form);
  });
  const refresh = document.querySelector('[data-ops-refresh]');
  if (refresh) refresh.addEventListener('submit', async event => {
    event.preventDefault();
    if (expired || requesting) return;
    requesting = true;
    const button = refresh.querySelector('button');
    if (button) { button.disabled = true; button.textContent = 'Requesting…'; }
    announce('Requesting update…');
    try {
      const result = await post(refresh);
      if (!expired) announce(result.ok === true
        ? 'Update requested. Current rows remain available; new publications load automatically while this page is visible.'
        : typeof result.error === 'string' ? result.error : 'Update request acceptance could not be confirmed. Check the bot before retrying.');
    } catch {
      if (!expired) announce('Update request acceptance could not be confirmed. Existing rows remain available; check the bot before retrying.');
    } finally {
      requesting = false;
      if (button) { button.disabled = expired; button.textContent = 'Request update'; }
    }
  });
})();`

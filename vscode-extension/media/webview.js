// Script for the Local Code Assistant sidebar. Loaded with a CSP nonce; see
// src/lib/html.ts. It talks to the extension only through postMessage.
//
// Text from the model, file names and the user's input are set with
// textContent (SEC-3). HTML is inserted only from the extension's own
// renderer (renderEntry, renderChanges), which escapes everything.
(function () {
  const vscode = acquireVsCodeApi();

  const byId = function (id) { return document.getElementById(id); };
  const form = byId('assistant-form');
  const promptEl = byId('prompt');
  const contextEl = byId('context');
  const dropdownEl = byId('context-dropdown');
  const strategyEl = byId('strategy');
  const modelEl = byId('model');
  const tempSlider = byId('temperature');
  const tempLabel = byId('temperature-label');
  const statusLine = byId('status-line');
  const clearHistoryBtn = byId('clear-history');
  const tipsDismiss = byId('dismiss-tips');
  const tipsContainer = document.querySelector('.tips');
  const responsesEl = byId('responses');
  const liveEl = byId('live');
  const livePromptEl = byId('live-prompt');
  const liveStepsEl = byId('live-steps');
  const liveTextEl = byId('live-text');
  const stopBtn = byId('stop');
  const runBtn = byId('run');
  let suggestionPool = [];

  // Form state, kept by VS Code while the sidebar is hidden.

  function readFormState() {
    const rawContext = contextEl ? contextEl.value : '';
    return {
      prompt: promptEl ? promptEl.value : '',
      contexts: rawContext.split(',').map(function (s) { return s.trim(); }).filter(Boolean),
      strategy: strategyEl ? strategyEl.value : 'constrained',
      model: modelEl ? modelEl.value : '',
      temperature: tempSlider ? Number(tempSlider.value) : 0.1
    };
  }

  let state = vscode.getState() || {
    ...readFormState(),
    tipsVisible: document.body.dataset.tipsVisible !== 'false'
  };

  function showTemperature(value) {
    if (tempLabel) tempLabel.textContent = (typeof value === 'number' ? value : 0.1).toFixed(2);
  }

  function applyStateToForm() {
    if (promptEl) promptEl.value = state.prompt || '';
    const contexts = Array.isArray(state.contexts) ? state.contexts : state.context ? [state.context] : [];
    if (contextEl) contextEl.value = contexts.join(', ');
    if (strategyEl) strategyEl.value = state.strategy || 'constrained';
    if (modelEl) modelEl.value = state.model || '';
    if (tempSlider) tempSlider.value = String(typeof state.temperature === 'number' ? state.temperature : 0.1);
    showTemperature(state.temperature);
    if (!state.tipsVisible && tipsContainer) tipsContainer.remove();
  }

  function saveStateFromForm() {
    state = { ...state, ...readFormState() };
    vscode.setState(state);
    showTemperature(state.temperature);
  }

  applyStateToForm();
  [promptEl, modelEl, tempSlider].forEach(function (el) {
    if (el) el.addEventListener('input', saveStateFromForm);
  });
  if (strategyEl) strategyEl.addEventListener('change', saveStateFromForm);

  if (tipsDismiss) {
    tipsDismiss.addEventListener('click', function () {
      if (tipsContainer) tipsContainer.remove();
      state.tipsVisible = false;
      vscode.setState(state);
    });
  }

  if (clearHistoryBtn) {
    clearHistoryBtn.addEventListener('click', function () {
      vscode.postMessage({ command: 'clearHistory' });
    });
  }

  // @ suggestions. They are workspace file names, which anyone who controls
  // the repository can choose: built with textContent, never as HTML (SEC-3).

  function getFilterToken() {
    const parts = (contextEl ? contextEl.value : '').split(',');
    return parts[parts.length - 1].trim();
  }

  function setContexts(list) {
    if (!contextEl) return;
    contextEl.value = list.join(', ') + (list.length ? ', ' : '');
    saveStateFromForm();
  }

  function renderSuggestions(filterText) {
    if (!dropdownEl) return;
    const filter = filterText ? filterText.toLowerCase() : '';
    const matches = suggestionPool
      .filter(function (s) { return typeof s === 'string' && (!filter || s.toLowerCase().includes(filter)); })
      .slice(0, 30);
    dropdownEl.replaceChildren();
    if (!matches.length || !filterText.startsWith('@')) {
      dropdownEl.classList.add('hidden');
      return;
    }
    matches.forEach(function (item) {
      const el = document.createElement('div');
      el.className = 'dropdown-item';
      el.setAttribute('role', 'option');
      el.textContent = item;
      el.addEventListener('mousedown', function (evt) {
        evt.preventDefault();
        const current = readFormState().contexts;
        if (!current.includes(item)) current.push(item);
        setContexts(current);
        dropdownEl.classList.add('hidden');
      });
      dropdownEl.appendChild(el);
    });
    dropdownEl.classList.remove('hidden');
  }

  if (contextEl) {
    contextEl.addEventListener('input', function () {
      saveStateFromForm();
      renderSuggestions(getFilterToken());
    });
    contextEl.addEventListener('focus', function () { renderSuggestions(getFilterToken()); });
    contextEl.addEventListener('blur', function () {
      setTimeout(function () { if (dropdownEl) dropdownEl.classList.add('hidden'); }, 150);
    });
  }

  if (form) {
    form.addEventListener('submit', function (event) {
      event.preventDefault();
      saveStateFromForm();
      const current = readFormState();
      vscode.postMessage({
        command: 'runQuery',
        data: {
          prompt: current.prompt,
          contexts: current.contexts,
          strategy: current.strategy,
          model: current.model,
          temperature: current.temperature,
          tipsVisible: state.tipsVisible
        }
      });
    });
  }

  // The request in progress: its prompt, a line per step and the answer as
  // it streams.

  function showLive(message) {
    if (!liveEl) return;
    if (message.state === 'start') {
      if (livePromptEl) livePromptEl.textContent = typeof message.prompt === 'string' ? message.prompt : '';
      if (liveStepsEl) liveStepsEl.replaceChildren();
      if (liveTextEl) liveTextEl.textContent = '';
      if (stopBtn) stopBtn.disabled = false;
      if (runBtn) runBtn.disabled = true;
      liveEl.classList.remove('hidden');
    } else if (message.state === 'text' && typeof message.delta === 'string') {
      if (liveTextEl) liveTextEl.textContent += message.delta;
    } else if (message.state === 'step' && typeof message.text === 'string') {
      const item = document.createElement('li');
      item.textContent = message.text;
      if (liveStepsEl) liveStepsEl.appendChild(item);
    } else if (message.state === 'end') {
      liveEl.classList.add('hidden');
      if (runBtn) runBtn.disabled = false;
    }
  }

  if (stopBtn) {
    stopBtn.addEventListener('click', function () {
      stopBtn.disabled = true;
      vscode.postMessage({ command: 'stop' });
    });
  }

  // The history. Entries come rendered from the extension; buttons in them
  // are handled here, by delegation, so new entries need no wiring.

  function entryElement(index) {
    return responsesEl ? responsesEl.querySelector('.entry[data-index="' + Number(index) + '"]') : null;
  }

  function copyCode(button) {
    const block = button.closest('.code-block');
    const code = block ? block.querySelector('pre') : null;
    if (!code || !navigator.clipboard) return;
    navigator.clipboard.writeText(code.textContent || '').then(function () {
      button.textContent = 'Copied';
      setTimeout(function () { button.textContent = 'Copy'; }, 1500);
    });
  }

  if (responsesEl) {
    responsesEl.addEventListener('click', function (event) {
      const target = event.target;
      const button = target && target.closest ? target.closest('button') : null;
      if (!button) return;
      if (button.classList.contains('copy-code')) {
        copyCode(button);
      } else if (button.classList.contains('copy') || button.classList.contains('open-file')) {
        const command = button.classList.contains('copy') ? 'copy' : 'openFile';
        vscode.postMessage({ command: command, index: Number(button.getAttribute('data-index')) });
      } else if (button.classList.contains('change-action')) {
        // Review actions (ADR-0006): the extension checks each id.
        const action = button.getAttribute('data-action');
        if (action === 'applyAll' || action === 'rejectAll') {
          vscode.postMessage({ command: action, setId: button.getAttribute('data-set') });
        } else {
          vscode.postMessage({ command: action, id: button.getAttribute('data-id') });
        }
      }
    });
  }

  function addEntry(html) {
    if (!responsesEl || typeof html !== 'string') return;
    const empty = byId('empty');
    if (empty) empty.remove();
    responsesEl.insertAdjacentHTML('afterbegin', html);
  }

  function replaceEntry(index, html) {
    const old = entryElement(index);
    if (old && typeof html === 'string') old.outerHTML = html;
  }

  function setEntries(html) {
    if (responsesEl && typeof html === 'string') responsesEl.innerHTML = html;
  }

  window.addEventListener('message', function (event) {
    const message = event.data;
    if (!message || typeof message.command !== 'string') return;
    switch (message.command) {
      case 'live':
        showLive(message);
        return;
      case 'status':
        if (statusLine && typeof message.text === 'string') statusLine.textContent = message.text;
        return;
      case 'addEntry':
        addEntry(message.html);
        return;
      case 'replaceEntry':
        replaceEntry(message.index, message.html);
        return;
      case 'setEntries':
        setEntries(message.html);
        return;
      case 'hydrate':
        if (typeof message.status === 'string' && statusLine) statusLine.textContent = message.status;
        if (message.formState) {
          state = { ...state, ...message.formState };
          vscode.setState(state);
          applyStateToForm();
        }
        if (Array.isArray(message.suggestions)) {
          suggestionPool = message.suggestions;
          renderSuggestions(getFilterToken());
        }
        return;
    }
  });
})();

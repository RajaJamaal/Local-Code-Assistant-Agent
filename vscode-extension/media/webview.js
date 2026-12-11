// Script for the Local Code Assistant sidebar. Loaded with a CSP nonce; see
// src/lib/html.ts. It talks to the extension only through postMessage.
(function () {
  const vscode = acquireVsCodeApi();

  const form = document.getElementById('assistant-form');
  const promptEl = document.getElementById('prompt');
  const contextEl = document.getElementById('context');
  const dropdownEl = document.getElementById('context-dropdown');
  const backendEl = document.getElementById('backend');
  const modelEl = document.getElementById('model');
  const modeEl = document.getElementById('mode');
  const tempSlider = document.getElementById('temperature');
  const tempLabel = document.getElementById('temperature-label');
  var suggestionPool = [];
  const newChatBtn = document.getElementById('new-chat');
  const toggleHistoryBtn = document.getElementById('toggle-history');
  const statusLine = document.getElementById('status-line');
  const tipsDismiss = document.getElementById('dismiss-tips');
  const tipsContainer = document.querySelector('.tips');
  const responsesEl = document.getElementById('responses');

  function readFormState() {
    const rawContext = contextEl && 'value' in contextEl ? contextEl.value : '';
    const contexts = rawContext
      .split(',')
      .map((s) => s.trim())
      .filter((s) => s.length > 0);
    return {
      prompt: promptEl && 'value' in promptEl ? promptEl.value : '',
      contexts: contexts,
      backend: backendEl && 'value' in backendEl ? backendEl.value : 'langgraph',
      model: modelEl && 'value' in modelEl ? modelEl.value : '',
      temperature: tempSlider && 'value' in tempSlider ? Number(tempSlider.value) : 0.1,
      mode: modeEl && 'value' in modeEl ? modeEl.value : 'assistant'
    };
  }

  var state = vscode.getState() || {
    ...readFormState(),
    showHistory: document.body.dataset.showHistory === 'true',
    tipsVisible: document.body.dataset.tipsVisible !== 'false',
    status: 'Ready'
  };

  function applyStateToForm() {
    if (promptEl && 'value' in promptEl) promptEl.value = state.prompt || '';
    const ctxs = Array.isArray(state.contexts)
      ? state.contexts
      : state.context
      ? [state.context]
      : [];
    if (contextEl && 'value' in contextEl) contextEl.value = ctxs.join(', ');
    if (backendEl && 'value' in backendEl) backendEl.value = state.backend || 'langgraph';
    if (modelEl && 'value' in modelEl) modelEl.value = state.model || '';
    if (modeEl && 'value' in modeEl) modeEl.value = state.mode || 'assistant';
    if (tempSlider && 'value' in tempSlider) {
      tempSlider.value = String(typeof state.temperature === 'number' ? state.temperature : 0.1);
    }
    if (tempLabel) {
      var t = typeof state.temperature === 'number' ? state.temperature : 0.1;
      tempLabel.textContent = t.toFixed(2);
    }
    if (statusLine && state.status) statusLine.textContent = state.status;
    if (responsesEl) responsesEl.style.display = state.showHistory ? 'block' : 'none';
    if (!state.tipsVisible && tipsContainer) {
      tipsContainer.remove();
    }
  }

  function saveStateFromForm() {
    state = { ...state, ...readFormState() };
    vscode.setState(state);
    if (tempLabel) {
      var t = typeof state.temperature === 'number' ? state.temperature : 0.1;
      tempLabel.textContent = t.toFixed(2);
    }
  }

  function clearInputs() {
    if (promptEl && 'value' in promptEl) promptEl.value = '';
    if (contextEl && 'value' in contextEl) contextEl.value = '';
    state.prompt = '';
    state.contexts = [];
    vscode.setState(state);
  }

  if (newChatBtn && 'addEventListener' in newChatBtn) {
    newChatBtn.addEventListener('click', function () {
      clearInputs();
      vscode.postMessage({ command: 'newChat' });
    });
  }

  if (toggleHistoryBtn && 'addEventListener' in toggleHistoryBtn) {
    toggleHistoryBtn.addEventListener('click', function () {
      state.showHistory = !state.showHistory;
      if (responsesEl) responsesEl.style.display = state.showHistory ? 'block' : 'none';
      vscode.setState(state);
    });
  }

  if (tipsDismiss && 'addEventListener' in tipsDismiss) {
    tipsDismiss.addEventListener('click', function () {
      if (tipsContainer) tipsContainer.remove();
      state.tipsVisible = false;
      vscode.setState(state);
    });
  }

  function getFilterToken() {
    const raw = contextEl && 'value' in contextEl ? contextEl.value : '';
    const parts = raw.split(',');
    return parts[parts.length - 1].trim();
  }

  function setContexts(list) {
    if (!contextEl || !('value' in contextEl)) return;
    contextEl.value = list.join(', ') + (list.length ? ', ' : '');
    saveStateFromForm();
  }

  // Suggestions are workspace file names, which anyone who controls the
  // repository can choose: build them with textContent, never as HTML (SEC-3).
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
      el.textContent = item;
      el.addEventListener('mousedown', function (evt) {
        evt.preventDefault();
        const current = readFormState().contexts;
        if (!current.includes(item)) {
          current.push(item);
        }
        setContexts(current);
        dropdownEl.classList.add('hidden');
      });
      dropdownEl.appendChild(el);
    });
    dropdownEl.classList.remove('hidden');
  }

  applyStateToForm();

  if (tempSlider && tempLabel) {
    tempSlider.addEventListener('input', function () {
      tempLabel.textContent = Number(tempSlider.value).toFixed(2);
      saveStateFromForm();
    });
  }

  if (promptEl && 'addEventListener' in promptEl) {
    promptEl.addEventListener('input', saveStateFromForm);
  }
  if (contextEl && 'addEventListener' in contextEl) {
    contextEl.addEventListener('input', function () {
      saveStateFromForm();
      renderSuggestions(getFilterToken());
    });
    contextEl.addEventListener('focus', function () {
      renderSuggestions(getFilterToken());
    });
    contextEl.addEventListener('blur', function () {
      setTimeout(function () {
        if (dropdownEl) dropdownEl.classList.add('hidden');
      }, 150);
    });
  }
  if (backendEl && 'addEventListener' in backendEl) {
    backendEl.addEventListener('change', saveStateFromForm);
  }
  if (modelEl && 'addEventListener' in modelEl) {
    modelEl.addEventListener('input', saveStateFromForm);
  }
  if (modeEl && 'addEventListener' in modeEl) {
    modeEl.addEventListener('change', saveStateFromForm);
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
          backend: current.backend,
          model: current.model,
          temperature: current.temperature,
          mode: current.mode,
          showHistory: state.showHistory,
          tipsVisible: state.tipsVisible
        }
      });
      // keep inputs; user may chain prompts
    });
  }

  window.addEventListener('message', function (event) {
    const message = event.data;
    if (!message) return;
    if (message.command === 'hydrate' || message.command === 'suggestions') {
      if (message.status && statusLine) statusLine.textContent = message.status;
      if (message.formState) {
        state = { ...state, ...message.formState };
        vscode.setState(state);
        applyStateToForm();
      }
      if (Array.isArray(message.suggestions)) {
        suggestionPool = message.suggestions;
        renderSuggestions(getFilterToken());
      }
    }
  });

  document.querySelectorAll('.copy').forEach(function (button) {
    button.addEventListener('click', function () {
      const index = Number(button.getAttribute('data-index'));
      vscode.postMessage({ command: 'copy', index: index });
    });
  });
  document.querySelectorAll('.open-file').forEach(function (button) {
    button.addEventListener('click', function () {
      const index = Number(button.getAttribute('data-index'));
      vscode.postMessage({ command: 'openFile', index: index });
    });
  });
})();

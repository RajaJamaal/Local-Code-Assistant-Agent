// Script for the Local Code Assistant sidebar. Loaded with a CSP nonce; see
// src/lib/html.ts. It talks to the extension only through postMessage.
(function () {
  const vscode = acquireVsCodeApi();

  const form = document.getElementById('assistant-form');
  const promptEl = document.getElementById('prompt');
  const contextEl = document.getElementById('context');
  const dropdownEl = document.getElementById('context-dropdown');
  const strategyEl = document.getElementById('strategy');
  const modelEl = document.getElementById('model');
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
      strategy: strategyEl && 'value' in strategyEl ? strategyEl.value : 'constrained',
      model: modelEl && 'value' in modelEl ? modelEl.value : '',
      temperature: tempSlider && 'value' in tempSlider ? Number(tempSlider.value) : 0.1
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
    if (strategyEl && 'value' in strategyEl) strategyEl.value = state.strategy || 'constrained';
    if (modelEl && 'value' in modelEl) modelEl.value = state.model || '';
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
  if (strategyEl && 'addEventListener' in strategyEl) {
    strategyEl.addEventListener('change', saveStateFromForm);
  }
  if (modelEl && 'addEventListener' in modelEl) {
    modelEl.addEventListener('input', saveStateFromForm);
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
          showHistory: state.showHistory,
          tipsVisible: state.tipsVisible
        }
      });
      // keep inputs; user may chain prompts
    });
  }

  // The request in progress: its prompt, a line per step and the answer as it
  // streams. Everything is set with textContent: the model's text is data (SEC-3).
  const liveEl = document.getElementById('live');
  const livePromptEl = document.getElementById('live-prompt');
  const liveStepsEl = document.getElementById('live-steps');
  const liveTextEl = document.getElementById('live-text');
  const stopBtn = document.getElementById('stop');
  const runBtn = document.getElementById('run');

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

  window.addEventListener('message', function (event) {
    const message = event.data;
    if (!message) return;
    if (message.command === 'live') {
      showLive(message);
      return;
    }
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

  // Review actions under an answer (ADR-0006): the extension checks each id.
  if (responsesEl) {
    responsesEl.addEventListener('click', function (event) {
      const target = event.target;
      const button = target && target.closest ? target.closest('.change-action') : null;
      if (!button) return;
      const action = button.getAttribute('data-action');
      if (action === 'applyAll' || action === 'rejectAll') {
        vscode.postMessage({ command: action, setId: button.getAttribute('data-set') });
      } else {
        vscode.postMessage({ command: action, id: button.getAttribute('data-id') });
      }
    });
  }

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

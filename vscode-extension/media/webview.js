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
  const liveClockEl = byId('live-clock');
  const liveActionEl = byId('live-action');
  const announcerEl = byId('announcer');
  const stopBtn = byId('stop');
  const runBtn = byId('run');
  const chooseModelBtn = byId('choose-model');
  const modelOptions = byId('model-options');
  const modeInputs = Array.prototype.slice.call(document.querySelectorAll('input[name="mode"]'));
  const modeHint = byId('mode-hint');

  // Form state, kept by VS Code while the sidebar is hidden.

  // Ask or Edit (ADR-0024): the checked radio button, Edit if none is.
  function readMode() {
    const checked = modeInputs.find(function (input) { return input.checked; });
    return checked && checked.value === 'ask' ? 'ask' : 'edit';
  }

  function showMode(mode) {
    modeInputs.forEach(function (input) { input.checked = input.value === mode; });
    if (modeHint) modeHint.textContent = modeHint.getAttribute(mode === 'ask' ? 'data-ask' : 'data-edit') || '';
  }

  function readFormState() {
    const rawContext = contextEl ? contextEl.value : '';
    return {
      prompt: promptEl ? promptEl.value : '',
      contexts: rawContext.split(',').map(function (s) { return s.trim(); }).filter(Boolean),
      strategy: strategyEl ? strategyEl.value : 'constrained',
      model: modelEl ? modelEl.value : '',
      temperature: tempSlider ? Number(tempSlider.value) : 0.1,
      mode: readMode()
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
    showMode(state.mode === 'ask' ? 'ask' : 'edit');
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
  // The extension keeps the mode for this workspace as soon as it changes.
  modeInputs.forEach(function (input) {
    input.addEventListener('change', function () {
      saveStateFromForm();
      showMode(state.mode);
      vscode.postMessage({ command: 'setMode', mode: state.mode });
    });
  });

  // The model: typed, picked from the installed ones, or chosen in VS Code's
  // picker. The extension keeps the status bar in step.
  if (modelEl) {
    modelEl.addEventListener('change', function () {
      const model = modelEl.value.trim();
      if (model) vscode.postMessage({ command: 'setModel', model: model });
    });
  }
  if (chooseModelBtn) {
    chooseModelBtn.addEventListener('click', function () {
      vscode.postMessage({ command: 'selectModel' });
    });
  }

  function showModels(names) {
    if (!modelOptions) return;
    modelOptions.replaceChildren();
    names.forEach(function (name) {
      if (typeof name !== 'string') return;
      const option = document.createElement('option');
      option.value = name;
      modelOptions.appendChild(option);
    });
  }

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

  // @ suggestions. The extension searches the whole workspace (BUG-7) and
  // only the answer to the latest search is shown. Paths are names anyone
  // who controls the repository can choose: built with textContent, never as
  // HTML (SEC-3).

  let searchSeq = 0;
  let searchTimer;
  let activeIndex = -1;

  function getFilterToken() {
    const parts = (contextEl ? contextEl.value : '').split(',');
    return parts[parts.length - 1].trim();
  }

  function setContexts(list) {
    if (!contextEl) return;
    contextEl.value = list.join(', ') + (list.length ? ', ' : '');
    saveStateFromForm();
  }

  function suggestionItems() {
    return dropdownEl ? dropdownEl.querySelectorAll('.dropdown-item') : [];
  }

  function hideSuggestions() {
    activeIndex = -1;
    if (dropdownEl) {
      dropdownEl.classList.add('hidden');
      dropdownEl.replaceChildren();
    }
    if (contextEl) {
      contextEl.setAttribute('aria-expanded', 'false');
      contextEl.removeAttribute('aria-activedescendant');
    }
  }

  function setActive(index) {
    const items = suggestionItems();
    if (!items.length) return;
    activeIndex = (index + items.length) % items.length;
    items.forEach(function (el, i) {
      el.classList.toggle('active', i === activeIndex);
      el.setAttribute('aria-selected', i === activeIndex ? 'true' : 'false');
    });
    const active = items[activeIndex];
    if (contextEl) contextEl.setAttribute('aria-activedescendant', active.id);
    if (typeof active.scrollIntoView === 'function') active.scrollIntoView({ block: 'nearest' });
  }

  // Replaces the reference being typed with the chosen one.
  function choose(path) {
    if (!contextEl) return;
    const parts = contextEl.value.split(',');
    parts.pop();
    const kept = parts.map(function (s) { return s.trim(); }).filter(Boolean);
    const item = '@' + path;
    if (!kept.includes(item)) kept.push(item);
    setContexts(kept);
    hideSuggestions();
    contextEl.focus();
  }

  // The path with its matched characters wrapped in <mark>.
  function appendHighlighted(el, path, positions) {
    const marked = new Set(Array.isArray(positions) ? positions.filter(Number.isInteger) : []);
    let run = '';
    let runMarked = false;
    function flush() {
      if (!run) return;
      if (runMarked) {
        const mark = document.createElement('mark');
        mark.textContent = run;
        el.appendChild(mark);
      } else {
        el.appendChild(document.createTextNode(run));
      }
      run = '';
    }
    for (let i = 0; i < path.length; i++) {
      const isMarked = marked.has(i);
      if (isMarked !== runMarked) {
        flush();
        runMarked = isMarked;
      }
      run += path[i];
    }
    flush();
  }

  function renderSuggestions(items) {
    if (!dropdownEl || !contextEl) return;
    hideSuggestions();
    items.forEach(function (item, i) {
      if (!item || typeof item.path !== 'string') return;
      const el = document.createElement('div');
      el.className = 'dropdown-item';
      el.id = 'suggestion-' + i;
      el.setAttribute('role', 'option');
      el.title = '@' + item.path;
      el.dataset.path = item.path;
      el.appendChild(document.createTextNode('@'));
      appendHighlighted(el, item.path, item.positions);
      el.addEventListener('mousedown', function (evt) {
        evt.preventDefault();
        choose(item.path);
      });
      dropdownEl.appendChild(el);
    });
    if (!suggestionItems().length) return;
    dropdownEl.classList.remove('hidden');
    contextEl.setAttribute('aria-expanded', 'true');
    setActive(0);
  }

  function requestSuggestions() {
    clearTimeout(searchTimer);
    const token = getFilterToken();
    if (!token.startsWith('@')) {
      searchSeq++;
      hideSuggestions();
      return;
    }
    searchTimer = setTimeout(function () {
      searchSeq++;
      vscode.postMessage({ command: 'searchFiles', query: token.slice(1), requestId: searchSeq });
    }, 60);
  }

  if (contextEl) {
    contextEl.addEventListener('input', function () {
      saveStateFromForm();
      requestSuggestions();
    });
    contextEl.addEventListener('focus', requestSuggestions);
    contextEl.addEventListener('blur', function () {
      setTimeout(hideSuggestions, 150);
    });
    contextEl.addEventListener('keydown', function (evt) {
      const items = suggestionItems();
      if (!dropdownEl || dropdownEl.classList.contains('hidden') || !items.length) return;
      if (evt.key === 'ArrowDown') {
        evt.preventDefault();
        setActive(activeIndex + 1);
      } else if (evt.key === 'ArrowUp') {
        evt.preventDefault();
        setActive(activeIndex - 1);
      } else if ((evt.key === 'Enter' || evt.key === 'Tab') && activeIndex >= 0) {
        evt.preventDefault();
        choose(items[activeIndex].dataset.path);
      } else if (evt.key === 'Escape') {
        evt.preventDefault();
        hideSuggestions();
      }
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
          mode: current.mode,
          tipsVisible: state.tipsVisible
        }
      });
    });
  }

  // The request in progress (ADR-0016): a header with a clock and the current
  // action, a row per action, and the answer as it streams. Nothing here is a
  // live region: screen readers hear only the milestones put in #announcer (UX-4).

  const STEP_KINDS = ['list', 'read', 'edit', 'write', 'command', 'tool', 'retry', 'context'];
  const ACTION_ANNOUNCE_MS = 5000;
  let clockTimer;
  let startedAt = 0;
  let lastAnnounced = 0;

  function announce(text) {
    if (!announcerEl || typeof text !== 'string' || !text) return;
    announcerEl.textContent = text;
    lastAnnounced = Date.now();
  }

  function formatClock(ms) {
    const total = Math.max(0, Math.floor(ms / 1000));
    return Math.floor(total / 60) + ':' + String(total % 60).padStart(2, '0');
  }

  // Updates one text node each second; the transcript is never re-rendered.
  function tick() {
    if (liveClockEl) liveClockEl.textContent = formatClock(Date.now() - startedAt);
  }

  function stopClock() {
    clearInterval(clockTimer);
    clockTimer = undefined;
  }

  // The same row as renderTimeline in src/lib/html.ts, built with textContent.
  function stepElement(step) {
    const item = document.createElement('li');
    const kind = STEP_KINDS.includes(step.kind) ? step.kind : 'tool';
    item.className = 'step step-' + kind + (step.failed ? ' failed' : '');
    const label = document.createElement('span');
    label.className = 'step-label';
    label.textContent = String(step.label);
    const parts = [label];
    // A command's row says whether the user approved it (ADR-0026).
    if (step.approval === 'approved' || step.approval === 'refused') {
      const answer = document.createElement('span');
      answer.className = 'step-' + step.approval;
      answer.textContent = step.approval;
      parts.push(document.createTextNode(' '), answer);
    }
    if (step.failed) {
      const mark = document.createElement('span');
      mark.className = 'step-failed';
      mark.textContent = 'failed';
      parts.push(document.createTextNode(' '), mark);
    }
    if (typeof step.detail === 'string' && step.detail) {
      const details = document.createElement('details');
      // What a command printed shows without a click (UX-15).
      details.open = kind === 'command';
      const summary = document.createElement('summary');
      parts.forEach(function (part) { summary.appendChild(part); });
      const pre = document.createElement('pre');
      pre.className = 'step-detail';
      pre.textContent = step.detail;
      details.append(summary, pre);
      item.appendChild(details);
    } else {
      parts.forEach(function (part) { item.appendChild(part); });
    }
    return item;
  }

  function showStep(index, step) {
    if (!liveStepsEl || !Number.isInteger(index) || index < 0 || !step || typeof step.label !== 'string') return;
    const row = stepElement(step);
    const old = liveStepsEl.children[index];
    if (old) old.replaceWith(row);
    else liveStepsEl.appendChild(row);
  }

  function showAction(text) {
    if (typeof text !== 'string') return;
    if (liveActionEl) liveActionEl.textContent = text;
    // At most one action every few seconds, so a screen reader is not flooded.
    if (Date.now() - lastAnnounced >= ACTION_ANNOUNCE_MS) announce(text);
  }

  function showLive(message) {
    if (!liveEl) return;
    if (message.state === 'start') {
      if (livePromptEl) livePromptEl.textContent = typeof message.prompt === 'string' ? message.prompt : '';
      if (liveStepsEl) liveStepsEl.replaceChildren();
      if (liveTextEl) liveTextEl.textContent = '';
      if (liveActionEl && typeof message.action === 'string') liveActionEl.textContent = message.action;
      if (stopBtn) stopBtn.disabled = false;
      if (runBtn) runBtn.disabled = true;
      liveEl.classList.remove('hidden');
      startedAt = typeof message.startedAt === 'number' ? message.startedAt : Date.now();
      stopClock();
      tick();
      clockTimer = setInterval(tick, 1000);
      if (!message.replay) announce('Started');
    } else if (message.state === 'text' && typeof message.delta === 'string') {
      if (liveTextEl) liveTextEl.textContent += message.delta;
    } else if (message.state === 'step') {
      showStep(message.index, message.step);
    } else if (message.state === 'action') {
      showAction(message.text);
    } else if (message.state === 'end') {
      stopClock();
      liveEl.classList.add('hidden');
      if (runBtn) runBtn.disabled = false;
      announce(message.announce);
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

  function showCopied(button) {
    button.textContent = 'Copied';
    button.classList.add('copied');
    setTimeout(function () {
      button.textContent = 'Copy';
      button.classList.remove('copied');
    }, 1500);
  }

  function copyCode(button) {
    const block = button.closest('.code-block');
    const code = block ? block.querySelector('pre') : null;
    if (!code || !navigator.clipboard) return;
    navigator.clipboard.writeText(code.textContent || '').then(function () {
      showCopied(button);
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
      } else if (button.classList.contains('outcome-action')) {
        // The next step on a failed or stopped run's card (UX-1).
        vscode.postMessage({
          command: 'outcomeAction',
          action: button.getAttribute('data-action'),
          index: Number(button.getAttribute('data-index'))
        });
      } else if (button.classList.contains('change-action')) {
        // Review actions (ADR-0006): the extension checks each id.
        const action = button.getAttribute('data-action');
        if (action === 'applyAll' || action === 'rejectAll' || action === 'undoApply') {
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
      case 'copied': {
        // The answer's own Copy button confirms, instead of a notification (UX-13).
        const entry = entryElement(message.index);
        const button = entry ? entry.querySelector('button.copy') : null;
        if (button) showCopied(button);
        return;
      }
      case 'setPrompt':
        // Edit prompt: the run's prompt and context back in the form.
        if (typeof message.prompt === 'string' && promptEl) {
          promptEl.value = message.prompt;
          if (contextEl) contextEl.value = Array.isArray(message.contexts) ? message.contexts.filter(function (c) { return typeof c === 'string'; }).join(', ') : '';
          saveStateFromForm();
          promptEl.focus();
        }
        return;
      case 'hydrate':
        if (typeof message.status === 'string' && statusLine) statusLine.textContent = message.status;
        if (message.formState) {
          state = { ...state, ...message.formState };
          vscode.setState(state);
          applyStateToForm();
        }
        return;
      case 'models':
        if (Array.isArray(message.names)) showModels(message.names);
        return;
      case 'model':
        if (typeof message.model === 'string' && modelEl) {
          modelEl.value = message.model;
          saveStateFromForm();
        }
        return;
      case 'mode':
        if (message.mode === 'ask' || message.mode === 'edit') {
          showMode(message.mode);
          saveStateFromForm();
        }
        return;
      case 'fileMatches':
        if (message.requestId === searchSeq && getFilterToken().startsWith('@')) {
          renderSuggestions(Array.isArray(message.items) ? message.items : []);
        }
        return;
    }
  });
})();

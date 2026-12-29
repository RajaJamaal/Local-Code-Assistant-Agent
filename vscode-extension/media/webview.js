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
  const transcriptEl = byId('transcript');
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
  const modelBtn = byId('model-button');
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

  // The model and the tool-calling and temperature settings are not part of
  // the form (ADR-0027): the model label opens VS Code's picker.
  function readFormState() {
    const rawContext = contextEl ? contextEl.value : '';
    return {
      prompt: promptEl ? promptEl.value : '',
      contexts: rawContext.split(',').map(function (s) { return s.trim(); }).filter(Boolean),
      mode: readMode()
    };
  }

  let state = vscode.getState() || readFormState();

  function applyStateToForm() {
    if (promptEl) promptEl.value = state.prompt || '';
    const contexts = Array.isArray(state.contexts) ? state.contexts : state.context ? [state.context] : [];
    if (contextEl) contextEl.value = contexts.join(', ');
    showMode(state.mode === 'ask' ? 'ask' : 'edit');
    if (state.prompt) fitPrompt();
  }

  function saveStateFromForm() {
    state = { ...state, ...readFormState() };
    vscode.setState(state);
  }

  applyStateToForm();
  if (promptEl) promptEl.addEventListener('input', saveStateFromForm);
  // The extension keeps the mode for this workspace as soon as it changes.
  modeInputs.forEach(function (input) {
    input.addEventListener('change', function () {
      saveStateFromForm();
      showMode(state.mode);
      vscode.postMessage({ command: 'setMode', mode: state.mode });
    });
  });

  // The model in use, under the composer: a click opens VS Code's picker,
  // which offers only installed models. The extension keeps the status bar in step.
  if (modelBtn) {
    modelBtn.addEventListener('click', function () {
      vscode.postMessage({ command: 'selectModel' });
    });
  }

  function showModel(model) {
    if (!modelBtn) return;
    modelBtn.textContent = model;
    modelBtn.setAttribute('aria-label', 'Model: ' + model + '. Choose an installed model');
  }

  // Where the transcript scrolls (UX-9). A finished answer shows from its
  // request, so its first lines are in view however long it is; a run in
  // progress is followed at its end, unless the user has scrolled up to read.
  // The element shown from its start stays there when the transcript is
  // resized (the view opening, the sidebar dragged, the prompt growing) and
  // text above it rewraps, until the user scrolls.
  let pinned = null;
  let placedAt = -1;

  function placeScroll(top) {
    transcriptEl.scrollTop = top;
    placedAt = transcriptEl.scrollTop;
  }

  function nearEnd() {
    return !transcriptEl || transcriptEl.scrollHeight - transcriptEl.scrollTop - transcriptEl.clientHeight < 40;
  }

  function scrollToEnd() {
    pinned = null;
    if (transcriptEl) placeScroll(transcriptEl.scrollHeight);
  }

  function scrollToStartOf(el) {
    pinned = el || null;
    if (transcriptEl && el) placeScroll(Math.max(0, el.offsetTop - 8));
  }

  if (transcriptEl) {
    transcriptEl.addEventListener('scroll', function () {
      if (Math.abs(transcriptEl.scrollTop - placedAt) > 1) pinned = null;
    });
    if (typeof ResizeObserver === 'function') {
      new ResizeObserver(function () {
        if (pinned && pinned.isConnected) scrollToStartOf(pinned);
      }).observe(transcriptEl);
    }
  }

  function lastEntry() {
    const entries = responsesEl ? responsesEl.querySelectorAll('.entry') : [];
    return entries.length ? entries[entries.length - 1] : null;
  }

  // On opening: the newest answer, or the top of the empty state.
  scrollToStartOf(lastEntry());

  // The prompt starts at two lines and grows with what is typed, up to a limit
  // (CSS), so the composer leaves the transcript room at any zoom.
  function fitPrompt() {
    if (!promptEl) return;
    promptEl.style.height = 'auto';
    promptEl.style.height = promptEl.scrollHeight + 2 + 'px';
  }
  if (promptEl) promptEl.addEventListener('input', fitPrompt);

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
        data: { prompt: current.prompt, contexts: current.contexts, mode: current.mode }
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
    const following = nearEnd();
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
    // A new request always shows; later updates follow only a reader at the end.
    if (message.state === 'start') scrollToStartOf(liveEl);
    else if (message.state !== 'end' && following) scrollToEnd();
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
      if (button.classList.contains('example')) {
        // An example request fills the composer; the user still chooses Run.
        if (promptEl) {
          promptEl.value = button.textContent || '';
          fitPrompt();
          saveStateFromForm();
          promptEl.focus();
        }
      } else if (button.classList.contains('copy-code')) {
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

  // A finished request joins the end of the transcript, oldest first (UX-9).
  function addEntry(html) {
    if (!responsesEl || typeof html !== 'string') return;
    const empty = byId('empty');
    if (empty) empty.remove();
    responsesEl.insertAdjacentHTML('beforeend', html);
    scrollToStartOf(lastEntry());
  }

  // The result of a card's own button, such as Check again, on the card (UX-1).
  function noteOnCard(index, text) {
    const entry = entryElement(index);
    const card = entry ? entry.querySelector('.outcome') : null;
    if (!card || typeof text !== 'string') return;
    let note = card.querySelector('.outcome-note');
    if (!note) {
      note = document.createElement('p');
      note.className = 'outcome-note';
      card.appendChild(note);
    }
    note.textContent = text;
    announce(text);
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
      case 'outcomeNote':
        noteOnCard(message.index, message.text);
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
          fitPrompt();
          saveStateFromForm();
          promptEl.focus();
        }
        return;
      case 'hydrate':
        if (message.formState) {
          if (typeof message.formState.model === 'string' && message.formState.model) showModel(message.formState.model);
          state = { ...state, ...message.formState };
          vscode.setState(state);
          applyStateToForm();
        }
        return;
      case 'model':
        if (typeof message.model === 'string') showModel(message.model);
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

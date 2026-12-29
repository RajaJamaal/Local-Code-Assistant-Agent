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
  const chipsEl = byId('chips');
  const dropdownEl = byId('context-dropdown');
  const keysEl = byId('prompt-keys');
  const addFileBtn = byId('add-file');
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

  // The extension checks these limits too (lib/messages.ts).
  const MAX_CONTEXTS = 50;
  const MAX_CONTEXT_CHARS = 1000;

  // Ask or Edit (ADR-0024): the checked radio button, Edit if none is.
  function readMode() {
    const checked = modeInputs.find(function (input) { return input.checked; });
    return checked && checked.value === 'ask' ? 'ask' : 'edit';
  }

  function showMode(mode) {
    modeInputs.forEach(function (input) { input.checked = input.value === mode; });
    if (modeHint) modeHint.textContent = modeHint.getAttribute(mode === 'ask' ? 'data-ask' : 'data-edit') || '';
  }

  function cleanContexts(list) {
    if (!Array.isArray(list)) return [];
    const kept = [];
    list.forEach(function (entry) {
      const text = typeof entry === 'string' ? entry.trim() : '';
      if (text && text.length <= MAX_CONTEXT_CHARS && !kept.includes(text) && kept.length < MAX_CONTEXTS) kept.push(text);
    });
    return kept;
  }

  // The form's state, kept by VS Code while the sidebar is hidden: the prompt,
  // the context entries on the chips, and the mode (ADR-0028). The model, tool
  // calling and the temperature are not part of it (ADR-0027). The selection's
  // chip is the extension's to say: it keeps the copy the user added.
  const saved = vscode.getState() || {};
  let state = {
    prompt: typeof saved.prompt === 'string' ? saved.prompt : promptEl ? promptEl.value : '',
    contexts: cleanContexts(saved.contexts),
    mode: saved.mode === 'ask' || saved.mode === 'edit' ? saved.mode : readMode()
  };
  let selection = { attached: null, available: null };
  let sendWith = form && form.getAttribute('data-send-with') === 'ctrlEnter' ? 'ctrlEnter' : 'enter';

  function saveState() {
    state.prompt = promptEl ? promptEl.value : '';
    state.mode = readMode();
    vscode.setState(state);
  }

  function applyStateToForm() {
    if (promptEl) promptEl.value = state.prompt || '';
    showMode(state.mode === 'ask' ? 'ask' : 'edit');
    renderChips();
    fitPrompt();
  }

  // The extension keeps the mode for this workspace as soon as it changes.
  modeInputs.forEach(function (input) {
    input.addEventListener('change', function () {
      saveState();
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

  // Which key sends the prompt (the sendWith setting), said to screen readers
  // and in the Run button's tooltip.
  function showSendWith(value) {
    sendWith = value === 'ctrlEnter' ? 'ctrlEnter' : 'enter';
    if (form) form.setAttribute('data-send-with', sendWith);
    if (!keysEl) return;
    const keys = keysEl.getAttribute(sendWith === 'ctrlEnter' ? 'data-ctrl-enter' : 'data-enter') || '';
    keysEl.textContent = keys + ' ' + (keysEl.getAttribute('data-help') || '');
    if (runBtn) runBtn.title = keys;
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

  // The chips (ADR-0028): what goes with the request besides the prompt. One
  // per context entry, an `@` file or folder (or a note kept by an older
  // request), then the selection the user added. While the editor has a
  // selection that is not the one added, a dashed chip offers it. Names are
  // set with textContent (SEC-3).
  function chip(text, kind, removeLabel, onRemove) {
    const item = document.createElement('li');
    item.className = 'chip chip-' + kind;
    const label = document.createElement('span');
    label.className = 'chip-label';
    label.textContent = text;
    label.title = text;
    const remove = document.createElement('button');
    remove.type = 'button';
    remove.className = 'chip-remove';
    remove.textContent = '×';
    remove.setAttribute('aria-label', removeLabel);
    remove.addEventListener('click', onRemove);
    item.append(label, remove);
    return item;
  }

  function renderChips() {
    if (!chipsEl) return;
    const items = state.contexts.map(function (entry, index) {
      return chip(entry, entry.charAt(0) === '@' ? 'file' : 'note', 'Remove ' + entry, function () { removeContext(index); });
    });
    if (selection.attached) {
      items.push(chip(selection.attached, 'selection', 'Remove the selection ' + selection.attached, removeSelection));
    }
    if (selection.available && selection.available !== selection.attached) {
      const item = document.createElement('li');
      const offer = document.createElement('button');
      offer.type = 'button';
      offer.id = 'add-selection';
      offer.className = 'chip chip-offer';
      offer.textContent = '+ ' + selection.available;
      offer.title = 'Add the selection in the editor to the next request';
      offer.setAttribute('aria-label', 'Add the selection ' + selection.available);
      offer.addEventListener('click', function () {
        vscode.postMessage({ command: 'addSelection' });
      });
      item.appendChild(offer);
      items.push(item);
    }
    chipsEl.replaceChildren.apply(chipsEl, items);
    chipsEl.classList.toggle('hidden', !items.length);
  }

  function addContexts(list) {
    state.contexts = cleanContexts(state.contexts.concat(Array.isArray(list) ? list : []));
    saveState();
    renderChips();
  }

  function removeContext(index) {
    state.contexts.splice(index, 1);
    saveState();
    renderChips();
    if (promptEl) promptEl.focus();
  }

  function removeSelection() {
    selection.attached = null;
    renderChips();
    vscode.postMessage({ command: 'removeSelection' });
    if (promptEl) promptEl.focus();
  }

  // Backspace in an empty prompt removes the last chip.
  function removeLastChip() {
    if (selection.attached) removeSelection();
    else if (state.contexts.length) removeContext(state.contexts.length - 1);
    else return false;
    return true;
  }

  applyStateToForm();

  // @ suggestions. `@` typed in the prompt searches the whole workspace
  // (BUG-7); only the answer to the latest search is shown, and the chosen
  // path becomes a chip. Paths are names anyone who controls the repository
  // can choose: built with textContent, never as HTML (SEC-3).

  let searchSeq = 0;
  let searchTimer;
  let activeIndex = -1;

  // The `@` being typed just before the caret: where it starts, and the text after it.
  function mentionAtCaret() {
    if (!promptEl || promptEl.selectionStart !== promptEl.selectionEnd) return null;
    const before = promptEl.value.slice(0, promptEl.selectionStart);
    const match = /(^|\s)@([^\s@]*)$/.exec(before);
    return match ? { start: before.length - match[2].length - 1, query: match[2] } : null;
  }

  function suggestionItems() {
    return dropdownEl ? dropdownEl.querySelectorAll('.dropdown-item') : [];
  }

  function suggestionsOpen() {
    return Boolean(dropdownEl && !dropdownEl.classList.contains('hidden') && suggestionItems().length);
  }

  function hideSuggestions() {
    activeIndex = -1;
    if (dropdownEl) {
      dropdownEl.classList.add('hidden');
      dropdownEl.replaceChildren();
    }
    if (promptEl) promptEl.removeAttribute('aria-activedescendant');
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
    if (promptEl) promptEl.setAttribute('aria-activedescendant', active.id);
    if (typeof active.scrollIntoView === 'function') active.scrollIntoView({ block: 'nearest' });
  }

  // Takes the `@` being typed out of the prompt, and adds the chosen path as a chip.
  function choose(path) {
    const mention = mentionAtCaret();
    if (mention && promptEl) {
      const value = promptEl.value;
      let end = promptEl.selectionStart;
      // One space is enough where the mention was.
      if (value.charAt(mention.start - 1) === ' ' && value.charAt(end) === ' ') end++;
      promptEl.value = value.slice(0, mention.start) + value.slice(end);
      promptEl.selectionStart = promptEl.selectionEnd = mention.start;
    }
    hideSuggestions();
    addContexts(['@' + path]);
    fitPrompt();
    if (promptEl) promptEl.focus();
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
    if (!dropdownEl || !promptEl) return;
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
    setActive(0);
  }

  function requestSuggestions() {
    clearTimeout(searchTimer);
    const mention = mentionAtCaret();
    if (!mention) {
      searchSeq++;
      hideSuggestions();
      return;
    }
    searchTimer = setTimeout(function () {
      searchSeq++;
      vscode.postMessage({ command: 'searchFiles', query: mention.query, requestId: searchSeq });
    }, 60);
  }

  // Up in an empty prompt brings back the transcript's requests, newest first,
  // each with its chips; Down goes forward again, and past the newest, back
  // to the chips that were there. Typing ends it (ADR-0028).
  let recallIndex = -1;
  let recallShown = '';
  let draftContexts = [];

  function entryContexts(entry) {
    try {
      return cleanContexts(JSON.parse(entry.getAttribute('data-contexts') || '[]'));
    } catch {
      return [];
    }
  }

  function earlierRequests() {
    const entries = responsesEl ? Array.prototype.slice.call(responsesEl.querySelectorAll('.entry[data-prompt]')) : [];
    return entries.reverse().map(function (entry) {
      return { prompt: entry.getAttribute('data-prompt') || '', contexts: entryContexts(entry) };
    });
  }

  function recalling() {
    return recallIndex >= 0 && Boolean(promptEl) && promptEl.value === recallShown;
  }

  function showRecalled(index, list) {
    if (index < 0) {
      recallIndex = -1;
      promptEl.value = '';
      state.contexts = draftContexts;
    } else {
      recallIndex = index;
      recallShown = list[index].prompt;
      promptEl.value = recallShown;
      state.contexts = list[index].contexts.slice();
    }
    promptEl.selectionStart = promptEl.selectionEnd = promptEl.value.length;
    fitPrompt();
    saveState();
    renderChips();
  }

  function recallOlder() {
    if (!promptEl || (promptEl.value !== '' && !recalling())) return false;
    const list = earlierRequests();
    if (recallIndex + 1 >= list.length) return recalling();
    if (recallIndex < 0) draftContexts = state.contexts.slice();
    showRecalled(recallIndex + 1, list);
    return true;
  }

  function recallNewer() {
    if (!recalling()) return false;
    showRecalled(recallIndex - 1, earlierRequests());
    return true;
  }

  function running() {
    return Boolean(liveEl) && !liveEl.classList.contains('hidden');
  }

  // Sends the prompt, its chips and the mode; whether the selection goes is
  // the chip's to say. An empty prompt is not sent, nor one while a request runs.
  function send() {
    if (!promptEl) return;
    if (running()) {
      announce('A request is running. Escape stops it.');
      return;
    }
    if (!promptEl.value.trim()) {
      promptEl.focus();
      return;
    }
    hideSuggestions();
    saveState();
    vscode.postMessage({
      command: 'runQuery',
      data: { prompt: state.prompt, contexts: state.contexts.slice(), mode: state.mode, selection: Boolean(selection.attached) }
    });
  }

  // The request started: its prompt and chips are in the transcript now.
  function clearComposer() {
    if (!promptEl) return;
    promptEl.value = '';
    state.contexts = [];
    recallIndex = -1;
    hideSuggestions();
    fitPrompt();
    saveState();
    renderChips();
  }

  if (promptEl) {
    promptEl.addEventListener('input', function () {
      fitPrompt();
      saveState();
      requestSuggestions();
    });
    promptEl.addEventListener('click', requestSuggestions);
    promptEl.addEventListener('blur', function () {
      setTimeout(hideSuggestions, 150);
    });
    promptEl.addEventListener('keydown', function (evt) {
      // An input method is still composing: its Enter is not ours.
      if (evt.isComposing || evt.keyCode === 229) return;
      if (suggestionsOpen()) {
        if (evt.key === 'ArrowDown') {
          evt.preventDefault();
          setActive(activeIndex + 1);
          return;
        }
        if (evt.key === 'ArrowUp') {
          evt.preventDefault();
          setActive(activeIndex - 1);
          return;
        }
        if ((evt.key === 'Enter' || evt.key === 'Tab') && activeIndex >= 0) {
          evt.preventDefault();
          choose(suggestionItems()[activeIndex].dataset.path);
          return;
        }
        if (evt.key === 'Escape') {
          // Closes the list only; it does not stop a request.
          evt.preventDefault();
          hideSuggestions();
          return;
        }
      }
      const modified = evt.ctrlKey || evt.metaKey || evt.altKey || evt.shiftKey;
      if (evt.key === 'Enter' && !evt.shiftKey && !evt.altKey) {
        if (evt.ctrlKey || evt.metaKey || sendWith === 'enter') {
          evt.preventDefault();
          send();
        }
      } else if (evt.key === 'ArrowUp' && !modified) {
        if (recallOlder()) evt.preventDefault();
      } else if (evt.key === 'ArrowDown' && !modified) {
        if (recallNewer()) evt.preventDefault();
      } else if (evt.key === 'Backspace' && !modified && promptEl.value === '') {
        if (removeLastChip()) evt.preventDefault();
      }
    });
  }

  // The @ button starts a mention at the caret, as typing @ does.
  if (addFileBtn && promptEl) {
    addFileBtn.addEventListener('click', function () {
      const value = promptEl.value;
      const start = typeof promptEl.selectionStart === 'number' ? promptEl.selectionStart : value.length;
      const end = typeof promptEl.selectionEnd === 'number' ? promptEl.selectionEnd : start;
      const before = value.slice(0, start);
      const insert = (before && !/\s$/.test(before) ? ' ' : '') + '@';
      promptEl.value = before + insert + value.slice(end);
      promptEl.focus();
      promptEl.selectionStart = promptEl.selectionEnd = before.length + insert.length;
      fitPrompt();
      saveState();
      requestSuggestions();
    });
  }

  if (form) {
    form.addEventListener('submit', function (event) {
      event.preventDefault();
      send();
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

  function stopRequest() {
    if (stopBtn) stopBtn.disabled = true;
    vscode.postMessage({ command: 'stop' });
  }

  if (stopBtn) stopBtn.addEventListener('click', stopRequest);

  // Escape stops the request in progress, wherever the focus is in the
  // sidebar, unless something nearer used it, as the file list does.
  document.addEventListener('keydown', function (evt) {
    if (evt.key !== 'Escape' || evt.defaultPrevented || !running()) return;
    evt.preventDefault();
    stopRequest();
  });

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
          saveState();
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
        // Edit prompt: the run's prompt and chips back in the composer.
        if (typeof message.prompt === 'string' && promptEl) {
          promptEl.value = message.prompt;
          state.contexts = cleanContexts(message.contexts);
          recallIndex = -1;
          fitPrompt();
          saveState();
          renderChips();
          promptEl.focus();
        }
        return;
      case 'hydrate':
        // The model, the mode and the send key. The prompt and the chips are
        // the sidebar's own state, so a hidden sidebar shown again keeps them.
        if (message.formState) {
          if (typeof message.formState.model === 'string' && message.formState.model) showModel(message.formState.model);
          if (message.formState.mode === 'ask' || message.formState.mode === 'edit') showMode(message.formState.mode);
          saveState();
        }
        if (message.sendWith) showSendWith(message.sendWith);
        return;
      case 'sendWith':
        showSendWith(message.value);
        return;
      case 'selection':
        // The selection the user added, and the one the editor has now (ADR-0028).
        selection = {
          attached: typeof message.attached === 'string' && message.attached ? message.attached : null,
          available: typeof message.available === 'string' && message.available ? message.available : null
        };
        renderChips();
        return;
      case 'addContexts':
        addContexts(message.contexts);
        return;
      case 'focusPrompt':
        if (promptEl) promptEl.focus();
        return;
      case 'sent':
        clearComposer();
        return;
      case 'model':
        if (typeof message.model === 'string') showModel(message.model);
        return;
      case 'mode':
        if (message.mode === 'ask' || message.mode === 'edit') {
          showMode(message.mode);
          saveState();
        }
        return;
      case 'fileMatches':
        if (message.requestId === searchSeq && mentionAtCaret()) {
          renderSuggestions(Array.isArray(message.items) ? message.items : []);
        }
        return;
    }
  });
})();

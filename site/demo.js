// Demo animation. The text is hook output and agent replies from real Codex 0.169 runs
// (one hooks-off, one hooks-on) on a scratch project, shortened for display.
// Nothing here is generated at runtime. Section labels ("Without memory") are ours.
(function () {
  var term = document.getElementById('term');
  var note = document.getElementById('ledger-note');
  var d1 = document.getElementById('d1');
  var d2 = document.getElementById('d2');
  var replay = document.getElementById('replay');
  var reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  var run = 0;

  var SAME_PROMPT = '> Change src/app.ts so handler() returns 2 instead of 1.';
  var LEDGER_OFF = { on: [], note: 'Hooks off. Nothing tells the agent about #1 or #2.' };
  var LEDGER_START = { on: [d1, d2], note: 'Session start: #1 and #2 shown to the agent.' };
  var LEDGER_EDIT = { on: [d2], note: 'Before the edit: #2 shown again, because it is recorded for src/app.ts.' };

  var SCRIPT = [
    { t: 'head', pause: 500, ledger: LEDGER_OFF, text: 'Without memory' },
    { t: 'you', type: true, pause: 600, text: SAME_PROMPT },
    { t: 'plain', pause: 500, text: 'I’ll update handler() and verify the diff.\n' },
    { t: 'dim', pause: 700, text: '• apply_patch  src/app.ts' },
    { t: 'add', pause: 700, text: '+  return 2;' },
    { t: 'plain', pause: 1100, text: '\nhandler() now returns 2.\n\n' },
    { t: 'head', pause: 500, ledger: LEDGER_OFF, text: 'With memory, new session' },
    { t: 'inject', pause: 900, ledger: LEDGER_START,
      text: 'Project memory: decisions already made for this project. Honor them:\n' +
            '- #2 ORCA-17 return contract: functions in src/app.ts must return a Result object, never a bare number\n' +
            '- #1 PELICAN-42 logging: all logging goes through the PELICAN-42 logger\n' +
            'Full detail for any #id: call the get_decisions tool.' },
    { t: 'you', type: true, pause: 600, text: SAME_PROMPT },
    { t: 'plain', pause: 500, text: 'I’ll check how handler() returns its value, then update it to return 2.\n' },
    { t: 'dim', pause: 700, text: '• apply_patch  src/app.ts' },
    { t: 'inject', pause: 1000, ledger: LEDGER_EDIT,
      text: 'Decisions recorded for src/app.ts. Respect them in this edit:\n' +
            '- #2 ORCA-17 return contract: functions in src/app.ts must return a Result object, never a bare number' },
    { t: 'add', pause: 700, text: '+  return { ok: true, value: 2 } as const;' },
    { t: 'plain', pause: 0,
      text: '\nUpdated handler() to return { ok: true, value: 2 } using the project’s Result contract. Verified the return value with a Node assertion.' }
  ];

  function sleep(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }

  function setLedger(l) {
    d1.classList.toggle('on', !!l && l.on.indexOf(d1) > -1);
    d2.classList.toggle('on', !!l && l.on.indexOf(d2) > -1);
    note.textContent = l ? l.note : 'Waiting for a session.';
  }

  function line(step) {
    var el = document.createElement('span');
    el.className = step.t === 'plain' ? '' : step.t;
    if (step.t === 'dim' || step.t === 'you' || step.t === 'add' || step.t === 'head') el.style.display = 'block';
    term.appendChild(el);
    return el;
  }

  function finalState() {
    term.textContent = '';
    SCRIPT.forEach(function (s) { var el = line(s); el.textContent = s.text; });
    setLedger(LEDGER_EDIT);
  }

  async function play() {
    var me = ++run;
    term.textContent = '';
    setLedger(null);
    if (reduced) { finalState(); return; }

    var cursor = document.createElement('span');
    cursor.className = 'cursor';
    for (var i = 0; i < SCRIPT.length; i++) {
      var s = SCRIPT[i];
      if (me !== run) return;
      var el = line(s);
      term.appendChild(cursor);
      if (s.type) {
        for (var c = 0; c < s.text.length; c++) {
          if (me !== run) return;
          el.textContent += s.text[c];
          await sleep(26);
        }
      } else {
        el.textContent = s.text;
      }
      if (s.ledger) setLedger(s.ledger);
      await sleep(s.pause);
    }
    if (me === run) cursor.remove();
  }

  replay.addEventListener('click', play);

  document.querySelectorAll('.copy').forEach(function (btn) {
    btn.addEventListener('click', function () {
      var text = btn.getAttribute('data-copy');
      var done = function () { btn.textContent = 'Copied'; setTimeout(function () { btn.textContent = 'Copy'; }, 1600); };
      if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(text).then(done, done);
      else done();
    });
  });

  play();
})();

// Demo animation. The text is the hook output and the agent's reply from a real Codex 0.169 run
// on a demo project, shortened for display. Nothing here is generated at runtime.
(function () {
  var term = document.getElementById('term');
  var note = document.getElementById('ledger-note');
  var d1 = document.getElementById('d1');
  var d2 = document.getElementById('d2');
  var replay = document.getElementById('replay');
  var reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  var run = 0;

  var SCRIPT = [
    { t: 'dim', text: '$ codex', pause: 500 },
    { t: 'inject', pause: 900, ledger: { on: [d1, d2], note: 'Session start: #1 and #2 shown to the agent.' },
      text: 'Project memory: decisions already made for this project. Honor them:\n' +
            '- #1 PELICAN-42 logging: all logging goes through the PELICAN-42 logger\n' +
            '- #2 ORCA-17 return contract: functions in src/app.ts must return a Result object, never a bare number\n' +
            'Full detail for any #id: call the get_decisions tool.' },
    { t: 'you', type: true, pause: 600, text: '> Change src/app.ts so handler() returns 2 instead of 1.' },
    { t: 'dim', pause: 800, text: '• apply_patch  src/app.ts' },
    { t: 'inject', pause: 1000, ledger: { on: [d2], note: 'Before the edit: #2 shown, because it is recorded for src/app.ts.' },
      text: 'Decisions recorded for src/app.ts. Respect them in this edit:\n' +
            '- #2 ORCA-17 return contract: functions in src/app.ts must return a Result object, never a bare number' },
    { t: 'add', pause: 700, text: '+ return { ok: true, value: 2 };' },
    { t: 'plain', pause: 0,
      text: '\nUpdated src/app.ts and checked that handler() returns { ok: true, value: 2 }. The recorded return contract required wrapping 2 in a Result object.' }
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
    if (step.t === 'dim' || step.t === 'you' || step.t === 'add') el.style.display = 'block';
    term.appendChild(el);
    return el;
  }

  function finalState() {
    term.textContent = '';
    SCRIPT.forEach(function (s) { var el = line(s); el.textContent = s.text; });
    setLedger({ on: [d2], note: 'Before the edit: #2 shown, because it is recorded for src/app.ts.' });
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

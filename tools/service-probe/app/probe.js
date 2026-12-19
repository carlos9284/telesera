(function () {
  'use strict';
  var result = document.getElementById('result'), button = document.getElementById('run');
  var bridge, timer;
  function finish(text) {
    clearTimeout(timer);
    result.textContent = text;
    button.disabled = false;
    button.focus();
    if (bridge) { try { bridge.cancel(); } catch (_) {} bridge = null; }
  }
  function run() {
    if (button.disabled) return;
    button.disabled = true;
    result.textContent = 'Comprobando servicio...';
    if (typeof PalmServiceBridge !== 'function') { finish('PalmServiceBridge no disponible'); return; }
    try {
      bridge = new PalmServiceBridge();
      bridge.onservicecallback = function (raw) {
        try { finish(JSON.stringify(JSON.parse(raw), null, 2)); } catch (_) { finish(String(raw)); }
      };
      timer = setTimeout(function () { finish('No hubo respuesta del servicio'); }, 12000);
      bridge.call('luna://it.ennio.telesera.probe.service/probe', '{}');
    } catch (e) { finish(String(e)); }
  }
  button.onclick = run;
  document.addEventListener('keydown', function(e) { if (e.keyCode === 461 || e.keyCode === 27) { e.preventDefault(); window.close(); } });
  run();
}());

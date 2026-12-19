(function () {
  'use strict';
  var result = document.getElementById('result'), button = document.getElementById('run');
  var service = 'luna://it.ennio.telesera.probe.service/';
  function call(method, callback) {
    var bridge, timer, done = false;
    function finish(raw) {
      if (done) return;
      done = true;
      clearTimeout(timer);
      if (bridge) { try { bridge.cancel(); } catch (_) {} }
      callback(raw);
    }
    try {
      bridge = new PalmServiceBridge();
      bridge.onservicecallback = function (raw) {
        try { finish(JSON.parse(raw)); } catch (_) { finish(String(raw)); }
      };
      timer = setTimeout(function () { finish({error:'Sin respuesta'}); }, 10000);
      bridge.call(service + method, '{}');
    } catch (e) { finish({error:String(e)}); }
  }
  function run() {
    if (button.disabled) return;
    button.disabled = true;
    result.textContent = 'Comprobando ping publico y probe privado...';
    call('ping', function(ping) {
      result.textContent = 'PING: ' + JSON.stringify(ping) + '\nPROBE: comprobando...';
      call('probe', function(probe) {
        result.textContent = 'PING: ' + JSON.stringify(ping) + '\nPROBE: ' + JSON.stringify(probe, null, 2);
        button.disabled = false;
        button.focus();
      });
    });
  }
  button.onclick = run;
  document.addEventListener('keydown', function(e) { if (e.keyCode === 461 || e.keyCode === 27) { e.preventDefault(); window.close(); } });
  run();
}());

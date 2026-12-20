(function () {
  'use strict';
  var label = document.getElementById('state'), retry = document.getElementById('retry');
  var bridge, timer, pending = false, entering = false;
  var errors = {
    CALLER_DENIED:'webOS no ha confirmado la identidad de la aplicacion.',
    CONFIG_REQUIRED:'Falta preparar la configuracion local de Telegram.',
    STORAGE_UNSAFE:'El almacenamiento privado no tiene los permisos correctos.',
    ENGINE_BUSY:'El motor se esta iniciando o deteniendo. Reintenta en unos segundos.',
    PORT_BUSY:'El puerto local 3191 esta ocupado. Espera y reintenta.',
    ACTIVITY_FAILED:'No se pudo mantener activo el servicio de webOS.',
    ACTIVITY_UNSUPPORTED:'La biblioteca de servicios no admite la actividad local de esta version.',
    ENGINE_START_FAILED:'El motor no pudo arrancar.',
    START_TIMEOUT:'El motor ha tardado demasiado en arrancar.'
  };
  function finish(message) {
    clearTimeout(timer);
    pending = false;
    if (bridge) { try { bridge.cancel(); } catch (_) {} bridge = null; }
    label.textContent = message;
    retry.hidden = false;
    retry.focus();
  }
  function start() {
    if (pending || entering) return;
    pending = true; retry.hidden = true; label.textContent = 'Iniciando el motor local...';
    try {
      if (typeof PalmServiceBridge !== 'function') { finish('Servicio Luna no disponible.'); return; }
      bridge = new PalmServiceBridge();
      bridge.onservicecallback = function (raw) {
        if (!pending) return;
        try {
          var result = JSON.parse(raw);
          if (!result.returnValue) { finish(errors[result.code] || 'No se pudo comunicar con el servicio. Revisa los permisos de Luna.'); return; }
          if (result.port !== 3191 || !/^[a-f0-9]{64}$/.test(result.token || '')) { finish('Respuesta del servicio no valida.'); return; }
          entering = true; pending = false; clearTimeout(timer);
          if (bridge) { try { bridge.cancel(); } catch (_) {} bridge = null; }
          var lang = window.TeleseraI18n ? window.TeleseraI18n.locale : 'es';
          location.replace('http://127.0.0.1:3191/?autonomous=1&lang=' + encodeURIComponent(lang) + '#token=' + result.token);
        } catch (_) { finish('Respuesta del servicio no valida.'); }
      };
      timer = setTimeout(function () { finish('No hubo respuesta del servicio.'); }, 22000);
      bridge.call('luna://it.ennio.telesera.autonomous.service/start','{}');
    } catch (_) { finish('No se pudo iniciar el servicio.'); }
  }
  retry.onclick = start;
  document.addEventListener('keydown', function(e) { if (e.keyCode === 461 || e.keyCode === 27) { e.preventDefault(); window.close(); } });
  start();
}());

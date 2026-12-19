/* Node.js 0.12 compatible. No real account, no caller-supplied paths or commands. */
'use strict';
var fs = require('fs'), path = require('path'), http = require('http');
var net = require('net'), crypto = require('crypto'), spawn = require('child_process').spawn;

module.exports = function (service, engine) {
  var busy = false, active = null;
  process.on('exit', function () {
    if (active) { try { active.kill('SIGKILL'); } catch (_) {} }
  });

  function get(port, resource, token, callback) {
    var req, timer, done = false;
    function finish(err, result) {
      if (done) return;
      done = true; clearTimeout(timer); callback(err, result);
    }
    try {
      var headers = token ? {Authorization:'Bearer ' + token} : {};
      req = http.get({hostname:'127.0.0.1',port:port,path:resource,headers:headers,agent:false}, function (res) {
        var body = '';
        res.setEncoding('utf8');
        res.on('data', function (chunk) { if (body.length < 65536) body += chunk; });
        res.on('error', function (e) { finish(e.code || 'HTTP_ERROR'); });
        res.on('end', function () { finish(null,{status:res.statusCode,body:body}); });
      });
      req.on('error',function(e) { finish(e.code || 'HTTP_ERROR'); });
      timer = setTimeout(function () { finish('HTTP_TIMEOUT'); req.abort(); }, 2000);
    } catch (e) { finish(e.code || 'HTTP_ERROR'); }
  }

  service.register('smoke', function (message) {
    if (busy) { message.respond({returnValue:false,errorText:'Test already running'}); return; }
    busy = true;
    var report = {returnValue:false,version:'0.1.3',test:'local-http',noAccountSession:true};
    var child, reserve, temp, deadline, killTimer, stdout = '', stopping = false, finished = false, closed = false;
    var token = crypto.randomBytes(32).toString('hex');
    function finish() {
      if (finished) return;
      finished = true; clearTimeout(deadline); clearTimeout(killTimer);
      active = null;
      var errors = [];
      if (temp) {
        ['config.json','data/session.json','data/session.new'].forEach(function (name) {
          try { fs.unlinkSync(path.join(temp,name)); } catch (e) { if (e.code !== 'ENOENT') errors.push(e.code || 'ERROR'); }
        });
        ['data',''].forEach(function (name) {
          try { fs.rmdirSync(path.join(temp,name)); } catch (e) { if (e.code !== 'ENOENT') errors.push(e.code || 'ERROR'); }
        });
      }
      report.cleanup = errors.length ? errors.join(',') : 'OK';
      report.returnValue = !report.error && report.engineStarted === true && report.uiStatus === 200 && report.uiHasSearchButton === true && report.apiWithoutToken === 401 && report.apiWithToken === 404 && report.sessionMode === '600' && report.cleanup === 'OK' && report.engineStopped === true;
      busy = false;
      message.respond(report);
    }
    function stop(error) {
      if (stopping || finished) return;
      stopping = true;
      if (error) report.error = error;
      if (reserve) { try { reserve.close(); } catch (_) {} reserve = null; }
      if (!child || closed) { finish(); return; }
      try { child.kill('SIGINT'); } catch (_) {}
      killTimer = setTimeout(function () {
        if (!closed) { report.forcedStop = true; try { child.kill('SIGKILL'); } catch (_) {} }
      }, 2000);
    }
    function checks(port) {
      get(port,'/index.html',null,function (err,res) {
        if (stopping) return;
        if (err) { stop('UI: '+err); return; }
        report.uiStatus = res.status;
        report.uiHasSearchButton = res.body.indexOf('search-button') !== -1;
        get(port,'/api/status',null,function(err2,res2) {
          if (stopping) return;
          if (err2) { stop('API: '+err2); return; }
          report.apiWithoutToken = res2.status;
          // Use a nonexistent API route to test authentication without invoking Telegram.
          get(port,'/api/__telesera_local_probe__',token,function(err3,res3) {
            if (stopping) return;
            if (err3) { stop('Token: '+err3); return; }
            report.apiWithToken = res3.status;
            try { report.sessionMode = (fs.statSync(path.join(temp,'data','session.json')).mode & 511).toString(8); }
            catch(e) { report.sessionMode = e.code || 'ERROR'; }
            stop();
          });
        });
      });
    }
    function start(port) {
      if (stopping) return;
      try {
        var candidate = '/media/internal/.telesera-smoke-' + crypto.randomBytes(16).toString('hex');
        fs.mkdirSync(candidate,448); temp = candidate;
        fs.mkdirSync(path.join(temp,'data'),448);
        var config = path.join(temp,'config.json');
        // Synthetic credentials only. Background transport maintenance may contact Telegram.
        fs.writeFileSync(config,JSON.stringify({api_id:1,api_hash:'00000000000000000000000000000000',token:token,data_dir:path.join(temp,'data'),ui_dir:path.join(__dirname,'ui'),port:port}),{mode:384,flag:'wx'});
        child = spawn(engine,['--config',config],{stdio:['ignore','pipe','pipe']});
        active = child;
        child.stderr.on('data',function () {}); // Never expose process output or local token.
        child.stdout.on('data',function (data) {
          if (stopping || report.engineStarted) return;
          stdout = (stdout+String(data)).slice(-4096);
          if (stdout.indexOf('ready on loopback:'+port) !== -1) {
            report.engineStarted = true; report.testPort = port; checks(port);
          }
        });
        child.on('error',function (e) {
          closed = true; report.engineStopped = true;
          if (!stopping) stop(e.code || 'SPAWN_ERROR');
          finish();
        });
        child.on('close',function (code,signal) {
          closed = true; report.engineStopped = true; report.exitCode = code;
          if (signal) report.exitSignal = signal;
          if (!stopping) stop('Engine exited before test completed');
          finish();
        });
      } catch (e) { stop(e.code || 'START_ERROR'); }
    }
    deadline = setTimeout(function () { stop('Local test deadline exceeded'); },10000);
    try {
      reserve = net.createServer();
      reserve.on('error',function (e) { stop(e.code || 'PORT_ERROR'); });
      reserve.listen(0,'127.0.0.1',function () {
        if (stopping) return;
        var port = reserve.address().port;
        reserve.close(function () { reserve = null; start(port); });
      });
    } catch (e) { stop(e.code || 'PORT_ERROR'); }
  });
};

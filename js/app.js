/* =====================================================================
   SpeechExplorer — logica applicativa
   Tutto client-side, nessun backend: riconoscimento vocale (Web Speech
   API), classificazione parole per categoria, diarizzazione euristica
   (pitch/energia via Web Audio API), cronologia su localStorage,
   pubblicazione MQTT via WebSocket (mqtt.js).
   ===================================================================== */

(function () {
  'use strict';

  /* ------------------------------------------------------------------
     Costanti e default
     ------------------------------------------------------------------ */
  const STORAGE_SETTINGS_KEY = 'se_settings_v1';
  const STORAGE_HISTORY_KEY = 'se_history_v1';
  const MAX_HISTORY_SESSIONS = 50;
  const MAX_UNLIMITED_SECONDS = 2 * 60 * 60; // hard cap 2 ore
  const SPEAKER_COLORS = ['#cfa650', '#c81c37', '#5c8fd6', '#5fd97a', '#c77dd6', '#e0b23c', '#6fd0c8', '#e08a5f'];

  const DEFAULT_SETTINGS = {
    noiseSuppression: true,
    micSensitivity: 15,
    lang: 'it-IT',
    audio: {
      deviceId: '',        // '' = microfono predefinito di sistema
      inputGain: 1,        // moltiplicatore 1×–10× applicato prima dell'analisi
      monitorEnabled: false,
      monitorVolume: 50
    },
    categories: [
      { id: 'numeri', name: 'Numeri', color: '#cfa650', keywords: ['zero', 'uno', 'due', 'tre', 'quattro', 'cinque', 'sei', 'sette', 'otto', 'nove', 'dieci'] },
      { id: 'comandi', name: 'Comandi', color: '#c81c37', keywords: ['avvia', 'ferma', 'stop', 'vai', 'apri', 'chiudi', 'conferma', 'annulla', 'attenzione', 'allarme'] },
      { id: 'luoghi', name: 'Luoghi', color: '#5c8fd6', keywords: ['roma', 'milano', 'londra', 'ufficio', 'casa', 'base'] }
    ],
    mqtt: {
      host: 'broker.hivemq.com',
      port: 8884,
      path: '/mqtt',
      tls: true,
      username: '',
      password: '',
      topic: 'speechexplorer/eventi',
      triggerKeywords: [],
      triggerSource: 'any'
    }
  };

  function uid() { return Math.random().toString(36).slice(2) + Date.now().toString(36); }
  function normalizeWord(w) { return (w || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]/g, ''); }
  function clone(o) { return JSON.parse(JSON.stringify(o)); }
  function pad2(n) { return String(n).padStart(2, '0'); }

  /* ------------------------------------------------------------------
     Stato applicativo
     ------------------------------------------------------------------ */
  let settings = loadSettings();

  const session = freshSessionState();

  function freshSessionState() {
    return {
      active: false,
      startedAt: null,
      unlimited: false,
      durationMinutes: 10,
      remainingSeconds: 0,
      elapsedSeconds: 0,
      timerHandle: null,
      pitchSampleHandle: null,
      recognition: null,
      audioCtx: null,
      analyser: null,
      micStream: null,
      inputGainNode: null,
      monitorGainNode: null,
      recogDestination: null,
      feedbackHotSince: 0,
      feedbackTripped: false,
      pitchBuffer: [], // {pitch, energy, t}
      speakers: [], // {id,name,color,pitchAvg,energyAvg,count}
      lastSpeaker: null,
      words: [],
      mqttEvents: [],
      restartGuard: false
    };
  }

  const mqttState = { client: null, status: 'off', lastError: '', attempts: 0, watchdog: null };

  /* ------------------------------------------------------------------
     Persistenza impostazioni
     ------------------------------------------------------------------ */
  function loadSettings() {
    try {
      const raw = localStorage.getItem(STORAGE_SETTINGS_KEY);
      if (!raw) return clone(DEFAULT_SETTINGS);
      const parsed = JSON.parse(raw);
      return Object.assign(clone(DEFAULT_SETTINGS), parsed, {
        categories: Array.isArray(parsed.categories) && parsed.categories.length ? parsed.categories : clone(DEFAULT_SETTINGS.categories),
        mqtt: Object.assign(clone(DEFAULT_SETTINGS.mqtt), parsed.mqtt || {}),
        audio: Object.assign(clone(DEFAULT_SETTINGS.audio), parsed.audio || {})
      });
    } catch (e) {
      return clone(DEFAULT_SETTINGS);
    }
  }
  function saveSettings() { localStorage.setItem(STORAGE_SETTINGS_KEY, JSON.stringify(settings)); }

  /* ------------------------------------------------------------------
     Persistenza cronologia
     ------------------------------------------------------------------ */
  function loadHistory() {
    try { return JSON.parse(localStorage.getItem(STORAGE_HISTORY_KEY)) || []; } catch (e) { return []; }
  }
  function saveHistorySession(entry) {
    const hist = loadHistory();
    hist.unshift(entry);
    while (hist.length > MAX_HISTORY_SESSIONS) hist.pop();
    localStorage.setItem(STORAGE_HISTORY_KEY, JSON.stringify(hist));
  }

  /* ------------------------------------------------------------------
     DOM refs
     ------------------------------------------------------------------ */
  const $ = (id) => document.getElementById(id);
  const el = {
    durationSelect: $('durationSelect'),
    btnStart: $('btnStart'),
    btnStop: $('btnStop'),
    timerDisplay: $('timerDisplay'),
    micLevel: $('micLevel').querySelector('i'),
    recStatus: $('recStatus'),
    transcriptList: $('transcriptList'),
    emptyHint: $('emptyHint'),
    interimLine: $('interimLine'),
    gunBarrel: $('gunBarrel'),
    btnHistory: $('btnHistory'),
    btnSettings: $('btnSettings'),
    settingsOverlay: $('settingsOverlay'),
    historyOverlay: $('historyOverlay'),
    categoryList: $('categoryList'),
    btnAddCategory: $('btnAddCategory'),
    setNoiseSuppression: $('setNoiseSuppression'),
    setMicSensitivity: $('setMicSensitivity'),
    setMicSensitivityOut: $('setMicSensitivityOut'),
    setLang: $('setLang'),
    setAudioDevice: $('setAudioDevice'), btnRefreshDevices: $('btnRefreshDevices'), deviceHint: $('deviceHint'),
    setInputGain: $('setInputGain'), setInputGainOut: $('setInputGainOut'),
    setMonitorEnabled: $('setMonitorEnabled'),
    setMonitorVolume: $('setMonitorVolume'), setMonitorVolumeOut: $('setMonitorVolumeOut'),
    mqttHost: $('mqttHost'), mqttPort: $('mqttPort'), mqttPath: $('mqttPath'), mqttTls: $('mqttTls'),
    mqttUser: $('mqttUser'), mqttPass: $('mqttPass'), mqttTopic: $('mqttTopic'),
    btnMqttConnect: $('btnMqttConnect'), btnMqttDisconnect: $('btnMqttDisconnect'), mqttStatus: $('mqttStatus'),
    mqttTriggerKeywords: $('mqttTriggerKeywords'), mqttTriggerSource: $('mqttTriggerSource'),
    btnSaveSettings: $('btnSaveSettings'), btnResetSettings: $('btnResetSettings'),
    historyList: $('historyList'), btnClearHistory: $('btnClearHistory'),
    categoryRowTpl: $('categoryRowTpl')
  };

  let selectedMinutes = 10; // default UI selection, reset every new session

  /* ------------------------------------------------------------------
     Overlay open/close
     ------------------------------------------------------------------ */
  document.querySelectorAll('[data-close]').forEach((btn) => {
    btn.addEventListener('click', () => { $(btn.dataset.close).hidden = true; });
  });
  el.btnSettings.addEventListener('click', () => { renderSettingsForm(); el.settingsOverlay.hidden = false; });
  el.btnHistory.addEventListener('click', () => { renderHistory(); el.historyOverlay.hidden = false; });

  /* ------------------------------------------------------------------
     Selettore durata
     ------------------------------------------------------------------ */
  el.durationSelect.addEventListener('click', (ev) => {
    const btn = ev.target.closest('.chip');
    if (!btn || session.active) return;
    el.durationSelect.querySelectorAll('.chip').forEach((c) => c.classList.remove('active'));
    btn.classList.add('active');
    selectedMinutes = parseInt(btn.dataset.mins, 10);
  });

  /* ------------------------------------------------------------------
     Categorie: render form impostazioni
     ------------------------------------------------------------------ */
  function renderSettingsForm() {
    el.setNoiseSuppression.checked = settings.noiseSuppression;
    el.setMicSensitivity.value = settings.micSensitivity;
    el.setMicSensitivityOut.textContent = settings.micSensitivity + '%';
    el.setLang.value = settings.lang;

    el.setInputGain.value = settings.audio.inputGain;
    el.setInputGainOut.textContent = Number(settings.audio.inputGain).toFixed(1) + '×';
    el.setMonitorEnabled.checked = settings.audio.monitorEnabled;
    el.setMonitorVolume.value = settings.audio.monitorVolume;
    el.setMonitorVolumeOut.textContent = settings.audio.monitorVolume + '%';
    populateDeviceSelect();

    el.categoryList.innerHTML = '';
    settings.categories.forEach((cat) => addCategoryRow(cat));

    el.mqttHost.value = settings.mqtt.host;
    el.mqttPort.value = settings.mqtt.port;
    el.mqttPath.value = settings.mqtt.path;
    el.mqttTls.checked = settings.mqtt.tls;
    el.mqttUser.value = settings.mqtt.username;
    el.mqttPass.value = settings.mqtt.password;
    el.mqttTopic.value = settings.mqtt.topic;
    el.mqttTriggerKeywords.value = settings.mqtt.triggerKeywords.join(', ');

    refreshSpeakerSourceOptions();
    el.mqttTriggerSource.value = settings.mqtt.triggerSource;

    updateMqttStatusUI();
  }

  function addCategoryRow(cat) {
    const frag = el.categoryRowTpl.content.cloneNode(true);
    const row = frag.querySelector('.category-row');
    row.dataset.id = cat.id;
    row.querySelector('.cat-color').value = cat.color;
    row.querySelector('.cat-name').value = cat.name;
    row.querySelector('.cat-keywords').value = cat.keywords.join(', ');
    row.querySelector('.cat-remove').addEventListener('click', () => row.remove());
    el.categoryList.appendChild(row);
  }

  el.btnAddCategory.addEventListener('click', () => {
    addCategoryRow({ id: uid(), name: '', color: '#cfa650', keywords: [] });
  });

  el.setMicSensitivity.addEventListener('input', () => {
    el.setMicSensitivityOut.textContent = el.setMicSensitivity.value + '%';
  });

  /* ------------------------------------------------------------------
     Sorgente audio: enumerazione dispositivi e amplificazione
     ------------------------------------------------------------------ */
  let knownInputDevices = [];

  // I comandi audio agiscono in tempo reale mentre li muovi: senza riscontro
  // immediato regolare amplificazione e volume sarebbe alla cieca. «Salva
  // impostazioni» resta ciò che li rende permanenti.
  el.setInputGain.addEventListener('input', () => {
    const g = parseFloat(el.setInputGain.value);
    el.setInputGainOut.textContent = g.toFixed(1) + '×';
    settings.audio.inputGain = g;
    if (session.inputGainNode) session.inputGainNode.gain.value = g;
  });

  el.setMonitorVolume.addEventListener('input', () => {
    el.setMonitorVolumeOut.textContent = el.setMonitorVolume.value + '%';
    settings.audio.monitorVolume = parseInt(el.setMonitorVolume.value, 10);
    applyMonitorVolume();
  });

  el.setMonitorEnabled.addEventListener('change', () => {
    settings.audio.monitorEnabled = el.setMonitorEnabled.checked;
    // Un nuovo tentativo di ascolto azzera il blocco anti-innesco.
    session.feedbackTripped = false;
    applyMonitorVolume();
  });

  el.btnRefreshDevices.addEventListener('click', async () => {
    el.deviceHint.textContent = 'Rilevamento in corso…';
    try {
      // Senza un permesso microfono gia concesso i dispositivi risultano
      // anonimi: chiediamolo qui, cosi l'elenco mostra i nomi reali.
      const probe = await navigator.mediaDevices.getUserMedia({ audio: true });
      probe.getTracks().forEach((t) => t.stop());
    } catch (e) {
      el.deviceHint.textContent = 'Permesso microfono negato: impossibile elencare i dispositivi.';
      return;
    }
    await refreshDeviceList();
  });

  async function refreshDeviceList() {
    if (!navigator.mediaDevices || !navigator.mediaDevices.enumerateDevices) {
      el.deviceHint.textContent = 'Questo browser non permette di scegliere la sorgente audio.';
      return;
    }
    try {
      const devices = await navigator.mediaDevices.enumerateDevices();
      knownInputDevices = devices.filter((d) => d.kind === 'audioinput');
      populateDeviceSelect();
      const named = knownInputDevices.filter((d) => d.label).length;
      el.deviceHint.textContent = knownInputDevices.length
        ? knownInputDevices.length + ' sorgenti rilevate' + (named ? '' : ' (nomi non disponibili finché non concedi il microfono)')
        : 'Nessuna sorgente audio rilevata.';
    } catch (e) {
      el.deviceHint.textContent = 'Rilevamento non riuscito: ' + e.message;
    }
  }

  function populateDeviceSelect() {
    const sel = el.setAudioDevice;
    const wanted = settings.audio.deviceId;
    sel.innerHTML = '<option value="">Predefinito di sistema</option>';
    knownInputDevices.forEach((d, i) => {
      const opt = document.createElement('option');
      opt.value = d.deviceId;
      opt.textContent = d.label || ('Sorgente ' + (i + 1));
      sel.appendChild(opt);
    });
    // Se il dispositivo salvato non e piu collegato lasciamo selezionato il
    // predefinito, ma non cancelliamo la preferenza: potrebbe tornare.
    sel.value = Array.from(sel.options).some((o) => o.value === wanted) ? wanted : '';
  }

  if (navigator.mediaDevices && navigator.mediaDevices.addEventListener) {
    navigator.mediaDevices.addEventListener('devicechange', () => { refreshDeviceList(); });
  }

  el.btnSaveSettings.addEventListener('click', () => {
    settings.noiseSuppression = el.setNoiseSuppression.checked;
    settings.micSensitivity = parseInt(el.setMicSensitivity.value, 10);
    settings.lang = el.setLang.value;

    settings.audio.deviceId = el.setAudioDevice.value;
    settings.audio.inputGain = parseFloat(el.setInputGain.value);
    settings.audio.monitorEnabled = el.setMonitorEnabled.checked;
    settings.audio.monitorVolume = parseInt(el.setMonitorVolume.value, 10);

    settings.categories = Array.from(el.categoryList.querySelectorAll('.category-row')).map((row) => ({
      id: row.dataset.id || uid(),
      name: row.querySelector('.cat-name').value.trim() || 'Categoria',
      color: row.querySelector('.cat-color').value,
      keywords: row.querySelector('.cat-keywords').value.split(',').map((s) => normalizeWord(s.trim())).filter(Boolean)
    }));

    readMqttFormIntoSettings();

    saveSettings();
    el.settingsOverlay.hidden = true;
  });

  el.btnResetSettings.addEventListener('click', () => {
    if (!confirm('Ripristinare tutte le impostazioni ai valori di default?')) return;
    settings = clone(DEFAULT_SETTINGS);
    saveSettings();
    renderSettingsForm();
  });

  /* ------------------------------------------------------------------
     MQTT
     ------------------------------------------------------------------ */
  function setMqttStatus(status, errMsg) {
    mqttState.status = status;
    mqttState.lastError = errMsg || '';
    updateMqttStatusUI();
  }

  function updateMqttStatusUI() {
    const dotClass = { off: 'dot-off', connecting: 'dot-connecting', on: 'dot-on', error: 'dot-error' }[mqttState.status] || 'dot-off';
    const label = {
      off: 'Non connesso',
      connecting: 'Connessione in corso…',
      on: 'Connesso — ' + describeMqttTrigger(),
      error: 'Errore: ' + mqttState.lastError
    }[mqttState.status];
    el.mqttStatus.className = 'mqtt-status' + (mqttState.status === 'error' ? ' is-error' : '');
    el.mqttStatus.innerHTML = '<i class="dot ' + dotClass + '"></i> <span></span>';
    el.mqttStatus.querySelector('span').textContent = label;
    el.btnMqttConnect.hidden = mqttState.status === 'on' || mqttState.status === 'connecting';
    el.btnMqttDisconnect.hidden = !(mqttState.status === 'on' || mqttState.status === 'connecting');
  }

  // Un browser parla MQTT solo incapsulato in WebSocket: le porte TCP native
  // non sono raggiungibili e il tentativo scadrebbe senza spiegazioni.
  const MQTT_TCP_PORTS = { 1883: 'MQTT su TCP in chiaro', 8883: 'MQTT su TCP con TLS' };
  const MQTT_WILDCARD = '*';

  // L'asterisco sopravvive alla normalizzazione, che altrimenti lo
  // eliminerebbe insieme a ogni altro carattere non alfanumerico.
  function parseTriggerKeywords(raw) {
    return (raw || '').split(',')
      .map((s) => s.trim())
      .map((s) => (s === MQTT_WILDCARD ? MQTT_WILDCARD : normalizeWord(s)))
      .filter(Boolean);
  }

  // Usata sia da «Salva impostazioni» sia da «Connetti»: senza, chi compila i
  // campi e preme solo Connetti resta con i filtri vuoti e non invia nulla.
  function readMqttFormIntoSettings() {
    settings.mqtt.host = el.mqttHost.value.trim() || DEFAULT_SETTINGS.mqtt.host;
    settings.mqtt.port = parseInt(el.mqttPort.value, 10) || DEFAULT_SETTINGS.mqtt.port;
    settings.mqtt.path = normalizeMqttPath(el.mqttPath.value);
    settings.mqtt.tls = el.mqttTls.checked;
    settings.mqtt.username = el.mqttUser.value;
    settings.mqtt.password = el.mqttPass.value;
    settings.mqtt.topic = el.mqttTopic.value.trim() || DEFAULT_SETTINGS.mqtt.topic;
    settings.mqtt.triggerKeywords = parseTriggerKeywords(el.mqttTriggerKeywords.value);
    settings.mqtt.triggerSource = el.mqttTriggerSource.value;
  }

  // Riassume cosa verrà effettivamente inviato: senza questo, una regola non
  // configurata produce solo silenzio e sembra un guasto.
  function describeMqttTrigger() {
    const kws = settings.mqtt.triggerKeywords;
    const src = settings.mqtt.triggerSource;
    const speaker = src === 'any' ? null : (session.speakers.find((s) => s.id === src) || {}).name || 'una voce specifica';
    const from = speaker ? ' di ' + speaker : '';
    if (kws.includes(MQTT_WILDCARD)) return 'invio per ogni parola' + from;
    if (kws.length) return 'invio per ' + kws.length + (kws.length === 1 ? ' parola chiave' : ' parole chiave') + from;
    if (speaker) return 'invio per ogni parola' + from;
    return 'nessun invio: indica delle parole chiave, oppure * per tutte';
  }

  // «mqtt» invece di «/mqtt» è una svista evidente: la correggiamo in silenzio.
  // Un valore con protocollo passa intatto, perché va spiegato, non aggiustato.
  function normalizeMqttPath(raw) {
    const v = (raw || '').trim();
    if (!v) return DEFAULT_SETTINGS.mqtt.path;
    if (/:\/\//.test(v)) return v;
    return v.charAt(0) === '/' ? v : '/' + v;
  }

  // Il campo «Percorso» è l'endpoint sul server (/mqtt), non il protocollo:
  // è un fraintendimento facile, quindi lo intercettiamo esplicitamente.
  function describeMqttMisconfiguration(cfg) {
    if (/:\/\//.test(cfg.path)) {
      return 'il campo Percorso contiene «' + cfg.path + '», ma non è il protocollo: quello si sceglie con la casella TLS. '
        + 'Qui va l\'endpoint WebSocket del broker — per broker.hivemq.com: /mqtt';
    }
    if (MQTT_TCP_PORTS[cfg.port]) {
      return 'la porta ' + cfg.port + ' è ' + MQTT_TCP_PORTS[cfg.port] + ', che un browser non può usare. '
        + 'Serve una porta WebSocket — per broker.hivemq.com: 8884 con TLS e percorso /mqtt.';
    }
    if (!cfg.tls && location.protocol === 'https:') {
      return 'questa pagina è servita in HTTPS, quindi il browser blocca le connessioni ws:// non cifrate. Attiva TLS e usa la porta WebSocket sicura.';
    }
    return null;
  }

  el.btnMqttConnect.addEventListener('click', () => {
    if (typeof mqtt === 'undefined') { setMqttStatus('error', 'libreria mqtt non caricata'); return; }
    const cfg = {
      host: el.mqttHost.value.trim() || DEFAULT_SETTINGS.mqtt.host,
      port: parseInt(el.mqttPort.value, 10) || DEFAULT_SETTINGS.mqtt.port,
      path: normalizeMqttPath(el.mqttPath.value),
      tls: el.mqttTls.checked,
      username: el.mqttUser.value,
      password: el.mqttPass.value
    };
    el.mqttPath.value = cfg.path; // mostra il percorso effettivamente usato
    const problem = describeMqttMisconfiguration(cfg);
    if (problem) { setMqttStatus('error', problem); return; }
    // Connettersi implica adottare la configurazione a schermo, filtri
    // compresi: altrimenti si resta collegati ma senza regole di invio.
    readMqttFormIntoSettings();
    saveSettings();
    connectMqtt(cfg);
  });

  el.btnMqttDisconnect.addEventListener('click', () => disconnectMqtt());

  const MQTT_MAX_ATTEMPTS = 3;
  const MQTT_ATTEMPT_TIMEOUT = 9000;

  function clearMqttWatchdog() {
    if (mqttState.watchdog) { clearTimeout(mqttState.watchdog); mqttState.watchdog = null; }
  }

  // Se il broker non risponde non arriva alcun evento: senza questo timer lo
  // stato resterebbe "Connessione in corso…" a tempo indeterminato.
  function armMqttWatchdog() {
    clearMqttWatchdog();
    mqttState.watchdog = setTimeout(() => {
      if (mqttState.status === 'connecting') {
        giveUpMqtt('nessuna risposta dal broker entro ' + (MQTT_ATTEMPT_TIMEOUT / 1000) + ' secondi. Verifica host, porta WebSocket e percorso.');
      }
    }, MQTT_ATTEMPT_TIMEOUT);
  }

  function giveUpMqtt(reason) {
    clearMqttWatchdog();
    if (mqttState.client) {
      try { mqttState.client.end(true); } catch (e) { /* noop */ }
      mqttState.client = null;
    }
    setMqttStatus('error', reason);
  }

  function connectMqtt(cfg) {
    disconnectMqtt();
    const protocol = cfg.tls ? 'wss' : 'ws';
    const url = protocol + '://' + cfg.host + ':' + cfg.port + cfg.path;
    mqttState.attempts = 1;
    setMqttStatus('connecting');
    armMqttWatchdog();
    try {
      const client = mqtt.connect(url, {
        username: cfg.username || undefined,
        password: cfg.password || undefined,
        connectTimeout: MQTT_ATTEMPT_TIMEOUT,
        reconnectPeriod: 4000,
        clientId: 'speechexplorer_' + uid()
      });
      mqttState.client = client;

      client.on('connect', () => { clearMqttWatchdog(); mqttState.attempts = 0; setMqttStatus('on'); });

      // La riconnessione automatica non deve cancellare l'errore già mostrato,
      // altrimenti il messaggio lampeggia e l'utente vede solo "in corso".
      client.on('reconnect', () => {
        mqttState.attempts++;
        if (mqttState.attempts > MQTT_MAX_ATTEMPTS) {
          giveUpMqtt((mqttState.lastError || 'connessione non riuscita')
            + ' — interrotto dopo ' + MQTT_MAX_ATTEMPTS + ' tentativi.');
          return;
        }
        if (mqttState.status !== 'error') setMqttStatus('connecting');
        armMqttWatchdog();
      });

      client.on('close', () => {
        if (mqttState.status === 'on') setMqttStatus('off');
      });

      client.on('error', (err) => {
        setMqttStatus('error', (err && err.message) || 'connessione fallita');
      });
    } catch (e) {
      giveUpMqtt(e.message);
    }
  }

  function disconnectMqtt() {
    clearMqttWatchdog();
    mqttState.attempts = 0;
    if (mqttState.client) {
      try { mqttState.client.end(true); } catch (e) { /* noop */ }
      mqttState.client = null;
    }
    setMqttStatus('off');
  }

  function maybeTriggerMqtt(entry) {
    if (mqttState.status !== 'on' || !mqttState.client) return;
    const kws = settings.mqtt.triggerKeywords;
    const sourceFilter = settings.mqtt.triggerSource;
    if (!kws.length && sourceFilter === 'any') return; // niente configurato

    const wordMatch = kws.includes(MQTT_WILDCARD) ? true
      : (kws.length ? kws.includes(normalizeWord(entry.text)) : true);
    const sourceMatch = sourceFilter === 'any' ? true : sourceFilter === entry.speaker.id;
    if (!(wordMatch && sourceMatch)) return;

    const payload = JSON.stringify({
      word: entry.text,
      category: entry.category ? entry.category.name : null,
      speaker: entry.speaker.name,
      timestamp: new Date(entry.timestamp).toISOString()
    });

    mqttState.client.publish(settings.mqtt.topic, payload, { qos: 0 }, (err) => {
      entry.mqttPublished = !err;
      updateWordMqttBadge(entry);
      session.mqttEvents.push({
        timestamp: Date.now(), topic: settings.mqtt.topic, word: entry.text,
        speaker: entry.speaker.name, success: !err
      });
    });
  }

  /* ------------------------------------------------------------------
     Catena audio: amplificazione, ascolto in altoparlante, anti-innesco

     Grafo:
       microfono → gain (amplificazione) → compressore (limitatore)
                     ├→ analyser            (livello + diarizzazione)
                     ├→ destinazione MediaStream → riconoscimento vocale
                     └→ gain di ascolto → altoparlante   (solo se attivo)
     ------------------------------------------------------------------ */

  // L'ascolto in altoparlante ha senso solo con una sorgente esterna: con il
  // microfono interno il fischio da innesco e immediato e inevitabile.
  function monitoringAllowed() {
    return !!settings.audio.deviceId;
  }

  // Legge da settings, non dal form: i campi del form vengono popolati solo
  // all'apertura del pannello, quindi affidarsi a quelli lascerebbe muto
  // l'ascolto di chi avvia una sessione senza aprire le impostazioni.
  function applyMonitorVolume() {
    if (!session.monitorGainNode) return;
    const on = settings.audio.monitorEnabled && monitoringAllowed() && !session.feedbackTripped;
    session.monitorGainNode.gain.value = on ? (settings.audio.monitorVolume / 100) : 0;
  }

  function buildAudioGraph(stream) {
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    const ctx = new AudioCtx();
    const source = ctx.createMediaStreamSource(stream);

    const inputGain = ctx.createGain();
    inputGain.gain.value = settings.audio.inputGain;

    // Limitatore: impedisce che l'amplificazione saturi e contiene il
    // volume in caso di innesco acustico.
    const limiter = ctx.createDynamicsCompressor();
    limiter.threshold.value = -12;
    limiter.knee.value = 6;
    limiter.ratio.value = 12;
    limiter.attack.value = 0.003;
    limiter.release.value = 0.25;

    const analyser = ctx.createAnalyser();
    analyser.fftSize = 2048;

    source.connect(inputGain);
    inputGain.connect(limiter);
    limiter.connect(analyser);

    // Traccia amplificata da passare al riconoscimento vocale.
    const recogDest = ctx.createMediaStreamDestination();
    limiter.connect(recogDest);

    const monitorGain = ctx.createGain();
    monitorGain.gain.value = 0; // si alza solo se l'ascolto e consentito e attivo
    limiter.connect(monitorGain);
    monitorGain.connect(ctx.destination);

    session.audioCtx = ctx;
    session.analyser = analyser;
    session.inputGainNode = inputGain;
    session.monitorGainNode = monitorGain;
    session.recogDestination = recogDest;

    applyMonitorVolume();
  }

  // Se il livello resta al massimo per oltre un secondo e mezzo con l'ascolto
  // attivo, quasi certamente e partito un innesco: tagliamo l'audio.
  function checkFeedback(rms) {
    if (session.feedbackTripped || !session.monitorGainNode) return;
    if (session.monitorGainNode.gain.value <= 0) { session.feedbackHotSince = 0; return; }
    if (rms > 0.4) {
      if (!session.feedbackHotSince) session.feedbackHotSince = Date.now();
      else if (Date.now() - session.feedbackHotSince > 1500) {
        session.feedbackTripped = true;
        session.monitorGainNode.gain.value = 0;
        el.recStatus.textContent = 'Ascolto interrotto: innesco acustico';
      }
    } else {
      session.feedbackHotSince = 0;
    }
  }

  /* ------------------------------------------------------------------
     Classificazione parole per categoria
     ------------------------------------------------------------------ */
  function classifyWord(word) {
    const norm = normalizeWord(word);
    for (const cat of settings.categories) {
      if (cat.keywords.includes(norm)) return cat;
    }
    return null;
  }

  /* ------------------------------------------------------------------
     Diarizzazione euristica (pitch + energia)
     ------------------------------------------------------------------ */
  function autoCorrelatePitch(buf, sampleRate) {
    const SIZE = buf.length;
    let rms = 0;
    for (let i = 0; i < SIZE; i++) rms += buf[i] * buf[i];
    rms = Math.sqrt(rms / SIZE);
    if (rms < 0.01) return { freq: -1, rms }; // troppo silenzioso

    let r1 = 0, r2 = SIZE - 1;
    const thresh = 0.2;
    for (let i = 0; i < SIZE / 2; i++) { if (Math.abs(buf[i]) < thresh) { r1 = i; break; } }
    for (let i = 1; i < SIZE / 2; i++) { if (Math.abs(buf[SIZE - i]) < thresh) { r2 = SIZE - i; break; } }
    const trimmed = buf.slice(r1, r2);
    const n = trimmed.length;
    const c = new Array(n).fill(0);
    for (let lag = 0; lag < n; lag++) {
      for (let i = 0; i < n - lag; i++) c[lag] += trimmed[i] * trimmed[i + lag];
    }
    let d = 0; while (d < n - 1 && c[d] > c[d + 1]) d++;
    let maxVal = -1, maxPos = -1;
    for (let i = d; i < n; i++) { if (c[i] > maxVal) { maxVal = c[i]; maxPos = i; } }
    let T0 = maxPos;
    if (T0 <= 0) return { freq: -1, rms };
    const freq = sampleRate / T0;
    if (freq < 60 || freq > 500) return { freq: -1, rms }; // fuori range voce umana plausibile
    return { freq, rms };
  }

  function samplePitchTick() {
    if (!session.analyser) return;
    const buf = new Float32Array(session.analyser.fftSize);
    session.analyser.getFloatTimeDomainData(buf);
    const { freq, rms } = autoCorrelatePitch(buf, session.audioCtx.sampleRate);
    const micLevelPct = Math.min(100, Math.round(rms * 400));
    el.micLevel.style.width = micLevelPct + '%';
    checkFeedback(rms);
    const gateThreshold = settings.micSensitivity / 1000; // 0-100 -> 0-0.1 rms gate
    if (freq > 0 && rms > gateThreshold) {
      session.pitchBuffer.push({ pitch: freq, energy: rms, t: Date.now() });
      if (session.pitchBuffer.length > 40) session.pitchBuffer.shift();
    }
  }

  function currentSegmentFeatures() {
    const since = Date.now() - 2500; // ultimi 2.5s
    const recent = session.pitchBuffer.filter((s) => s.t >= since);
    const pool = recent.length ? recent : session.pitchBuffer.slice(-5);
    if (!pool.length) return null;
    const pitchAvg = pool.reduce((a, s) => a + s.pitch, 0) / pool.length;
    const energyAvg = pool.reduce((a, s) => a + s.energy, 0) / pool.length;
    return { pitchAvg, energyAvg };
  }

  function classifySpeaker() {
    const feat = currentSegmentFeatures();
    if (!feat) {
      return session.lastSpeaker || ensureSpeaker(null);
    }
    const PITCH_THRESHOLD = 22; // Hz, tolleranza per considerare la stessa voce
    let best = null, bestDist = Infinity;
    for (const sp of session.speakers) {
      const dist = Math.abs(sp.pitchAvg - feat.pitchAvg);
      if (dist < bestDist) { bestDist = dist; best = sp; }
    }
    if (best && bestDist <= PITCH_THRESHOLD) {
      best.pitchAvg = best.pitchAvg * 0.75 + feat.pitchAvg * 0.25;
      best.energyAvg = best.energyAvg * 0.75 + feat.energyAvg * 0.25;
      best.count++;
      session.lastSpeaker = best;
      return best;
    }
    return ensureSpeaker(feat);
  }

  function ensureSpeaker(feat) {
    const n = session.speakers.length;
    const sp = {
      id: uid(),
      name: 'Voce ' + (n + 1),
      color: SPEAKER_COLORS[n % SPEAKER_COLORS.length],
      pitchAvg: feat ? feat.pitchAvg : 150,
      energyAvg: feat ? feat.energyAvg : 0.05,
      count: 1
    };
    session.speakers.push(sp);
    session.lastSpeaker = sp;
    refreshSpeakerSourceOptions();
    return sp;
  }

  function refreshSpeakerSourceOptions() {
    const sel = el.mqttTriggerSource;
    const prev = sel.value || settings.mqtt.triggerSource;
    sel.innerHTML = '<option value="any">Qualsiasi sorgente</option>';
    session.speakers.forEach((sp) => {
      const opt = document.createElement('option');
      opt.value = sp.id; opt.textContent = sp.name;
      sel.appendChild(opt);
    });
    sel.value = Array.from(sel.options).some((o) => o.value === prev) ? prev : 'any';
  }

  function renameSpeaker(speakerId) {
    // A sessione conclusa la trascrizione è un atto chiuso: rinominare una
    // voce non aggiornerebbe la cronologia già archiviata.
    if (!session.active) return;
    const sp = session.speakers.find((s) => s.id === speakerId);
    if (!sp) return;
    const name = prompt('Assegna un nome a questa voce:', sp.name);
    if (name && name.trim()) {
      sp.name = name.trim();
      document.querySelectorAll('.speaker-badge[data-speaker-id="' + speakerId + '"]').forEach((b) => { b.textContent = sp.name; });
      refreshSpeakerSourceOptions();
    }
  }

  /* ------------------------------------------------------------------
     Riconoscimento vocale (Web Speech API)
     ------------------------------------------------------------------ */
  function createRecognition() {
    const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!SR) return null;
    const rec = new SR();
    rec.continuous = true;
    rec.interimResults = true;
    rec.lang = settings.lang;
    rec.maxAlternatives = 1;

    rec.onresult = (ev) => {
      let interim = '';
      for (let i = ev.resultIndex; i < ev.results.length; i++) {
        const res = ev.results[i];
        if (res.isFinal) {
          processFinalTranscript(res[0].transcript);
        } else {
          interim += res[0].transcript;
        }
      }
      if (interim.trim()) {
        el.interimLine.hidden = false;
        el.interimLine.textContent = '… ' + interim.trim();
      } else {
        el.interimLine.hidden = true;
      }
    };

    rec.onerror = (ev) => {
      if (ev.error === 'no-speech' || ev.error === 'audio-capture') return;
      if (ev.error === 'not-allowed' || ev.error === 'service-not-allowed') {
        el.recStatus.textContent = 'Microfono negato';
        stopSession('permission-denied');
      }
    };

    rec.onend = () => {
      if (session.active && !session.restartGuard) {
        session.restartGuard = true;
        setTimeout(() => {
          session.restartGuard = false;
          if (session.active) startRecognition(rec);
        }, 250);
      }
    };

    return rec;
  }

  // Chrome recente accetta una MediaStreamTrack come argomento di start():
  // cosi il riconoscimento lavora sulla sorgente scelta e amplificata invece
  // che sul microfono predefinito. I browser che non lo supportano ignorano
  // l'argomento e usano comunque il microfono di sistema — non esiste un modo
  // affidabile per rilevare in anticipo il supporto, quindi proviamo e basta.
  function startRecognition(rec) {
    const track = session.recogDestination && session.recogDestination.stream.getAudioTracks()[0];
    if (track && track.readyState === 'live') {
      try { rec.start(track); return; } catch (e) { /* argomento rifiutato */ }
    }
    try { rec.start(); } catch (e) { /* già avviato */ }
  }

  function processFinalTranscript(transcript) {
    const text = transcript.trim();
    if (!text) return;
    const speaker = classifySpeaker();
    const words = text.split(/\s+/).filter(Boolean);

    const line = document.createElement('div');
    line.className = 'utterance';
    line.style.borderLeftColor = speaker.color;

    const badge = document.createElement('span');
    badge.className = 'speaker-badge';
    badge.style.background = speaker.color;
    badge.dataset.speakerId = speaker.id;
    badge.textContent = speaker.name;
    badge.title = 'Tocca per rinominare questa voce';
    badge.addEventListener('click', () => renameSpeaker(speaker.id));
    line.appendChild(badge);

    words.forEach((w) => {
      const cat = classifyWord(w);
      const entry = { id: uid(), text: w, category: cat, speaker, timestamp: Date.now(), mqttPublished: false };
      session.words.push(entry);

      const chip = document.createElement('span');
      chip.className = 'word-chip' + (cat ? ' tagged' : '');
      if (cat) chip.style.setProperty('--cat-color', cat.color);
      chip.dataset.entryId = entry.id;
      chip.innerHTML = w + (cat ? '<span class="cat-label" style="color:' + cat.color + '">' + cat.name + '</span>' : '') + '<span class="mqtt-badge" data-mqtt-for="' + entry.id + '"></span>';
      line.appendChild(chip);

      maybeTriggerMqtt(entry);
    });

    el.emptyHint.style.display = 'none';
    el.transcriptList.appendChild(line);
    el.transcriptList.scrollTop = el.transcriptList.scrollHeight;
  }

  function updateWordMqttBadge(entry) {
    const badge = document.querySelector('.mqtt-badge[data-mqtt-for="' + entry.id + '"]');
    if (!badge) return;
    badge.textContent = entry.mqttPublished ? ' ✔' : ' ✖';
    badge.className = 'mqtt-badge ' + (entry.mqttPublished ? 'ok' : 'fail');
  }

  /* ------------------------------------------------------------------
     Sessione: avvio / arresto / timer
     ------------------------------------------------------------------ */
  el.btnStart.addEventListener('click', startSession);
  el.btnStop.addEventListener('click', () => stopSession('manual'));

  async function startSession() {
    const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!SR) {
      alert('Il riconoscimento vocale non è supportato su questo browser. Usa Chrome su Android o desktop.');
      return;
    }

    Object.assign(session, freshSessionState());
    session.active = true;
    session.startedAt = Date.now();
    session.unlimited = selectedMinutes === 0;
    session.durationMinutes = selectedMinutes;
    session.remainingSeconds = session.unlimited ? MAX_UNLIMITED_SECONDS : selectedMinutes * 60;

    el.transcriptList.innerHTML = '';
    el.transcriptList.classList.remove('locked');
    el.emptyHint.style.display = '';
    el.emptyHint.textContent = 'In ascolto… le parole classificate appariranno qui.';
    el.interimLine.hidden = true;

    const baseAudio = {
      echoCancellation: settings.noiseSuppression,
      noiseSuppression: settings.noiseSuppression,
      autoGainControl: settings.noiseSuppression
    };
    let usedFallbackDevice = false;
    try {
      const wanted = settings.audio.deviceId;
      try {
        session.micStream = await navigator.mediaDevices.getUserMedia({
          audio: wanted ? Object.assign({ deviceId: { exact: wanted } }, baseAudio) : baseAudio
        });
      } catch (e) {
        // Il dispositivo salvato puo essere stato scollegato: ripieghiamo sul
        // predefinito invece di lasciare la sessione senza audio.
        if (!wanted) throw e;
        usedFallbackDevice = true;
        session.micStream = await navigator.mediaDevices.getUserMedia({ audio: baseAudio });
      }
    } catch (e) {
      alert('Accesso al microfono negato o non disponibile.');
      return;
    }

    buildAudioGraph(session.micStream);
    session.pitchSampleHandle = setInterval(samplePitchTick, 100);

    session.recognition = createRecognition();
    startRecognition(session.recognition);

    if (usedFallbackDevice) {
      el.recStatus.textContent = 'Sorgente scelta non disponibile: uso il microfono predefinito';
    }

    session.timerHandle = setInterval(tickTimer, 1000);

    el.btnStart.hidden = true;
    el.btnStop.hidden = false;
    el.durationSelect.querySelectorAll('.chip').forEach((c) => (c.disabled = true));
    el.recStatus.textContent = 'Intercettazione in corso';
    el.recStatus.classList.add('live');
    el.gunBarrel.classList.add('active');
    updateTimerDisplay();
  }

  function tickTimer() {
    session.elapsedSeconds++;
    if (session.unlimited) {
      if (session.elapsedSeconds >= MAX_UNLIMITED_SECONDS) { stopSession('timeout'); return; }
    } else {
      session.remainingSeconds--;
      if (session.remainingSeconds <= 0) { stopSession('timeout'); return; }
    }
    updateTimerDisplay();
  }

  function updateTimerDisplay() {
    const secs = session.unlimited ? session.elapsedSeconds : session.remainingSeconds;
    const h = Math.floor(secs / 3600);
    const m = Math.floor((secs % 3600) / 60);
    const s = secs % 60;
    el.timerDisplay.textContent = (h > 0 ? pad2(h) + ':' : '') + pad2(m) + ':' + pad2(s);
  }

  function stopSession(reason) {
    if (!session.active) return;
    session.active = false;

    if (session.timerHandle) clearInterval(session.timerHandle);
    if (session.pitchSampleHandle) clearInterval(session.pitchSampleHandle);
    if (session.recognition) { try { session.recognition.stop(); } catch (e) { /* noop */ } }
    // Azzeriamo l'ascolto prima di chiudere il contesto, per evitare il
    // "clic" secco dell'interruzione improvvisa sull'altoparlante.
    if (session.monitorGainNode) session.monitorGainNode.gain.value = 0;
    if (session.micStream) session.micStream.getTracks().forEach((t) => t.stop());
    if (session.recogDestination) session.recogDestination.stream.getTracks().forEach((t) => t.stop());
    if (session.audioCtx) { try { session.audioCtx.close(); } catch (e) { /* noop */ } }

    el.btnStart.hidden = false;
    el.btnStop.hidden = true;
    el.durationSelect.querySelectorAll('.chip').forEach((c) => (c.disabled = false));
    el.recStatus.textContent = 'In attesa di ordini';
    el.recStatus.classList.remove('live');
    el.gunBarrel.classList.remove('active');
    el.micLevel.style.width = '0%';
    el.interimLine.hidden = true;

    el.transcriptList.classList.add('locked');
    el.transcriptList.querySelectorAll('.speaker-badge').forEach((b) => {
      b.title = 'Sessione conclusa: il nome non è più modificabile';
    });

    // reset selezione durata al default per la prossima sessione
    selectedMinutes = 10;
    el.durationSelect.querySelectorAll('.chip').forEach((c) => c.classList.toggle('active', parseInt(c.dataset.mins, 10) === 10));

    if (session.words.length || session.mqttEvents.length) {
      saveHistorySession({
        id: uid(),
        startedAt: session.startedAt,
        endedAt: Date.now(),
        durationLabel: session.unlimited ? 'senza limite' : session.durationMinutes + ' min',
        reason,
        wordCount: session.words.length,
        speakerCount: session.speakers.length,
        words: session.words.map((w) => ({ text: w.text, category: w.category ? w.category.name : null, speaker: w.speaker.name, timestamp: w.timestamp, mqttPublished: w.mqttPublished })),
        mqttEvents: session.mqttEvents
      });
    }

    if (!el.transcriptList.childElementCount) {
      el.emptyHint.style.display = '';
      el.emptyHint.textContent = 'Nessuna parola rilevata in questa sessione.';
    }
  }

  /* ------------------------------------------------------------------
     Cronologia UI
     ------------------------------------------------------------------ */
  function renderHistory() {
    const hist = loadHistory();
    if (!hist.length) {
      el.historyList.innerHTML = '<p class="history-empty">Nessuna sessione registrata ancora.</p>';
      return;
    }
    el.historyList.innerHTML = '';
    hist.forEach((s) => {
      const details = document.createElement('details');
      details.className = 'history-card';
      const date = new Date(s.startedAt);
      const summary = document.createElement('summary');
      summary.innerHTML = '<span class="h-date">' + date.toLocaleString() + '</span>' +
        '<span class="h-meta">' + s.durationLabel + ' · ' + s.wordCount + ' parole · ' + s.speakerCount + ' voci' +
        (s.mqttEvents.length ? ' · ' + s.mqttEvents.filter((e) => e.success).length + ' MQTT ✔' : '') + '</span>';
      details.appendChild(summary);

      const detail = document.createElement('div');
      detail.className = 'history-detail';
      s.words.forEach((w) => {
        const row = document.createElement('div');
        row.className = 'h-word';
        row.innerHTML = '<strong>' + w.speaker + ':</strong> ' + w.text + (w.category ? ' <em>(' + w.category + ')</em>' : '') + (w.mqttPublished ? ' <span class="mqtt-badge ok">✔ MQTT</span>' : '');
        detail.appendChild(row);
      });
      s.mqttEvents.forEach((e) => {
        const row = document.createElement('div');
        row.className = 'h-word';
        row.innerHTML = '<span class="mqtt-badge ' + (e.success ? 'ok' : 'fail') + '">' + (e.success ? '✔' : '✖') + '</span> pubblicato su <em>' + e.topic + '</em> (' + e.word + ')';
        detail.appendChild(row);
      });
      details.appendChild(detail);
      el.historyList.appendChild(details);
    });
  }

  el.btnClearHistory.addEventListener('click', () => {
    if (!confirm('Svuotare tutta la cronologia salvata su questo dispositivo?')) return;
    localStorage.removeItem(STORAGE_HISTORY_KEY);
    renderHistory();
  });

  /* ------------------------------------------------------------------
     Avviso compatibilità browser
     ------------------------------------------------------------------ */
  window.addEventListener('load', () => {
    const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!SR) {
      el.recStatus.textContent = 'Browser non supportato';
      el.btnStart.disabled = true;
    }
  });
})();

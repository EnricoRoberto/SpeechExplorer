# SpeechExplorer

Web app statica per intercettazione vocale in tempo reale. Gira interamente
nel browser: nessun backend, nessun servizio a pagamento, nessuna chiave API.

## Preferenze di lavoro

- **Apri sempre una pull request** al termine delle modifiche, senza chiedere
  conferma. Sviluppa su un branch dedicato, mai direttamente su `main`.
- Interfaccia e documentazione in italiano.

## Vincoli di progetto

- **Solo funzionalità gratuite.** Niente servizi a pagamento, niente chiavi API,
  niente backend. Tutto deve funzionare client-side.
- **Schermata unica.** Impostazioni e cronologia sono pannelli overlay, non
  pagine separate.
- **Impostazioni ridotte al minimo.** Ogni nuovo controllo esposto all'utente va
  giustificato: la semplicità d'uso è un requisito, non un extra.
- **Tema grafico "agente segreto"**: palette nero/oro/rosso definita nelle
  variabili CSS in `css/style.css`.

## Struttura

| Percorso | Contenuto |
|---|---|
| `index.html` | Struttura a schermata unica, overlay impostazioni e cronologia |
| `css/style.css` | Tema e layout responsive mobile-first |
| `js/app.js` | Riconoscimento vocale, diarizzazione, classificazione, persistenza, MQTT |
| `manifest.json`, `icons/` | Installabilità come PWA |
| `.github/workflows/deploy-pages.yml` | Deploy su GitHub Pages a ogni push su `main` |

`js/app.js` è un unico IIFE senza build step, organizzato in sezioni commentate
(costanti, stato, persistenza, DOM, MQTT, classificazione, diarizzazione,
riconoscimento, sessione, cronologia). Mantieni questa struttura: non
introdurre bundler o framework senza che sia richiesto.

## Dipendenze

Solo `mqtt.js` da CDN jsDelivr, caricata via tag `<script>` in `index.html`.
Nessun `package.json`, nessun `node_modules`.

## Persistenza

Due chiavi in `localStorage`, entrambe versionate nel nome:

- `se_settings_v1` — impostazioni utente (categorie, config MQTT, microfono)
- `se_history_v1` — cronologia sessioni, max 50 voci

Se cambi la forma dei dati salvati, incrementa il suffisso della chiave per non
rompere i dati esistenti sui dispositivi.

## Catena audio

`buildAudioGraph()` costruisce sempre questo grafo:

```
microfono → gain (amplificazione) → compressore (limitatore)
              ├→ analyser                    livello + diarizzazione
              ├→ MediaStreamDestination →    traccia per il riconoscimento
              └→ gain di ascolto → altoparlante
```

Il limitatore non è decorativo: senza, l'amplificazione fino a 10× satura e
un eventuale innesco acustico arriva a volume pieno.

`startRecognition()` prova `rec.start(track)` e ripiega su `rec.start()` se
l'argomento viene rifiutato. Non tentare di sostituirlo con una feature
detection: non ne esiste una affidabile per questo parametro.

L'ascolto in altoparlante è consentito solo con `settings.audio.deviceId`
valorizzato — col microfono interno l'innesco è immediato e certo.

## MQTT

Il collegamento passa per forza da WebSocket: le porte MQTT su TCP (1883,
8883) sono irraggiungibili da un browser e vengono rifiutate prima di
tentare, con una spiegazione. Non rimuovere quel controllo: senza, il
tentativo scade in silenzio e sembra un guasto dell'app.

Il campo «Percorso endpoint» è `/mqtt`, non il protocollo — è un
fraintendimento ricorrente, quindi un valore con `://` viene respinto con
una spiegazione anziché corretto d'ufficio. Un percorso senza slash
iniziale è invece una svista evidente e viene normalizzato in silenzio.

`*` fra le parole chiave significa «ogni parola»: `parseTriggerKeywords()`
lo preserva dalla normalizzazione, che altrimenti lo cancellerebbe come
qualsiasi carattere non alfanumerico.

Sia «Salva impostazioni» sia «Connetti» passano da
`readMqttFormIntoSettings()`. Non far leggere il form direttamente a chi
si collega: chi compila i campi e preme solo «Connetti» resterebbe
collegato ma senza filtri, quindi senza invii e senza spiegazioni. Per lo
stesso motivo lo stato riassume sempre cosa verrà inviato.

La riconnessione automatica di `mqtt.js` non deve sovrascrivere un errore
già mostrato, altrimenti l'utente vede solo «Connessione in corso…» a ciclo
infinito. Esiste anche un watchdog perché un broker che non risponde non
emette alcun evento.

## Asset e cache

`index.html` referenzia CSS e JS con `?v=dev`; il workflow sostituisce il
segnaposto con lo SHA del commit prima di pubblicare. Se aggiungi un nuovo
file statico referenziato dall'HTML, dagli lo stesso `?v=dev`, altrimenti i
browser continueranno a servirlo dalla cache dopo un deploy.

## Comportamenti da non rompere

- Le impostazioni di **sessione** (durata, voci rilevate) si resettano a ogni
  avvio; le impostazioni **configurate** (categorie, MQTT) persistono.
- A sessione conclusa i nomi delle voci non sono più modificabili: la
  cronologia è già stata archiviata, quindi una rinomina non la
  raggiungerebbe e mostrerebbe a schermo un dato diverso da quello salvato.
- La modalità senza limite deve mantenere l'arresto di sicurezza a 2 ore.
- Il riconoscimento vocale va riavviato automaticamente su `onend`: senza
  questo le sessioni lunghe si interrompono da sole.
- I comandi audio (amplificazione, ascolto, volume) scrivono in `settings`
  mentre li si muove, per dare riscontro immediato. Le funzioni che li
  applicano devono leggere da `settings`, mai dai campi del form: quelli
  vengono popolati solo all'apertura del pannello impostazioni.

## Verifica

Non esiste una suite di test. Prima di aprire una PR:

```sh
node --check js/app.js
```

e carica la pagina in un browser per controllare che la console sia pulita. Il
riconoscimento vocale richiede microfono reale e consenso utente, quindi va
provato a mano su dispositivo — Chrome su Android o desktop, perché la Web
Speech API non è disponibile su Safari/iOS.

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

## Comportamenti da non rompere

- Le impostazioni di **sessione** (durata, voci rilevate) si resettano a ogni
  avvio; le impostazioni **configurate** (categorie, MQTT) persistono.
- La modalità senza limite deve mantenere l'arresto di sicurezza a 2 ore.
- Il riconoscimento vocale va riavviato automaticamente su `onend`: senza
  questo le sessioni lunghe si interrompono da sole.

## Verifica

Non esiste una suite di test. Prima di aprire una PR:

```sh
node --check js/app.js
```

e carica la pagina in un browser per controllare che la console sia pulita. Il
riconoscimento vocale richiede microfono reale e consenso utente, quindi va
provato a mano su dispositivo — Chrome su Android o desktop, perché la Web
Speech API non è disponibile su Safari/iOS.

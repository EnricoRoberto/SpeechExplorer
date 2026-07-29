# SpeechExplorer

Web app a tema "agente segreto" per intercettare, trascrivere e classificare in tempo reale ciò che viene detto al microfono, distinguendo chi parla. Funziona interamente nel browser: nessun server, nessuna chiave API a pagamento, nessun dato inviato altrove (a meno che tu configuri un broker MQTT).

## Funzionalità

- **Riconoscimento vocale continuo** tramite Web Speech API del browser (gratuita, nessuna chiave richiesta).
- **Classificazione parole per categoria/parola chiave**, configurabile nelle impostazioni (categorie e liste di parole personalizzabili, con colore).
- **Riconoscimento del parlante (diarizzazione euristica)**: analizza tono e intensità della voce per distinguere persone diverse e le raggruppa sotto un tag "Voce N", rinominabile toccando il tag — da quel momento il nome scelto viene riusato per la stessa voce. È un'euristica gratuita basata su pitch/energia, non un riconoscimento biometrico: è indicativa, non garantita al 100%.
- **Filtro rumore ambientale**: due sole impostazioni (riduzione rumore automatica del browser + soglia di sensibilità).
- **Sorgente audio selezionabile**, incluso un microfono USB: l'elenco si popola con «Rileva dispositivi». Se il dispositivo scelto viene scollegato, la sessione riparte sul microfono predefinito invece di restare muta.
- **Amplificazione 1×–10×** per captare voci lontane, applicata prima dell'analisi e protetta da un limitatore che evita la saturazione.
- **Ascolto in altoparlante** della voce captata, disponibile solo quando è selezionata una sorgente diversa dal predefinito (col microfono interno il fischio da innesco sarebbe immediato). Un controllo automatico taglia l'audio se rileva un innesco acustico.
- **Durata sessione**: 5/10/15/20 minuti selezionabili, oppure modalità "senza limite" con arresto automatico di sicurezza dopo 2 ore.
- **Lista risultati in tempo reale**, scorrevole, con badge parlante/categoria/esito pubblicazione MQTT.
- **Cronologia** salvata automaticamente a fine sessione (localStorage del dispositivo), consultabile e svuotabile dalle impostazioni.
- **Integrazione MQTT via WebSocket** (libreria `mqtt.js`, CDN gratuita): configura host/porta/path/TLS/credenziali/topic; invia un messaggio quando una parola chiave e/o una specifica voce vengono rilevate. Stato del collegamento sempre visibile nelle impostazioni (● connesso/connessione/errore), con messaggi di errore espliciti invece di attese indefinite.

  Nel campo delle parole chiave, un `*` invia un messaggio per **ogni** parola riconosciuta. Lo stato del collegamento riepiloga sempre cosa verrà inviato (`Connesso — invio per ogni parola`, `— invio per 3 parole chiave`, `— nessun invio: …`), così una regola non configurata si riconosce a colpo d'occhio invece di manifestarsi come silenzio.

  Ogni messaggio è un oggetto JSON:

  ```json
  { "word": "allarme", "category": "Comandi", "speaker": "Agente X", "timestamp": "2026-07-29T12:34:56.789Z" }
  ```

  > **La porta dev'essere quella WebSocket del broker.** Un browser non può aprire socket TCP, quindi le porte MQTT native (1883 e 8883) non funzionano e l'app le rifiuta spiegando perché. Per `broker.hivemq.com`: porta **8884**, percorso `/mqtt`, TLS attivo. Servendo la pagina in HTTPS, anche le porte WebSocket in chiaro (`ws://`) sono bloccate dal browser.
- **Schermata unica**: impostazioni e cronologia sono pannelli overlay, non pagine separate.

## Requisiti tecnici

- Browser con supporto **Web Speech API** (`SpeechRecognition`/`webkitSpeechRecognition`): consigliato **Google Chrome** su Android o desktop. Safari/iOS ha supporto parziale o assente.
- Connessione **HTTPS** (richiesta dal browser per l'accesso al microfono) — soddisfatta automaticamente da GitHub Pages.
- Permesso di accesso al microfono concesso dall'utente.

## Uso

1. Apri la pagina pubblicata su un qualsiasi smartphone (vedi sotto per l'URL).
2. Scegli la durata dell'ascolto (default 10 min) o "senza limite".
3. Premi **AVVIA ASCOLTO** e concedi il permesso al microfono.
4. Le parole riconosciute compaiono via via, taggate per voce e categoria.
5. Tocca il nome di una voce per rinominarla: verrà riusato per i successivi interventi della stessa persona in quella sessione.
6. Premi **FERMA ASCOLTO** (o attendi lo scadere del tempo): la sessione viene salvata in cronologia. Da quel momento i nomi delle voci non sono più modificabili, perché la cronologia è già archiviata.
7. Configura MQTT e categorie dall'icona ⚙ impostazioni. Ogni nuova sessione riparte sempre con i settaggi di sessione di default (durata, voci); le impostazioni configurate (categorie, MQTT) restano salvate.

## Hosting gratuito (GitHub Pages)

Il repository include un workflow (`.github/workflows/deploy-pages.yml`) che pubblica automaticamente il contenuto su GitHub Pages ad ogni push sul branch `main`. Se la pubblicazione non parte da sola:

1. Vai su **Settings → Pages** del repository.
2. In "Build and deployment" imposta **Source: GitHub Actions**.
3. Rilancia il workflow da **Actions** se necessario.

L'app sarà raggiungibile su `https://<utente>.github.io/<repo>/`.

## Limiti noti (per restare 100% gratuito)

- La diarizzazione è euristica (pitch/energia), non un riconoscimento biometrico: voci molto simili tra loro possono essere confuse; usa il tag manuale per correggere.
- Indirizzare il riconoscimento vocale sulla sorgente scelta richiede il parametro `audioTrack` di `SpeechRecognition.start()`, supportato dalle versioni recenti di Chrome. Non esiste un modo affidabile per rilevarne il supporto in anticipo, quindi l'app prova sempre a usarlo e ripiega in silenzio sul microfono di sistema quando viene rifiutato. Sui browser che non lo supportano, la scelta della sorgente e l'amplificazione restano attive per livello, diarizzazione e ascolto in altoparlante, ma la trascrizione userà il microfono predefinito: in quel caso imposta il microfono USB come predefinito a livello di sistema Android.
- L'ascolto in altoparlante con un microfono molto sensibile può comunque innescare: tieni il volume basso o usa delle cuffie.
- Il riconoscimento vocale dipende dal motore integrato nel browser (qualità e lingue supportate variano).
- Il broker MQTT pubblico di default (se non ne configuri uno tuo) è solo per test: i messaggi non sono privati.

require('dotenv').config();
const express = require('express');
const cors = require('cors');
const MerossCloud = require('meross-cloud');
const path = require('path');

const app = express();
const port = process.env.PORT || 3000;

// Configura CORS per permettere richieste da qualsiasi origine (frontend esterno)
// In produzione puoi restringere a: origin: 'https://tuo-sito.netlify.app'
app.use(cors({
    origin: '*',
    methods: ['GET', 'POST', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'Authorization']
}));

// Gestisce esplicitamente il preflight OPTIONS per tutte le route API
app.options('*', cors());

app.use(express.static(path.join(__dirname, 'public')));
app.use(express.json());

app.get('/api/ping', (req, res) => {
    res.json({
        success: true,
        ready: !!smartPlug,
        message: smartPlug ? 'Server attivo e presa pronta.' : 'Server attivo, presa intelligente non pronta.'
    });
});

// Inizializza il client Meross
const OFF_RETRY_INTERVAL_MS = 5000;

const meross = new MerossCloud({
    email: process.env.MEROSS_EMAIL,
    password: process.env.MEROSS_PASSWORD,
    logger: console.log,
    timeout: 2500 // Imposta il timeout a 2.5s (la libreria lo raddoppia a 5s per MQTT)
});

let smartPlug = null;

// Ascolta l'evento quando un dispositivo è pronto
meross.on('deviceInitialized', (deviceId, deviceDef, device) => {
    const model = deviceDef.type || deviceDef.deviceType || 'sconosciuto';
    console.log(`Dispositivo inizializzato: ${deviceId}`);
    console.log(`Nome del dispositivo: ${deviceDef.devName}, Modello: ${model}`);
    
    // Controlla se il dispositivo è una presa (inizia con mss)
    if (!smartPlug && model.startsWith('mss')) {
        smartPlug = device;
        console.log(`✅ Presa intelligente pronta per l'uso: ${deviceDef.devName}`);
    }
});

meross.on('error', (err, deviceId) => {
    console.error(`❌ Errore Meross (Dispositivo ${deviceId}):`, err);
});

// Connettiti al cloud Meross
console.log('Connessione al cloud Meross in corso...');
console.log(`Email: ${process.env.MEROSS_EMAIL ? 'configurata ✅' : 'MANCANTE ❌'}`);
console.log(`Password: ${process.env.MEROSS_PASSWORD ? 'configurata ✅' : 'MANCANTE ❌'}`);

try {
    meross.connect((err) => {
        if (err) {
            console.error('❌ Errore durante la connessione a Meross Cloud:', err);
        } else {
            console.log('✅ Connesso a Meross Cloud con successo.');
        }
    });
} catch (e) {
    console.error('❌ Eccezione durante meross.connect():', e);
}

// Funzione helper per trasformare i comandi Meross in Promise
function setPlugState(device, state) {
    return new Promise((resolve, reject) => {
        const callback = (err, res) => {
            if (err) return reject(err);
            resolve(res);
        };

        if (typeof device.controlToggleX === 'function') {
            // Le prese con più canali usano controlToggleX (canale 0 di solito)
            device.controlToggleX(0, state, callback);
        } else if (typeof device.controlToggle === 'function') {
            // Alcune prese singole vecchie usano controlToggle (senza canale)
            device.controlToggle(state, callback);
        } else {
            reject(new Error('Metodo di controllo non supportato da questo dispositivo.'));
        }
    });
}

async function turnOffWithRetry(device) {
    let attempt = 1;
    while (true) {
        try {
            console.log(`⏳ Tentativo ${attempt} di spegnimento della presa...`);
            await setPlugState(device, false);
            console.log('✅ Spegnimento confermato dal dispositivo.');
            return { success: true, attempt };
        } catch (err) {
            console.warn(`⚠️ Il tentativo ${attempt} di spegnimento non ha ricevuto conferma:`, err.message || err);
            await new Promise(resolve => setTimeout(resolve, OFF_RETRY_INTERVAL_MS));
            attempt++;
        }
    }
}

// API endpoint per accendere la presa per 1 minuto
app.post('/api/turn-on', async (req, res) => {
    if (!smartPlug) {
        return res.status(503).json({ success: false, message: 'La presa intelligente non è ancora connessa o non è stata trovata.' });
    }

    try {
        console.log('⚡ Accensione della presa in corso...');
        
        // Esegue il comando e attende la risposta reale dal dispositivo
        await setPlugState(smartPlug, true);

        console.log('✅ Presa accesa. Si spegnerà automaticamente tra 30 secondi.');

        // Imposta il timer di 30 secondi (30000 millisecondi) per spegnerla
        setTimeout(async () => {
            console.log('⏳ 30 secondi trascorsi. Spegnimento della presa in corso...');
            const result = await turnOffWithRetry(smartPlug);
            if (result.success) {
                console.log(`✅ Presa spenta correttamente al tentativo ${result.attempt}.`);
            } else {
                console.error(`❌ Errore durante lo spegnimento della presa dopo ${result.attempt} tentativi:`, result.error);
            }
        }, 30000);

        res.json({ success: true, message: 'Motore acceso! Si spegnerà tra 30 secondi.' });
    } catch (err) {
        console.error('❌ Errore durante l\'accensione della presa:', err.message || err);
        res.status(503).json({ 
            success: false, 
            message: '⚠️ ERRORE: Il motore non ha risposto al comando! Problemi al motore, contatta Salvo.' 
        });
    }
});

// =========================================================
// GESTIONE GLOBALE DEGLI ERRORI (PREVIENE I CRASH DEL SERVER)
// =========================================================

// Intercetta gli errori imprevisti che non sono racchiusi in un try/catch
process.on('uncaughtException', (err) => {
    console.error('❌ Eccezione fatale intercettata (il server rimane acceso):', err.message || err);
});

// Intercetta le Promise fallite (es. timeout di rete verso Meross) non gestite
process.on('unhandledRejection', (reason, promise) => {
    console.error('❌ Promise Rejection non gestita (il server rimane acceso):', reason);
});

// =========================================================

app.listen(port, () => {
    console.log(`🚀 Server web avviato con successo all'indirizzo http://localhost:${port}`);
    console.log(`Apri questo indirizzo nel tuo browser per utilizzare l'app.`);
});

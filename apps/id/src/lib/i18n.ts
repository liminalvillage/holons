// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
//
// The words of Holons ID, in English, Italian and Spanish. One flat table:
// the pages are few and every string is short.

export type Lang = "en" | "it" | "es";
const LANGS: Lang[] = ["en", "it", "es"];

/** The first language we speak among what was asked for, the cookie, and the browser. */
export function pickLang(...asked: (string | null | undefined)[]): Lang {
  for (const a of asked) {
    for (const part of String(a ?? "").split(/[,\s]+/)) {
      const two = part.trim().toLowerCase().slice(0, 2) as Lang;
      if (LANGS.includes(two)) return two;
    }
  }
  return "en";
}

const en = {
  "signin.title": "Sign in to {app}",
  "signin.lead": "One sign-in for every Holons app.",
  "email.label": "Email address",
  "email.go": "Continue with email",
  "email.help": "We will send you a six-digit code. No password.",
  "provider.go": "Continue with {name}",
  "code.title": "Enter the code",
  "code.lead":
    "We sent six digits to {email}. The code works once and expires in 10 minutes.",
  "code.label": "Code",
  "code.go": "Sign in",
  "code.confirm": "Confirm",
  "code.again": "Send a new code",
  "code.back": "Use another address",
  "prove.title": "Confirm your email",
  "prove.lead":
    "Your sign-in worked, but it does not prove an address to us. Enter an email you can read: we send it a code, and from then on you can also sign in by email.",
  "prove.go": "Send me a code",
  "continue.title": "Continue to {app}",
  "continue.as": "You are signed in as {who}.",
  "continue.go": "Continue as {who}",
  "continue.switch": "Use another account",
  "consent.title": "Let {app} sign as you?",
  "consent.lead":
    "{app} is not made by Holons. It will be able to ask Holons to sign on your behalf, as {who}. It never receives your key, and you can cut it off from your account page.",
  "consent.allow": "Allow {app}",
  "consent.deny": "Cancel",
  "err.bad-email": "That does not look like an email address.",
  "err.domain": "This address cannot sign in here.",
  "err.rate": "Too many attempts. Wait a while and try again.",
  "err.send-failed": "The email could not be sent. Try again in a moment.",
  "err.off": "Email sign-in is not available right now.",
  "err.wrong": "That is not the code. Tries left: {left}.",
  "err.locked": "Too many wrong codes. Send a new one.",
  "err.expired": "That code expired. Send a new one.",
  "err.used": "That code was already used. Send a new one.",
  "err.gone":
    "This sign-in is no longer valid. Go back to the app and start again.",
  "err.stale": "Sign in again to change this.",
  "err.in-use":
    "You are signed in this way right now. Sign in another way to remove it.",
  "err.last": "An account keeps at least one way in.",
  "err.bad-key": "That key could not be used.",
  "err.key-taken": "That key already belongs to another Holons ID.",
  "err.exists": "This sign-in already has a Holons ID with another key.",
  "unknown.title": "This link is not from an app we know",
  "unknown.lead": "Nothing was shared. Go back to the app and try again.",
  "unavailable.title": "Sign-in is not available right now",
  "unavailable.lead":
    "Nothing is wrong on your side. Try again in a few minutes.",
  "suspended.title": "This account is suspended",
  "suspended.lead":
    "{who} cannot sign in. If you think this is a mistake, write to the people who run this service.",
  "account.title": "Your Holons ID",
  "account.signed": "Signed in as {who}",
  "key.title": "Your key",
  "key.lead":
    "Everything you do in a Holons app is signed with one key. These are its public names: sharing them is safe.",
  "key.npub": "Nostr",
  "key.did": "DID",
  copy: "Copy",
  copied: "Copied",
  "ways.title": "Ways to sign in",
  "ways.lead": "Each of these opens this account.",
  "ways.now": "in use now",
  "ways.remove": "Remove",
  "ways.addEmail": "Add an email address",
  "ways.add": "Add {name}",
  "ways.added": "Added. It now opens this account.",
  "ways.taken":
    "That sign-in already opens another Holons ID. Two accounts are never merged, because one of the two keys would be lost.",
  "ways.stale": "Nothing was added: sign in again first.",
  "recent.need":
    "To change who can get in, or to take your key out, sign in again. A browser left open is not enough.",
  "recent.go": "Sign in again",
  "new.title": "Set up your Holons ID",
  "new.lead":
    "A Holons ID is a key that signs what you do. Start with a new one, or bring a Nostr key you already use.",
  "new.create": "Create my Holons ID",
  "new.bring": "Use a Nostr key I already have",
  "new.nsec": "Your secret key (nsec)",
  "new.nsecHelp":
    "It is encrypted in this browser, for the Holons vault alone, before it leaves. Holons will then keep a copy, so you can sign in by email on any device.",
  "new.use": "Use this key",
  "new.badNsec": "That is not a Nostr secret key.",
  "save.title": "Save my key",
  "save.lead":
    "Keep a copy that works without Holons. With it you can sign in to any Nostr app, and nobody can lock you out.",
  "save.go": "Get my key",
  "save.password": "Password for the file",
  "save.again": "Repeat the password",
  "save.short": "Use at least 8 characters.",
  "save.mismatch": "The two passwords differ.",
  "save.download": "Download the encrypted file",
  "save.show": "Show the secret key",
  "save.hide": "Hide it",
  "save.warn":
    "Whoever has this key is you. Keep it offline, and never paste it into a site you do not trust.",
  "save.failed": "The key could not be fetched. Sign in again and retry.",
  "chat.title": "Sign in with {name}",
  "chat.lead":
    "Send this code to the Holons bot on {name}, from your own account. The bot asks you to confirm: reply YES, and this page goes on by itself.",
  "chat.code": "Your code",
  "chat.open": "Open {name}",
  "chat.other": "On another device? Send {text} to {number} on {name}.",
  "chat.waiting": "Waiting for your message…",
  "chat.notYet":
    "Not yet. Reply YES to the bot's question; then it can take a few seconds.",
  "chat.check": "I sent it",
  "chat.warn": "Send only the code you see here, never one someone gave you.",
  "chat.expired": "This code has expired. Start again for a new one.",
  "chat.used": "This code was already used. Start again for a new one.",
  "chat.gone": "This code can no longer be used. Start again for a new one.",
  "chat.off": "This sign-in is not available right now.",
  "chat.rate": "Too many attempts. Wait a while and try again.",
  "chat.again": "Start again",
  "chat.none":
    "No sign-in with {name} is waiting in this browser. Start again for a code.",
  "chat.cancel": "Another way in",
  out: "Sign out",
  outAll: "Sign out everywhere",
  "outAll.help":
    "Every browser, and every app that signs through Holons. Apps that hold your key on a device keep working.",
} as const;

export type Key = keyof typeof en;

const it: Record<Key, string> = {
  "signin.title": "Accedi a {app}",
  "signin.lead": "Un solo accesso per tutte le app Holons.",
  "email.label": "Indirizzo email",
  "email.go": "Continua con l'email",
  "email.help": "Ti mandiamo un codice di sei cifre. Nessuna password.",
  "provider.go": "Continua con {name}",
  "code.title": "Scrivi il codice",
  "code.lead":
    "Abbiamo mandato sei cifre a {email}. Il codice funziona una volta sola e scade tra 10 minuti.",
  "code.label": "Codice",
  "code.go": "Accedi",
  "code.confirm": "Conferma",
  "code.again": "Manda un nuovo codice",
  "code.back": "Usa un altro indirizzo",
  "prove.title": "Conferma la tua email",
  "prove.lead":
    "L'accesso è riuscito, ma non ci dimostra un indirizzo. Scrivi un'email che puoi leggere: le mandiamo un codice, e da allora potrai accedere anche con l'email.",
  "prove.go": "Mandami un codice",
  "continue.title": "Continua su {app}",
  "continue.as": "Hai già fatto l'accesso come {who}.",
  "continue.go": "Continua come {who}",
  "continue.switch": "Usa un altro account",
  "consent.title": "Permetti a {app} di firmare per te?",
  "consent.lead":
    "{app} non è fatta da Holons. Potrà chiedere a Holons di firmare a tuo nome, come {who}. Non riceve mai la tua chiave, e puoi scollegarla dalla pagina del tuo account.",
  "consent.allow": "Permetti a {app}",
  "consent.deny": "Annulla",
  "err.bad-email": "Non sembra un indirizzo email.",
  "err.domain": "Questo indirizzo non può accedere qui.",
  "err.rate": "Troppi tentativi. Aspetta un po' e riprova.",
  "err.send-failed": "Non è stato possibile mandare l'email. Riprova tra poco.",
  "err.off": "L'accesso con l'email non è disponibile in questo momento.",
  "err.wrong": "Non è il codice giusto. Tentativi rimasti: {left}.",
  "err.locked": "Troppi codici sbagliati. Fattene mandare uno nuovo.",
  "err.expired": "Il codice è scaduto. Fattene mandare uno nuovo.",
  "err.used": "Il codice è già stato usato. Fattene mandare uno nuovo.",
  "err.gone": "Questo accesso non è più valido. Torna all'app e ricomincia.",
  "err.stale": "Accedi di nuovo per cambiare questo.",
  "err.in-use":
    "Hai fatto l'accesso proprio in questo modo. Accedi in un altro modo per rimuoverlo.",
  "err.last": "Un account tiene sempre almeno un modo per entrare.",
  "err.bad-key": "Non è stato possibile usare quella chiave.",
  "err.key-taken": "Quella chiave appartiene già a un altro Holons ID.",
  "err.exists": "Questo accesso ha già un Holons ID con un'altra chiave.",
  "unknown.title": "Questo link non viene da un'app che conosciamo",
  "unknown.lead": "Non è stato condiviso niente. Torna all'app e riprova.",
  "unavailable.title": "L'accesso non è disponibile in questo momento",
  "unavailable.lead": "Non dipende da te. Riprova tra qualche minuto.",
  "suspended.title": "Questo account è sospeso",
  "suspended.lead":
    "{who} non può accedere. Se pensi sia un errore, scrivi a chi gestisce questo servizio.",
  "account.title": "Il tuo Holons ID",
  "account.signed": "Accesso fatto come {who}",
  "key.title": "La tua chiave",
  "key.lead":
    "Tutto quello che fai in un'app Holons è firmato con una sola chiave. Questi sono i suoi nomi pubblici: condividerli è sicuro.",
  "key.npub": "Nostr",
  "key.did": "DID",
  copy: "Copia",
  copied: "Copiato",
  "ways.title": "Modi per accedere",
  "ways.lead": "Ognuno di questi apre questo account.",
  "ways.now": "in uso adesso",
  "ways.remove": "Rimuovi",
  "ways.addEmail": "Aggiungi un indirizzo email",
  "ways.add": "Aggiungi {name}",
  "ways.added": "Aggiunto. Ora apre questo account.",
  "ways.taken":
    "Quell'accesso apre già un altro Holons ID. Due account non vengono mai uniti, perché una delle due chiavi andrebbe persa.",
  "ways.stale": "Non è stato aggiunto niente: prima accedi di nuovo.",
  "recent.need":
    "Per cambiare chi può entrare, o per portare via la tua chiave, accedi di nuovo. Un browser lasciato aperto non basta.",
  "recent.go": "Accedi di nuovo",
  "new.title": "Crea il tuo Holons ID",
  "new.lead":
    "Un Holons ID è una chiave che firma quello che fai. Parti con una nuova, o porta una chiave Nostr che usi già.",
  "new.create": "Crea il mio Holons ID",
  "new.bring": "Usa una chiave Nostr che ho già",
  "new.nsec": "La tua chiave segreta (nsec)",
  "new.nsecHelp":
    "Viene cifrata in questo browser, solo per la cassaforte di Holons, prima di partire. Holons ne terrà poi una copia, così potrai accedere con l'email da qualsiasi dispositivo.",
  "new.use": "Usa questa chiave",
  "new.badNsec": "Non è una chiave segreta Nostr.",
  "save.title": "Salva la mia chiave",
  "save.lead":
    "Tieni una copia che funziona senza Holons. Con quella puoi accedere a qualsiasi app Nostr, e nessuno può chiuderti fuori.",
  "save.go": "Dammi la mia chiave",
  "save.password": "Password per il file",
  "save.again": "Ripeti la password",
  "save.short": "Usa almeno 8 caratteri.",
  "save.mismatch": "Le due password sono diverse.",
  "save.download": "Scarica il file cifrato",
  "save.show": "Mostra la chiave segreta",
  "save.hide": "Nascondila",
  "save.warn":
    "Chi ha questa chiave è te. Tienila offline, e non incollarla mai in un sito di cui non ti fidi.",
  "save.failed":
    "Non è stato possibile prendere la chiave. Accedi di nuovo e riprova.",
  "chat.title": "Accedi con {name}",
  "chat.lead":
    "Manda questo codice al bot di Holons su {name}, dal tuo account. Il bot ti chiede conferma: rispondi SÌ, e questa pagina va avanti da sola.",
  "chat.code": "Il tuo codice",
  "chat.open": "Apri {name}",
  "chat.other":
    "Su un altro dispositivo? Manda {text} al numero {number} su {name}.",
  "chat.waiting": "In attesa del tuo messaggio…",
  "chat.notYet":
    "Non ancora. Rispondi SÌ alla domanda del bot; poi può volerci qualche secondo.",
  "chat.check": "L'ho mandato",
  "chat.warn":
    "Manda solo il codice che vedi qui, mai uno che ti ha dato qualcun altro.",
  "chat.expired": "Il codice è scaduto. Ricomincia per averne uno nuovo.",
  "chat.used": "Il codice è già stato usato. Ricomincia per averne uno nuovo.",
  "chat.gone":
    "Questo codice non si può più usare. Ricomincia per averne uno nuovo.",
  "chat.off": "Questo accesso non è disponibile in questo momento.",
  "chat.rate": "Troppi tentativi. Aspetta un po' e riprova.",
  "chat.again": "Ricomincia",
  "chat.none":
    "In questo browser non c'è nessun accesso con {name} in attesa. Ricomincia per avere un codice.",
  "chat.cancel": "Un altro modo per entrare",
  out: "Esci",
  outAll: "Esci ovunque",
  "outAll.help":
    "Ogni browser, e ogni app che firma tramite Holons. Le app che tengono la tua chiave su un dispositivo continuano a funzionare.",
};

const es: Record<Key, string> = {
  "signin.title": "Accede a {app}",
  "signin.lead": "Un solo acceso para todas las apps de Holons.",
  "email.label": "Correo electrónico",
  "email.go": "Continuar con el correo",
  "email.help": "Te enviamos un código de seis cifras. Sin contraseña.",
  "provider.go": "Continuar con {name}",
  "code.title": "Escribe el código",
  "code.lead":
    "Hemos enviado seis cifras a {email}. El código funciona una sola vez y caduca en 10 minutos.",
  "code.label": "Código",
  "code.go": "Acceder",
  "code.confirm": "Confirmar",
  "code.again": "Enviar un código nuevo",
  "code.back": "Usar otra dirección",
  "prove.title": "Confirma tu correo",
  "prove.lead":
    "El acceso ha funcionado, pero no nos demuestra una dirección. Escribe un correo que puedas leer: le enviamos un código, y desde entonces también podrás acceder con el correo.",
  "prove.go": "Envíame un código",
  "continue.title": "Continuar a {app}",
  "continue.as": "Ya has accedido como {who}.",
  "continue.go": "Continuar como {who}",
  "continue.switch": "Usar otra cuenta",
  "consent.title": "¿Permitir que {app} firme por ti?",
  "consent.lead":
    "{app} no está hecha por Holons. Podrá pedir a Holons que firme en tu nombre, como {who}. Nunca recibe tu clave, y puedes desconectarla desde la página de tu cuenta.",
  "consent.allow": "Permitir a {app}",
  "consent.deny": "Cancelar",
  "err.bad-email": "No parece una dirección de correo.",
  "err.domain": "Esta dirección no puede acceder aquí.",
  "err.rate": "Demasiados intentos. Espera un rato y vuelve a probar.",
  "err.send-failed":
    "No se pudo enviar el correo. Vuelve a probar en un momento.",
  "err.off": "El acceso con correo no está disponible ahora.",
  "err.wrong": "Ese no es el código. Intentos restantes: {left}.",
  "err.locked": "Demasiados códigos erróneos. Pide uno nuevo.",
  "err.expired": "Ese código ha caducado. Pide uno nuevo.",
  "err.used": "Ese código ya se usó. Pide uno nuevo.",
  "err.gone":
    "Este acceso ya no es válido. Vuelve a la app y empieza de nuevo.",
  "err.stale": "Accede de nuevo para cambiar esto.",
  "err.in-use":
    "Has accedido justo de esta forma. Accede de otra para quitarla.",
  "err.last": "Una cuenta conserva siempre al menos una forma de entrar.",
  "err.bad-key": "No se pudo usar esa clave.",
  "err.key-taken": "Esa clave ya pertenece a otro Holons ID.",
  "err.exists": "Este acceso ya tiene un Holons ID con otra clave.",
  "unknown.title": "Este enlace no viene de una app que conozcamos",
  "unknown.lead":
    "No se ha compartido nada. Vuelve a la app y prueba otra vez.",
  "unavailable.title": "El acceso no está disponible ahora",
  "unavailable.lead": "No depende de ti. Vuelve a probar en unos minutos.",
  "suspended.title": "Esta cuenta está suspendida",
  "suspended.lead":
    "{who} no puede acceder. Si crees que es un error, escribe a quienes gestionan este servicio.",
  "account.title": "Tu Holons ID",
  "account.signed": "Has accedido como {who}",
  "key.title": "Tu clave",
  "key.lead":
    "Todo lo que haces en una app de Holons se firma con una sola clave. Estos son sus nombres públicos: compartirlos es seguro.",
  "key.npub": "Nostr",
  "key.did": "DID",
  copy: "Copiar",
  copied: "Copiado",
  "ways.title": "Formas de acceder",
  "ways.lead": "Cada una de estas abre esta cuenta.",
  "ways.now": "en uso ahora",
  "ways.remove": "Quitar",
  "ways.addEmail": "Añadir un correo electrónico",
  "ways.add": "Añadir {name}",
  "ways.added": "Añadido. Ahora abre esta cuenta.",
  "ways.taken":
    "Ese acceso ya abre otro Holons ID. Dos cuentas nunca se fusionan, porque una de las dos claves se perdería.",
  "ways.stale": "No se ha añadido nada: primero accede de nuevo.",
  "recent.need":
    "Para cambiar quién puede entrar, o para llevarte tu clave, accede de nuevo. Un navegador que quedó abierto no basta.",
  "recent.go": "Acceder de nuevo",
  "new.title": "Crea tu Holons ID",
  "new.lead":
    "Un Holons ID es una clave que firma lo que haces. Empieza con una nueva, o trae una clave Nostr que ya uses.",
  "new.create": "Crear mi Holons ID",
  "new.bring": "Usar una clave Nostr que ya tengo",
  "new.nsec": "Tu clave secreta (nsec)",
  "new.nsecHelp":
    "Se cifra en este navegador, solo para la caja fuerte de Holons, antes de salir. Holons guardará después una copia, para que puedas acceder con el correo desde cualquier dispositivo.",
  "new.use": "Usar esta clave",
  "new.badNsec": "Eso no es una clave secreta de Nostr.",
  "save.title": "Guardar mi clave",
  "save.lead":
    "Conserva una copia que funcione sin Holons. Con ella puedes acceder a cualquier app de Nostr, y nadie puede dejarte fuera.",
  "save.go": "Dame mi clave",
  "save.password": "Contraseña para el archivo",
  "save.again": "Repite la contraseña",
  "save.short": "Usa al menos 8 caracteres.",
  "save.mismatch": "Las dos contraseñas no coinciden.",
  "save.download": "Descargar el archivo cifrado",
  "save.show": "Mostrar la clave secreta",
  "save.hide": "Ocultarla",
  "save.warn":
    "Quien tiene esta clave eres tú. Guárdala sin conexión, y no la pegues nunca en un sitio en el que no confíes.",
  "save.failed":
    "No se pudo obtener la clave. Accede de nuevo y vuelve a probar.",
  "chat.title": "Acceder con {name}",
  "chat.lead":
    "Envía este código al bot de Holons en {name}, desde tu propia cuenta. El bot te pide que confirmes: responde SÍ, y esta página sigue sola.",
  "chat.code": "Tu código",
  "chat.open": "Abrir {name}",
  "chat.other":
    "¿En otro dispositivo? Envía {text} al número {number} en {name}.",
  "chat.waiting": "Esperando tu mensaje…",
  "chat.notYet":
    "Todavía no. Responde SÍ a la pregunta del bot; después puede tardar unos segundos.",
  "chat.check": "Ya lo envié",
  "chat.warn":
    "Envía solo el código que ves aquí, nunca uno que te haya dado otra persona.",
  "chat.expired": "Este código ha caducado. Empieza de nuevo para tener otro.",
  "chat.used": "Este código ya se usó. Empieza de nuevo para tener otro.",
  "chat.gone":
    "Este código ya no se puede usar. Empieza de nuevo para tener otro.",
  "chat.off": "Este acceso no está disponible ahora.",
  "chat.rate": "Demasiados intentos. Espera un rato y vuelve a probar.",
  "chat.again": "Empezar de nuevo",
  "chat.none":
    "En este navegador no hay ningún acceso con {name} esperando. Empieza de nuevo para tener un código.",
  "chat.cancel": "Otra forma de entrar",
  out: "Salir",
  outAll: "Salir en todas partes",
  "outAll.help":
    "Todos los navegadores, y todas las apps que firman a través de Holons. Las apps que guardan tu clave en un dispositivo siguen funcionando.",
};

/** Every language's table (exported for the test that keeps them in step). */
export const TABLES: Record<Lang, Record<Key, string>> = { en, it, es };

/** A string in `lang`, with `{name}` slots filled. */
export function t(
  lang: Lang,
  key: Key,
  slots: Record<string, string | number | undefined> = {},
): string {
  return (TABLES[lang] ?? en)[key].replace(/\{(\w+)\}/g, (_, k: string) =>
    String(slots[k] ?? ""),
  );
}

/** The message for an error code an action returned, or "" for none we know. */
export function errorText(
  lang: Lang,
  code: unknown,
  slots: Record<string, string | number | undefined> = {},
): string {
  const key = `err.${String(code ?? "")}` as Key;
  return code && key in en ? t(lang, key, slots) : "";
}

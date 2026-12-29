export const SUPPORTED_COMMAND_GRAMMAR_LANGUAGES = ["en", "es", "fr", "de", "pt", "it"] as const;
export type CommandGrammarLanguage = (typeof SUPPORTED_COMMAND_GRAMMAR_LANGUAGES)[number];

export type LocalizedCommand =
  | { kind: "stop" }
  | { kind: "undo" }
  | { kind: "scroll"; direction: "down" | "up" }
  | { kind: "open_app"; app: "notepad" | "calculator" };

type LanguagePhraseTable = {
  readonly stop: readonly string[];
  readonly undo: readonly string[];
  readonly scrollDown: readonly string[];
  readonly scrollUp: readonly string[];
  readonly openNotepad: readonly string[];
  readonly openCalculator: readonly string[];
};

const PHRASES: Readonly<Record<CommandGrammarLanguage, LanguagePhraseTable>> = Object.freeze({
  en: {
    stop: ["stop", "stop assistant", "cancel command"],
    undo: ["undo", "undo that"],
    scrollDown: ["scroll down", "page down"],
    scrollUp: ["scroll up", "page up"],
    openNotepad: ["open notepad", "launch notepad"],
    openCalculator: ["open calculator", "launch calculator"]
  },
  es: {
    stop: ["detener", "detener asistente", "parar", "parar asistente"],
    undo: ["deshacer", "deshacer eso"],
    scrollDown: ["desplazar abajo", "bajar", "desplazar hacia abajo"],
    scrollUp: ["desplazar arriba", "subir", "desplazar hacia arriba"],
    openNotepad: ["abrir bloc de notas", "iniciar bloc de notas"],
    openCalculator: ["abrir calculadora", "iniciar calculadora"]
  },
  fr: {
    stop: ["arrêter", "arrêter l'assistant", "arreter", "arreter l'assistant", "stop assistant"],
    undo: ["annuler", "annuler cela"],
    scrollDown: ["défiler vers le bas", "defiler vers le bas", "descendre"],
    scrollUp: ["défiler vers le haut", "defiler vers le haut", "monter"],
    openNotepad: ["ouvrir le bloc-notes", "ouvrir bloc-notes"],
    openCalculator: ["ouvrir la calculatrice", "ouvrir calculatrice"]
  },
  de: {
    stop: ["stopp", "assistent stoppen", "befehl abbrechen"],
    undo: ["rückgängig", "rueckgaengig", "rückgängig machen"],
    scrollDown: ["nach unten scrollen", "runterscrollen"],
    scrollUp: ["nach oben scrollen", "hochscrollen"],
    openNotepad: ["editor öffnen", "notepad öffnen"],
    openCalculator: ["rechner öffnen", "taschenrechner öffnen"]
  },
  pt: {
    stop: ["parar", "parar assistente", "cancelar comando"],
    undo: ["desfazer", "desfazer isso"],
    scrollDown: ["rolar para baixo", "descer"],
    scrollUp: ["rolar para cima", "subir"],
    openNotepad: ["abrir bloco de notas", "iniciar bloco de notas"],
    openCalculator: ["abrir calculadora", "iniciar calculadora"]
  },
  it: {
    stop: ["ferma", "ferma assistente", "annulla comando"],
    undo: ["annulla", "annulla azione"],
    scrollDown: ["scorri giù", "scorri giu", "scorri verso il basso"],
    scrollUp: ["scorri su", "scorri verso l'alto"],
    openNotepad: ["apri blocco note", "avvia blocco note"],
    openCalculator: ["apri calcolatrice", "avvia calcolatrice"]
  }
});

function normalizeTranscript(transcript: string): string {
  return transcript
    .trim()
    .toLowerCase()
    .replace(/^[¡¿]+|[.,!?¡¿]+$/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

function isSupportedGrammarLanguage(language: string): language is CommandGrammarLanguage {
  return (SUPPORTED_COMMAND_GRAMMAR_LANGUAGES as readonly string[]).includes(language);
}

export function parseLocalizedCommand(transcript: string, language: string): LocalizedCommand | null {
  const lang = language.trim().toLowerCase();
  if (!isSupportedGrammarLanguage(lang)) return null;
  const normalized = normalizeTranscript(transcript);
  if (!normalized) return null;

  const table = PHRASES[lang];
  if (table.stop.includes(normalized)) return { kind: "stop" };
  if (table.undo.includes(normalized)) return { kind: "undo" };
  if (table.scrollDown.includes(normalized)) return { kind: "scroll", direction: "down" };
  if (table.scrollUp.includes(normalized)) return { kind: "scroll", direction: "up" };
  if (table.openNotepad.includes(normalized)) return { kind: "open_app", app: "notepad" };
  if (table.openCalculator.includes(normalized)) return { kind: "open_app", app: "calculator" };
  return null;
}

export function commandGrammarLanguageDisclosure(language: string): string {
  const lang = language.trim().toLowerCase();
  if (isSupportedGrammarLanguage(lang)) {
    return `Deterministic command grammar enabled for "${lang}" (no cloud fallback). Supported command languages: ${SUPPORTED_COMMAND_GRAMMAR_LANGUAGES.join(", ")}.`;
  }
  return `Local dictation works for "${lang || "unknown"}", but deterministic command grammar is not yet verified for this language (ASR-only; no silent cloud fallback). Supported command languages: ${SUPPORTED_COMMAND_GRAMMAR_LANGUAGES.join(", ")}.`;
}

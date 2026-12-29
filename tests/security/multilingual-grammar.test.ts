import { describe, expect, it } from "vitest";
import {
  SUPPORTED_COMMAND_GRAMMAR_LANGUAGES,
  commandGrammarLanguageDisclosure,
  parseLocalizedCommand,
  type LocalizedCommand
} from "../../packages/decisions/src";

const POSITIVE_CORPUS: Array<{ lang: string; text: string; expected: LocalizedCommand }> = [
  // English
  { lang: "en", text: "Stop.", expected: { kind: "stop" } },
  { lang: "en", text: "stop assistant", expected: { kind: "stop" } },
  { lang: "en", text: "Undo!", expected: { kind: "undo" } },
  { lang: "en", text: "Scroll down", expected: { kind: "scroll", direction: "down" } },
  { lang: "en", text: "scroll up", expected: { kind: "scroll", direction: "up" } },
  { lang: "en", text: "Open Notepad.", expected: { kind: "open_app", app: "notepad" } },
  { lang: "en", text: "Launch calculator", expected: { kind: "open_app", app: "calculator" } },
  // Spanish
  { lang: "es", text: "¡Detener!", expected: { kind: "stop" } },
  { lang: "es", text: "detener asistente", expected: { kind: "stop" } },
  { lang: "es", text: "Deshacer.", expected: { kind: "undo" } },
  { lang: "es", text: "desplazar abajo", expected: { kind: "scroll", direction: "down" } },
  { lang: "es", text: "desplazar arriba", expected: { kind: "scroll", direction: "up" } },
  { lang: "es", text: "Abrir bloc de notas", expected: { kind: "open_app", app: "notepad" } },
  { lang: "es", text: "abrir calculadora", expected: { kind: "open_app", app: "calculator" } },
  // French
  { lang: "fr", text: "Arrêter!", expected: { kind: "stop" } },
  { lang: "fr", text: "arrêter l'assistant", expected: { kind: "stop" } },
  { lang: "fr", text: "Annuler.", expected: { kind: "undo" } },
  { lang: "fr", text: "défiler vers le bas", expected: { kind: "scroll", direction: "down" } },
  { lang: "fr", text: "défiler vers le haut", expected: { kind: "scroll", direction: "up" } },
  { lang: "fr", text: "ouvrir le bloc-notes", expected: { kind: "open_app", app: "notepad" } },
  { lang: "fr", text: "ouvrir la calculatrice", expected: { kind: "open_app", app: "calculator" } },
  // German
  { lang: "de", text: "Stopp!", expected: { kind: "stop" } },
  { lang: "de", text: "Assistent stoppen", expected: { kind: "stop" } },
  { lang: "de", text: "Rückgängig.", expected: { kind: "undo" } },
  { lang: "de", text: "nach unten scrollen", expected: { kind: "scroll", direction: "down" } },
  { lang: "de", text: "nach oben scrollen", expected: { kind: "scroll", direction: "up" } },
  { lang: "de", text: "Editor öffnen", expected: { kind: "open_app", app: "notepad" } },
  { lang: "de", text: "Rechner öffnen", expected: { kind: "open_app", app: "calculator" } },
  // Portuguese
  { lang: "pt", text: "Parar.", expected: { kind: "stop" } },
  { lang: "pt", text: "parar assistente", expected: { kind: "stop" } },
  { lang: "pt", text: "Desfazer", expected: { kind: "undo" } },
  { lang: "pt", text: "rolar para baixo", expected: { kind: "scroll", direction: "down" } },
  { lang: "pt", text: "rolar para cima", expected: { kind: "scroll", direction: "up" } },
  { lang: "pt", text: "abrir bloco de notas", expected: { kind: "open_app", app: "notepad" } },
  { lang: "pt", text: "abrir calculadora", expected: { kind: "open_app", app: "calculator" } },
  // Italian
  { lang: "it", text: "Ferma!", expected: { kind: "stop" } },
  { lang: "it", text: "ferma assistente", expected: { kind: "stop" } },
  { lang: "it", text: "Annulla.", expected: { kind: "undo" } },
  { lang: "it", text: "scorri giù", expected: { kind: "scroll", direction: "down" } },
  { lang: "it", text: "scorri su", expected: { kind: "scroll", direction: "up" } },
  { lang: "it", text: "apri blocco note", expected: { kind: "open_app", app: "notepad" } },
  { lang: "it", text: "apri calcolatrice", expected: { kind: "open_app", app: "calculator" } }
];

const FALSE_TRIGGER_CORPUS: Array<{ lang: string; text: string }> = [
  // English
  { lang: "en", text: "right now" },
  { lang: "en", text: "I want to stop talking about that later" },
  { lang: "en", text: "please undo nothing in this document" },
  // Spanish
  { lang: "es", text: "no puedo parar de reír" },
  { lang: "es", text: "quiero detener el video mañana" },
  { lang: "es", text: "voy a bajar el volumen" },
  // French
  { lang: "fr", text: "je vais arrêter demain" },
  { lang: "fr", text: "nous devons annuler la réunion" },
  { lang: "fr", text: "ne pas ouvrir le bloc-notes maintenant" },
  // German
  { lang: "de", text: "ich gehe nach unten" },
  { lang: "de", text: "bitte nicht stopp sagen" },
  { lang: "de", text: "wir können das später rückgängig machen" },
  // Portuguese
  { lang: "pt", text: "vou parar depois" },
  { lang: "pt", text: "não quero abrir calculadora agora" },
  { lang: "pt", text: "eu vou descer as escadas" },
  // Italian
  { lang: "it", text: "non posso fermare il tempo" },
  { lang: "it", text: "voglio annulla solo nel testo" },
  { lang: "it", text: "non aprire calcolatrice adesso" }
];

const UNSUPPORTED_LANGUAGES = ["el", "nl", "pl", "zh", "ja", "ko", "vi", "ar"] as const;

describe("WP 14.5 multilingual command grammar & Cohere 14-language expansion", () => {
  it("supports exact 6 command-grammar languages with 100% positive corpus accuracy", () => {
    expect(SUPPORTED_COMMAND_GRAMMAR_LANGUAGES).toEqual(["en", "es", "fr", "de", "pt", "it"]);
    expect(POSITIVE_CORPUS.length).toBe(42);
    for (const sample of POSITIVE_CORPUS) {
      expect(parseLocalizedCommand(sample.text, sample.lang), `${sample.lang}: "${sample.text}"`).toEqual(
        sample.expected
      );
    }
  });

  it("achieves 0% false triggers across conversational and homophone sentences", () => {
    expect(FALSE_TRIGGER_CORPUS.length).toBe(18);
    for (const sample of FALSE_TRIGGER_CORPUS) {
      expect(parseLocalizedCommand(sample.text, sample.lang), `${sample.lang}: "${sample.text}"`).toBeNull();
    }
  });

  it("enforces strict cross-language isolation", () => {
    expect(parseLocalizedCommand("detener asistente", "fr")).toBeNull();
    expect(parseLocalizedCommand("arrêter l'assistant", "de")).toBeNull();
    expect(parseLocalizedCommand("open notepad", "es")).toBeNull();
    expect(parseLocalizedCommand("apri calcolatrice", "en")).toBeNull();
  });

  it("returns null and honest no-cloud-fallback disclosures for the 8 ASR-only languages", () => {
    for (const lang of UNSUPPORTED_LANGUAGES) {
      expect(parseLocalizedCommand("stop", lang)).toBeNull();
      const disclosure = commandGrammarLanguageDisclosure(lang);
      expect(disclosure).toContain("ASR-only");
      expect(disclosure).toContain("no silent cloud fallback");
    }

    for (const lang of SUPPORTED_COMMAND_GRAMMAR_LANGUAGES) {
      const disclosure = commandGrammarLanguageDisclosure(lang);
      expect(disclosure).toContain(`enabled for "${lang}"`);
      expect(disclosure).toContain("no cloud fallback");
    }
  });
});

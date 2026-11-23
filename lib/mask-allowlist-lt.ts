// Lithuanian allow-list for payment descriptions, merged with the English list at
// runtime (see lib/mask.ts). Same rules: lowercase letters only (Lithuanian letters
// with diacritics are fine), no names. Matching ignores diacritics, so "saskaita"
// in a description also matches "sąskaita" here.
//
// This is a starter list of the most common payment words and their usual forms.
// Extend it here; tests in lib/__tests__/mask-allowlist.test.ts check every entry.

import { deepFreeze } from "./deep-freeze";

const words = (s: string) => s.split(/\s+/).filter(Boolean);

/**
 * Lithuanian first names and surnames that are also ordinary words ("rasa" = dew,
 * "vilkas" = wolf). They must never be added to an allow-list; in a description they
 * are [REDACTED].
 */
export const EXCLUDED_AS_NAMES_LT: readonly string[] = deepFreeze(words(`
  rasa aušra viltis laima saulė gintaras ąžuolas giedrė rūta dalia daina jūra banga vaiva audra
  linas ramunė eglė liepa rimas žibutė rožė lelija vėjas milda gabija austėja
  vilkas kalvis kubilius stalius siuvėjas puodžius dailidė žvirblis varnas vanagas gandras briedis
  kiškis šernas beržas klevas uosis
`));

export const ALLOWLIST_LT: readonly string[] = deepFreeze([
  ...new Set(
    words(`
      mokėjimas mokėjimo mokėjimai mokėjimų mokėjimą apmokėjimas apmokėjimo apmokėti
      sąskaita sąskaitos sąskaitą sąskaitų faktūra faktūros faktūrą faktūrų
      paskola paskolos paskolą paskolų grąžinimas grąžinimo grąžinti grąžinama
      nuoma nuomos nuomą atlyginimas atlyginimo atlyginimai
      pervedimas pervedimo pervedimai pervesti
      prekės prekių prekes paslaugos paslaugų paslaugas
      avansas avanso mokestis mokesčiai mokesčio sutartis sutarties sutartį
      komunaliniai komunalinės dovana dovanų premija kompensacija pašalpa
      už iš į ir su pagal nr el paštas data suma
    `),
  ),
]);

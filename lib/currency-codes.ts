// Currency codes accepted in the "currency" column. A row with any other value is
// skipped by the parser, so only these codes can reach totals and flag reasons.

import { deepFreeze } from "./deep-freeze";

const words = (s: string) => s.split(/\s+/).filter(Boolean);

/** Active ISO 4217 codes (including fund and precious-metal codes, without XTS / XXX). */
const ISO_4217 = words(`
  AED AFN ALL AMD ANG AOA ARS AUD AWG AZN BAM BBD BDT BGN BHD BIF BMD BND BOB BOV BRL BSD BTN BWP
  BYN BZD CAD CDF CHE CHF CHW CLF CLP CNY COP COU CRC CUC CUP CVE CZK DJF DKK DOP DZD EGP ERN ETB
  EUR FJD FKP GBP GEL GHS GIP GMD GNF GTQ GYD HKD HNL HTG HUF IDR ILS INR IQD IRR ISK JMD JOD JPY
  KES KGS KHR KMF KPW KRW KWD KYD KZT LAK LBP LKR LRD LSL LYD MAD MDL MGA MKD MMK MNT MOP MRU MUR
  MVR MWK MXN MXV MYR MZN NAD NGN NIO NOK NPR NZD OMR PAB PEN PGK PHP PKR PLN PYG QAR RON RSD RUB
  RWF SAR SBD SCR SDG SEK SGD SHP SLE SLL SOS SRD SSP STN SVC SYP SZL THB TJS TMT TND TOP TRY TTD
  TWD TZS UAH UGX USD USN UYI UYU UYW UZS VED VES VND VUV WST XAF XAG XAU XBA XBB XBC XBD XCD XCG
  XDR XOF XPD XPF XPT XSU XUA YER ZAR ZMW ZWG ZWL
`);

/** Common crypto-asset codes seen in e-money exports. */
const CRYPTO = words(`BTC ETH USDT USDC`);

/** All accepted codes. Frozen; the lookup set below is private, so nothing can add a code. */
export const CURRENCY_CODES: readonly string[] = deepFreeze([...ISO_4217, ...CRYPTO]);

const CODES = new Set(CURRENCY_CODES);

/** True for an accepted currency code in upper case ("EUR", "BTC"). */
export const isCurrencyCode = (code: string) => CODES.has(code);

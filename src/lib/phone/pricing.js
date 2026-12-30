/**
 * Display helpers for the public /pricing page. They live here rather than in
 * the page file because a Next.js page module may only export the page itself
 * and its route config (metadata, dynamic, ...).
 */

/** Where phone credit is bought: the Phone page starts the CoinPay checkout. */
export const TOPUP_PATH = '/phone';

/** Micro-dollars as cents: 10000 -> "1¢", 204000 -> "20.4¢". */
export const cents = (micros) => `${Number((micros / 10_000).toFixed(2))}¢`;

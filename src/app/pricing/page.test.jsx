import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderToString } from 'react-dom/server';
import { render, screen } from '@testing-library/react';
import { ALLOWED_COUNTRIES, FREE_SECONDS_PER_DAY, INTL_MAX_MICROS_PER_MINUTE, TOPUP_DOLLARS, US_CA_MICROS_PER_MINUTE } from '@/lib/phone/rules.js';
import { createTopup } from '@/lib/server/phone-credit.js';
import { TOPUP_PATH, cents } from '@/lib/phone/pricing.js';
import PricingPage, * as pageModule from './page.jsx';

vi.mock('@/lib/blog/posts', () => ({ loadAllPosts: async () => [] }));
// Signed out: the navbar's auth store has no user (the real store needs a Supabase client).
vi.mock('@/lib/stores/auth.js', () => ({ useAuthStore: (select) => select({ user: null, logout: async () => {} }) }));

const PHONE_ENV = {
	TELNYX_API_KEY: 'k',
	TELNYX_CALL_APP_ID: 'app',
	TELNYX_CREDENTIAL_CONNECTION_ID: 'conn',
	PHONE_CALLER_ID: '+14085550100',
	TELNYX_PUBLIC_KEY: 'pk',
};
const COINPAY_ENV = { COINPAY_API_KEY: 'cp', COINPAY_WEBHOOK_SECRET: 'whsec' };
const ALL_KEYS = [...Object.keys(PHONE_ENV), ...Object.keys(COINPAY_ENV)];

/** The page as a signed-out visitor gets it: no session, no props, rendered on the server. */
function html(env) {
	for (const k of ALL_KEYS) vi.stubEnv(k, '');
	for (const [k, v] of Object.entries(env)) vi.stubEnv(k, v);
	// renderToString, not renderToStaticMarkup: it keeps the <!-- --> separators the real
	// server response has, so a price split across text nodes would fail these checks.
	return renderToString(<PricingPage />);
}

afterEach(() => vi.unstubAllEnvs());

describe('/pricing', () => {
	it('is rendered per request, so the switches are read from the running server', () => {
		expect(pageModule.dynamic).toBe('force-dynamic');
	});

	it('the page module exports only what a Next.js page may export', () => {
		expect(Object.keys(pageModule).sort()).toEqual(['default', 'dynamic', 'metadata']);
	});

	it('shows what is free, the call rates and every top-up, in the HTML', () => {
		const page = html({ ...PHONE_ENV, ...COINPAY_ENV });
		expect(page).toContain('<h1');
		expect(page).toContain('Chat on QryptChat is free.');
		expect(page).toContain('Encrypted messages, group chats and file sharing.');
		expect(FREE_SECONDS_PER_DAY / 60).toBe(10);
		expect(page).toContain('10 minutes a day of calls to phone numbers in the United States and Canada, for signed-in accounts.');
		expect(cents(US_CA_MICROS_PER_MINUTE)).toBe('1¢');
		expect(page).toContain('1¢ per started minute');
		expect(cents(INTL_MAX_MICROS_PER_MINUTE)).toBe('20.4¢');
		expect(page).toContain('at most 20.4¢ a minute');
		expect(page).toContain('The first 10 minutes a day are free for signed-in accounts.');
		expect(page).toContain('A call that is not answered costs nothing.');
		expect(page).toContain(`${ALLOWED_COUNTRIES.length - 2} other countries`);
		expect(TOPUP_DOLLARS).toEqual([5, 10, 25]);
		for (const d of TOPUP_DOLLARS) {
			expect(page).toContain(`data-topup="${d}"`);
			expect(page).toContain(`>$${d}</strong>`);
			expect(page).toContain(`adds $${d} of phone credit`);
		}
		expect(page.match(/data-topup="/g)).toHaveLength(TOPUP_DOLLARS.length);
	});

	it('the button goes to the Phone page, where the top-up checkout starts', () => {
		const page = html({ ...PHONE_ENV, ...COINPAY_ENV });
		expect(TOPUP_PATH).toBe('/phone');
		expect(page).toMatch(/<a href="\/phone"[^>]*data-pricing="buy"[^>]*>Add phone credit<\/a>/);
	});

	it('every amount shown is one the top-up checkout accepts, and nothing else is', async () => {
		const store = { insertTopup: vi.fn(async () => ({ id: 't1' })), setTopupSession: vi.fn(async () => {}) };
		const coinpay = { createCheckoutSession: vi.fn(async () => ({ id: 'cs_1', url: 'https://coinpayportal.com/checkout/cs_1' })) };
		const user = { id: 'u1' };
		for (const dollars of TOPUP_DOLLARS) {
			await expect(createTopup({ store, coinpay, user, email: 'a@b.c', dollars })).resolves.toMatchObject({ url: expect.stringContaining('cs_1') });
			expect(coinpay.createCheckoutSession).toHaveBeenLastCalledWith(expect.objectContaining({ amount: dollars }));
			expect(store.insertTopup).toHaveBeenLastCalledWith({ user_id: 'u1', amount_cents: dollars * 100 });
		}
		for (const dollars of [1, 7, 20, 50]) await expect(createTopup({ store, coinpay, user, email: 'a@b.c', dollars })).rejects.toMatchObject({ status: 400 });
	});

	it('offers no top-up when buying credit is not set up, but still shows the rates', () => {
		const page = html(PHONE_ENV);
		expect(page).toContain('data-pricing="rates"');
		expect(page).toContain('Buying credit is not set up on this server.');
		expect(page).not.toContain('data-topup=');
		expect(page).not.toContain('data-pricing="buy"');
	});

	it('shows no phone prices at all when phone calls are not set up', () => {
		const page = html(COINPAY_ENV);
		expect(page).toContain('Chat on QryptChat is free.');
		expect(page).toContain('Phone calls are not set up on this server.');
		expect(page).not.toContain('data-pricing="rates"');
		expect(page).not.toContain('data-topup=');
		expect(page).not.toContain('data-pricing="buy"');
		expect(page).not.toContain('minutes a day');
	});

	it('uses no em dashes', () => {
		expect(html({ ...PHONE_ENV, ...COINPAY_ENV })).not.toContain('\u2014');
	});
});

describe('links to /pricing', () => {
	it('the navbar has a Pricing link for signed-out visitors', async () => {
		const { default: Navbar } = await import('@/lib/components/Navbar.jsx');
		render(<Navbar />);
		// hidden: jsdom applies the navbar's own stylesheet, which shows the desktop links only on wide screens.
		expect(screen.getByRole('link', { name: 'Pricing', hidden: true })).toHaveAttribute('href', '/pricing');
	});

	it('the sitemap lists /pricing', async () => {
		const { default: sitemap } = await import('../sitemap.js');
		const urls = (await sitemap()).map((e) => e.url);
		expect(urls.some((u) => u.endsWith('/pricing'))).toBe(true);
	});
});

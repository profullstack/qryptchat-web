import {
  ALLOWED_COUNTRIES,
  FREE_COUNTRIES,
  FREE_SECONDS_PER_DAY,
  INTL_MAX_MICROS_PER_MINUTE,
  TOPUP_DOLLARS,
  US_CA_MICROS_PER_MINUTE,
  countryName,
} from '@/lib/phone/rules.js';
import { coinpayConfigured } from '@/lib/server/phone-credit.js';
import { phoneConfigured } from '@/lib/server/telnyx-voice.js';

// Rendered on every request: whether phone calls and credit top-ups are switched
// on is read from the running server, the same checks /api/phone and
// /api/phone/topup make, so the page never offers credit that cannot be bought.
export const dynamic = 'force-dynamic';

export const metadata = {
  title: 'Pricing',
  description:
    'QryptChat chat is free. Calls to ordinary phones: 10 free minutes a day to the US and Canada, then 1 cent a minute; other countries at twice the carrier cost. Phone credit comes in $5, $10 and $25 top-ups.',
  alternates: { canonical: '/pricing' },
  openGraph: { url: '/pricing', title: 'QryptChat Pricing' },
};

/** Where phone credit is bought: the Phone page starts the CoinPay checkout. */
export const TOPUP_PATH = '/phone';

/** Micro-dollars as cents: 10000 -> "1¢", 204000 -> "20.4¢". */
export const cents = (micros) => `${Number((micros / 10_000).toFixed(2))}¢`;

const containerStyle = { padding: '4rem 0', maxWidth: '760px' };
const h2Style = { fontSize: '1.5rem', fontWeight: 700, margin: '2.5rem 0 0.75rem' };
const textStyle = { fontSize: '1rem', lineHeight: 1.7, color: 'var(--color-text-secondary)', margin: '0 0 1rem' };
const listStyle = { ...textStyle, paddingLeft: '1.25rem' };
const cellStyle = { border: '1px solid var(--color-border)', padding: '0.6rem 0.9rem', textAlign: 'left', fontSize: '0.95rem', verticalAlign: 'top' };
const thStyle = { ...cellStyle, background: 'var(--color-bg-secondary)', fontWeight: 600 };

export default function PricingPage() {
  const phone = phoneConfigured();
  const topups = phone && coinpayConfigured() ? TOPUP_DOLLARS : [];
  const freeMinutes = FREE_SECONDS_PER_DAY / 60;
  const freeNames = FREE_COUNTRIES.map(countryName).join(' and ');
  const otherCountries = ALLOWED_COUNTRIES.filter((c) => !FREE_COUNTRIES.includes(c)).length;

  return (
    <div className="container" style={containerStyle}>
      <h1 style={{ fontSize: '2.5rem', fontWeight: 800, marginBottom: '1rem' }}>Pricing</h1>
      <p style={{ ...textStyle, fontSize: '1.125rem' }}>
        Chat on QryptChat is free. The only thing sold is prepaid credit for calls to ordinary phone numbers.
      </p>

      <h2 style={h2Style}>Free</h2>
      <ul style={listStyle} data-pricing="free">
        <li>Encrypted messages, group chats and file sharing.</li>
        <li>Voice and video calls between QryptChat users.</li>
        <li>The qc terminal client.</li>
        {phone && (
          <li>
            {`${freeMinutes} minutes a day of calls to phone numbers in the ${freeNames}, for signed-in accounts.`}{' '}
            Anonymous accounts get no free minutes.
          </li>
        )}
        <li>
          The source code (MIT). You can host it yourself from the{' '}
          <a href="https://github.com/profullstack/qryptchat-web" target="_blank" rel="noopener noreferrer">source repository</a>.
        </li>
      </ul>

      <h2 style={h2Style}>Calls to phone numbers</h2>
      {phone ? (
        <>
          <table style={{ width: '100%', borderCollapse: 'collapse', margin: '0 0 1rem' }} data-pricing="rates">
            <thead>
              <tr>
                <th scope="col" style={thStyle}>Calls to</th>
                <th scope="col" style={thStyle}>Price</th>
              </tr>
            </thead>
            <tbody>
              <tr>
                <th scope="row" style={cellStyle}>{freeNames}</th>
                <td style={cellStyle}>
                  {`The first ${freeMinutes} minutes a day are free for signed-in accounts.`}{' '}
                  {`After that, ${cents(US_CA_MICROS_PER_MINUTE)} per started minute from your credit.`}
                </td>
              </tr>
              <tr>
                <th scope="row" style={cellStyle}>{`${otherCountries} other countries`}</th>
                <td style={cellStyle}>
                  {`Twice what our carrier charges us for the call, at most ${cents(INTL_MAX_MICROS_PER_MINUTE)} a minute, from your credit.`}{' '}
                  No free minutes.
                </td>
              </tr>
            </tbody>
          </table>
          <p style={textStyle}>
            A call that is not answered costs nothing. The free minutes reset at midnight UTC. Emergency (911)
            and premium-rate numbers cannot be called. Calls to phones go over the public phone network, so
            unlike calls between QryptChat users they are not end-to-end encrypted.
          </p>
        </>
      ) : (
        <p style={textStyle} data-pricing="phone-off">Phone calls are not set up on this server.</p>
      )}

      {phone && (
        <>
          <h2 style={h2Style}>Phone credit</h2>
          {topups.length > 0 ? (
            <>
              <ul style={{ ...listStyle, listStyle: 'none', paddingLeft: 0, display: 'flex', flexWrap: 'wrap', gap: '0.75rem' }} data-pricing="topups">
                {topups.map((d) => (
                  <li key={d} data-topup={d} style={{ border: '1px solid var(--color-border)', borderRadius: '0.75rem', padding: '0.9rem 1.25rem' }}>
                    <strong style={{ fontSize: '1.5rem', color: 'var(--color-text-primary)' }}>{`$${d}`}</strong>
                    <br />
                    {`adds $${d} of phone credit`}
                  </li>
                ))}
              </ul>
              <p style={textStyle}>
                Credit is bought with crypto or PayPal on CoinPay&apos;s checkout page, is added to your account
                when the payment confirms, and never expires.
              </p>
              <p style={{ margin: '0 0 1rem' }}>
                <a href={TOPUP_PATH} className="btn btn-primary" data-pricing="buy">Add phone credit</a>
              </p>
              <p style={{ ...textStyle, fontSize: '0.9rem' }}>
                The top-up buttons are on the Phone page. You are asked to sign in first.
              </p>
            </>
          ) : (
            <p style={textStyle} data-pricing="topups-off">Buying credit is not set up on this server.</p>
          )}
        </>
      )}
    </div>
  );
}

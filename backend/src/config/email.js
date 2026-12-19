// @ts-check
// Outgoing email settings (docs/adr/0035): which transport, where the SMTP server is, and the base of the links in mail.
// Read from the environment once; checked at boot so a bad value fails there, never at the first send.

/**
 * @typedef {object} EmailSettings
 * @property {'console' | 'smtp'} transport `console` logs (never the body in production); `smtp` sends through nodemailer.
 * @property {string} from The From header.
 * @property {string} smtpHost
 * @property {number} smtpPort
 * @property {boolean} smtpSecure TLS from the first byte (port 465); otherwise STARTTLS when the server offers it.
 * @property {string} smtpUser
 * @property {string} smtpPass Never logged.
 * @property {boolean} requireVerification With email on, a new owner confirms the address before the first sign-in (default true).
 * @property {string} appUrl The origin the links in an email point at (no trailing slash).
 */

/**
 * @param {Record<string, string | undefined>} source
 * @param {{ nodeEnv: string, emailEnabled: boolean, clientOrigin: string | undefined }} context
 * @returns {EmailSettings}
 */
export function loadEmailSettings(source, { clientOrigin }) {
  const transport = source.EMAIL_TRANSPORT || 'console'
  if (transport !== 'console' && transport !== 'smtp') {
    throw new Error(`EMAIL_TRANSPORT must be "console" or "smtp", got ${JSON.stringify(transport)}.`)
  }
  const port = source.SMTP_PORT === undefined || source.SMTP_PORT === '' ? 587 : Number(source.SMTP_PORT)
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error(`SMTP_PORT must be a port from 1 to 65535, got ${JSON.stringify(source.SMTP_PORT)}.`)
  }
  const secure = source.SMTP_SECURE === 'true'
  if (source.SMTP_SECURE && source.SMTP_SECURE !== 'true' && source.SMTP_SECURE !== 'false') {
    throw new Error(`SMTP_SECURE must be "true" or "false", got ${JSON.stringify(source.SMTP_SECURE)}.`)
  }
  if (source.EMAIL_REQUIRE_VERIFICATION && !['true', 'false'].includes(source.EMAIL_REQUIRE_VERIFICATION)) {
    throw new Error(
      `EMAIL_REQUIRE_VERIFICATION must be "true" or "false", got ${JSON.stringify(source.EMAIL_REQUIRE_VERIFICATION)}.`,
    )
  }
  const settings = /** @type {EmailSettings} */ ({
    transport,
    from: source.EMAIL_FROM || 'Nimbus CRM <no-reply@localhost>',
    smtpHost: source.SMTP_HOST ?? '',
    smtpPort: port,
    smtpSecure: secure,
    smtpUser: source.SMTP_USER ?? '',
    smtpPass: source.SMTP_PASS ?? '',
    requireVerification: source.EMAIL_REQUIRE_VERIFICATION !== 'false',
    appUrl: (source.APP_URL || clientOrigin || 'http://localhost:5173').replace(/\/+$/, ''),
  })
  if (transport === 'smtp' && !settings.smtpHost) throw new Error('EMAIL_TRANSPORT=smtp needs SMTP_HOST.')
  return settings
}

/**
 * Boot only (not on every send, so a test can flip the environment): in production a mail that goes nowhere is a silent
 * failure, because the links would only be in a log we refuse to write.
 * @param {Record<string, string | undefined>} source
 * @param {{ nodeEnv: string, emailEnabled: boolean, clientOrigin: string | undefined }} context
 * @returns {void}
 */
export function assertEmailReadyForProduction(source, context) {
  loadEmailSettings(source, context)
  if (context.nodeEnv === 'production' && context.emailEnabled && (source.EMAIL_TRANSPORT || 'console') !== 'smtp') {
    throw new Error('EMAIL_ENABLED=true needs EMAIL_TRANSPORT=smtp when NODE_ENV=production.')
  }
}

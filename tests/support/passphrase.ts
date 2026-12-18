/**
 * Test-only passphrases, generated fresh on every run.
 *
 * Tests must not hard-code credentials: a literal passphrase in the repo is
 * indistinguishable from a leaked secret for scanners such as GitGuardian, and
 * nothing in the suite depends on a specific value.
 */
export const TEST_PASSPHRASE = `test-${crypto.randomUUID()}`;

/** A different, equally valid passphrase for wrong-passphrase checks. */
export const WRONG_TEST_PASSPHRASE = `wrong-${crypto.randomUUID()}`;
